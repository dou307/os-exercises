"""本地静态服务 + 同源流式 AI 代理 + 本地 Obsidian 笔记只读接口 + 上机考 GCC 评测。"""

from __future__ import annotations

import argparse
import errno
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import mimetypes
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import urllib.error
import urllib.parse
import urllib.request

SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))
import machine_exam_harnesses  # noqa: E402

DEFAULT_UPSTREAM = "http://127.0.0.1:3425/v1/chat/completions"
DEFAULT_MODEL = "auto/gpt-6-luna"
MAX_BODY_BYTES = 256 * 1024
MAX_MACHINE_RUN_BYTES = 64 * 1024
MAX_MACHINE_PROGRESS_BYTES = 256 * 1024
DEFAULT_MACHINE_PROGRESS_PATH = Path(
    os.environ.get("OS_MACHINE_PROGRESS_FILE")
    or (REPO_ROOT / "personal" / "progress" / "machine-exam-progress.json")
)
MACHINE_PROGRESS_LOCK = threading.Lock()
ALLOWED_ORIGIN_RE = re.compile(
    r"^(?:https://dou307\.github\.io|https?://(?:127\.0\.0\.1|localhost)(?::\d+)?)$"
)
HEADING_RE = re.compile(r"^(#{1,6})\s+(.+?)\s*#*\s*$")
FENCE_RE = re.compile(r"^\s*(?:```|~~~)")
ALLOWED_ASSET_EXTS = {
    ".png",
    ".jpg",
    ".jpeg",
    ".gif",
    ".webp",
    ".svg",
    ".bmp",
    ".ico",
}


def heading_slug(title: str) -> str:
    """生成与常见 Markdown / Obsidian 锚点一致的小节 slug。"""
    cleaned = re.sub(r"`([^`]+)`", r"\1", title)
    cleaned = re.sub(r"\[([^\]]+)\]\([^)]*\)", r"\1", cleaned)
    cleaned = re.sub(r"[*_~]", "", cleaned)
    cleaned = cleaned.strip().lower()
    cleaned = re.sub(r"[^\w\u4e00-\u9fff\s-]", "", cleaned)
    cleaned = re.sub(r"\s+", "-", cleaned)
    cleaned = re.sub(r"-{2,}", "-", cleaned).strip("-")
    return cleaned or "section"


def parse_headings(content: str) -> list[dict]:
    """解析 Markdown 中的标题列表（忽略围栏代码块内的 # 注释）。"""
    headings: list[dict] = []
    slug_counts: dict[str, int] = {}
    in_fence = False
    for idx, raw_line in enumerate(content.splitlines(), start=1):
        if FENCE_RE.match(raw_line):
            in_fence = not in_fence
            continue
        if in_fence:
            continue
        match = HEADING_RE.match(raw_line)
        if not match:
            continue
        level = len(match.group(1))
        title = match.group(2).strip()
        base = heading_slug(title)
        seen = slug_counts.get(base, 0)
        slug_counts[base] = seen + 1
        slug = base if seen == 0 else f"{base}-{seen}"
        headings.append(
            {
                "level": level,
                "title": title,
                "slug": slug,
                "line": idx,
            }
        )
    return headings


def extract_section(
    content: str,
    *,
    line: int | None = None,
    title: str | None = None,
    max_chars: int = 8000,
) -> dict | None:
    """按标题名或行号提取 Markdown 中的单个小节内容。"""
    lines = content.splitlines()
    headings = parse_headings(content)
    target_idx: int | None = None

    if title:
        norm_target = title.strip().lower()
        target_slug = heading_slug(title)

        def pick_nearest(matches: list[int]) -> int:
            if line is not None and line > 0 and len(matches) > 1:
                return min(matches, key=lambda idx: abs(headings[idx]["line"] - line))
            return matches[0]

        exact = [
            i
            for i, h in enumerate(headings)
            if h["title"].strip().lower() == norm_target
            or h["slug"] == target_slug
            or heading_slug(re.sub(r"（[^）]+）$", "", h["title"])) == target_slug
        ]
        if exact:
            target_idx = pick_nearest(exact)
        else:
            partial = [i for i, h in enumerate(headings) if norm_target in h["title"].strip().lower()]
            if partial:
                target_idx = pick_nearest(partial)

    if target_idx is None and line is not None and line > 0:
        best_i: int | None = None
        best_dist = 10**9
        for i, h in enumerate(headings):
            dist = abs(h["line"] - line)
            if dist < best_dist:
                best_dist = dist
                best_i = i
        if best_i is not None and best_dist <= 25:
            target_idx = best_i

    if target_idx is not None:
        h = headings[target_idx]
        start_line = h["line"] - 1
        end_line = len(lines)
        for next_h in headings[target_idx + 1 :]:
            if next_h["level"] <= h["level"]:
                end_line = next_h["line"] - 1
                break
        snippet = "\n".join(lines[start_line:end_line]).strip()
        truncated = len(snippet) > max_chars
        if truncated:
            snippet = snippet[:max_chars].rstrip() + "\n..."
        return {
            "title": h["title"],
            "slug": h["slug"],
            "line": h["line"],
            "level": h["level"],
            "markdown": snippet,
            "truncated": truncated,
        }

    if line is not None and 1 <= line <= len(lines):
        start_line = max(0, line - 1)
        end_line = min(len(lines), start_line + 80)
        snippet = "\n".join(lines[start_line:end_line]).strip()
        truncated = len(snippet) > max_chars
        if truncated:
            snippet = snippet[:max_chars].rstrip() + "\n..."
        return {
            "title": title or f"第 {line} 行",
            "slug": heading_slug(title or f"line-{line}"),
            "line": line,
            "level": 2,
            "markdown": snippet,
            "truncated": truncated,
        }

    return None


def _read_obsidian_vaults() -> list[Path]:
    """读取本机 Obsidian 注册的 Vault 路径列表（仅只读探测）。"""
    candidates: list[Path] = []
    appdata = os.environ.get("APPDATA")
    if appdata:
        cfg = Path(appdata) / "obsidian" / "obsidian.json"
        if cfg.is_file():
            try:
                data = json.loads(cfg.read_text(encoding="utf-8"))
                vaults = data.get("vaults") or {}
                if isinstance(vaults, dict):
                    for entry in vaults.values():
                        if isinstance(entry, dict) and entry.get("path"):
                            p = Path(entry["path"])
                            if p.is_dir():
                                candidates.append(p)
            except (OSError, json.JSONDecodeError, ValueError):
                pass
    return candidates


def _infer_vault_and_prefix(notes_dir: Path, fallback_vault: str = "") -> tuple[str, str]:
    """根据笔记目录推断所属 Obsidian 库名及库内相对目录。"""
    resolved = notes_dir.resolve()
    for vault_path in _read_obsidian_vaults():
        try:
            rel = resolved.relative_to(vault_path.resolve())
            return vault_path.name, rel.as_posix().strip(".")
        except ValueError:
            continue

    for parent in [resolved, *resolved.parents]:
        if (parent / ".obsidian").is_dir():
            try:
                rel = resolved.relative_to(parent)
                return fallback_vault or parent.name, rel.as_posix().strip(".")
            except ValueError:
                break

    return fallback_vault, ""


def resolve_notes_config(
    explicit_dir: str | None = None,
    repo_root: Path | None = None,
) -> dict:
    """解析本地 Obsidian 笔记目录与库名信息，不存在时优雅降级。"""
    root = repo_root or Path(__file__).resolve().parents[1]
    local_cfg: dict = {}
    local_cfg_path = root / "config.local.json"
    if local_cfg_path.is_file():
        try:
            parsed = json.loads(local_cfg_path.read_text(encoding="utf-8"))
            if isinstance(parsed, dict):
                local_cfg = parsed
        except (OSError, json.JSONDecodeError, ValueError):
            local_cfg = {}

    fallback_vault = str(local_cfg.get("obsidianVault") or "").strip()
    candidates: list[Path] = []

    if explicit_dir:
        candidates.append(Path(explicit_dir))
    env_dir = (os.environ.get("OS_NOTES_DIR") or "").strip()
    if env_dir:
        candidates.append(Path(env_dir))
    cfg_root = str(local_cfg.get("notesRoot") or "").strip()
    if cfg_root:
        candidates.append(Path(cfg_root))

    for vault_path in _read_obsidian_vaults():
        try:
            for intro in vault_path.glob("*/*/1-Introduction.md"):
                candidates.append(intro.parent)
            for intro in vault_path.glob("*/1-Introduction.md"):
                candidates.append(intro.parent)
            if (vault_path / "1-Introduction.md").is_file():
                candidates.append(vault_path)
        except OSError:
            continue

    for cand in candidates:
        try:
            resolved = cand.expanduser().resolve()
        except OSError:
            continue
        if resolved.is_dir() and any(resolved.glob("*.md")):
            vault, prefix = _infer_vault_and_prefix(resolved, fallback_vault=fallback_vault)
            return {
                "notes_dir": resolved,
                "vault": vault,
                "prefix": prefix,
            }

    return {"notes_dir": None, "vault": fallback_vault, "prefix": ""}


def _safe_resolve_under(base: Path, rel_path: str) -> Path | None:
    """安全解析相对路径，严格阻止绝对路径、.. 与符号链接逃逸。"""
    if not rel_path:
        return None
    norm = rel_path.replace("\\", "/").lstrip("/")
    if not norm or "\x00" in norm:
        return None
    parts = [p for p in norm.split("/") if p]
    if any(p in {".", ".."} for p in parts):
        return None
    if re.match(r"^[A-Za-z]:", parts[0]):
        return None
    base_resolved = base.resolve()
    try:
        candidate = (base_resolved.joinpath(*parts)).resolve()
    except OSError:
        return None
    if candidate == base_resolved:
        return None
    try:
        candidate.relative_to(base_resolved)
    except ValueError:
        return None
    return candidate


def _markdown_plain_snippet(line: str) -> str:
    text = re.sub(r"!\[\[[^\]]+\]\]", "[图]", line)
    text = re.sub(r"\[([^\]]+)\]\([^)]*\)", r"\1", text)
    text = re.sub(r"[#*_`>~]", "", text)
    text = re.sub(r"</?u>", "", text)
    return re.sub(r"\s+", " ", text).strip()


def search_notes(notes_dir: Path, query: str, limit: int = 30) -> list[dict]:
    """在本地 Markdown 笔记中执行多关键词 AND 检索。"""
    terms = [t.lower() for t in query.strip().split() if t.strip()]
    if not terms:
        return []

    hits: list[dict] = []
    for path in sorted(notes_dir.glob("*.md")):
        try:
            content = path.read_text(encoding="utf-8")
        except OSError:
            continue
        lines = content.splitlines()
        in_fence = False
        current_heading = path.stem
        current_slug = heading_slug(path.stem)
        current_heading_line = 1
        slug_counts: dict[str, int] = {}

        # 按小节聚合文本，既支持单行精确命中，也支持同一小节跨行匹配多词
        sections: list[dict] = [
            {
                "heading": current_heading,
                "slug": current_slug,
                "heading_line": 1,
                "lines": [],
            }
        ]

        for line_no, raw_line in enumerate(lines, start=1):
            if FENCE_RE.match(raw_line):
                in_fence = not in_fence
                continue
            if not in_fence:
                m = HEADING_RE.match(raw_line)
                if m:
                    h_title = m.group(2).strip()
                    base = heading_slug(h_title)
                    seen = slug_counts.get(base, 0)
                    slug_counts[base] = seen + 1
                    h_slug = base if seen == 0 else f"{base}-{seen}"
                    current_heading = h_title
                    current_slug = h_slug
                    current_heading_line = line_no
                    sections.append(
                        {
                            "heading": current_heading,
                            "slug": current_slug,
                            "heading_line": current_heading_line,
                            "lines": [],
                        }
                    )
                    continue
            sections[-1]["lines"].append((line_no, raw_line))

        for sec in sections:
            heading_lower = sec["heading"].lower()
            file_lower = path.name.lower()
            body_text = "\n".join(text for _, text in sec["lines"])
            haystack = f"{file_lower}\n{heading_lower}\n{body_text.lower()}"
            if not all(term in haystack for term in terms):
                continue

            score = 0
            for term in terms:
                if term in heading_lower:
                    score += 30
                elif term in file_lower:
                    score += 12
                score += min(10, body_text.lower().count(term) * 3)

            matched_line = sec["heading_line"]
            snippet = ""
            for line_no, raw_line in sec["lines"]:
                low = raw_line.lower()
                if any(term in low for term in terms):
                    plain = _markdown_plain_snippet(raw_line)
                    if plain:
                        matched_line = line_no
                        snippet = plain[:180]
                        break
            if not snippet:
                for line_no, raw_line in sec["lines"]:
                    plain = _markdown_plain_snippet(raw_line)
                    if plain:
                        snippet = plain[:180]
                        break

            hits.append(
                {
                    "file": path.name,
                    "heading": sec["heading"],
                    "slug": sec["slug"],
                    "line": matched_line,
                    "headingLine": sec["heading_line"],
                    "snippet": snippet,
                    "score": score,
                }
            )

    hits.sort(key=lambda item: (-item["score"], item["file"], item["line"]))
    return hits[: max(1, min(limit, 80))]


MACHINE_PROGRESS_ALLOWED_KEYS = {
    "stage1Done",
    "practiceAnswers",
    "mockAnswers",
    "codingDrafts",
    "codingPassed",
    "stepFillPassed",
    "trapsChecked",
    "mockBestScore",
}


def _is_strict_int(value) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _validate_machine_progress(payload: dict) -> tuple[dict | None, str | None]:
    if not isinstance(payload, dict):
        return None, "进度数据必须是 JSON 对象"
    unknown = set(payload.keys()) - MACHINE_PROGRESS_ALLOWED_KEYS
    if unknown:
        return None, f"包含未允许的字段：{sorted(unknown)}"

    cleaned: dict = {}
    if "stage1Done" in payload:
        if not isinstance(payload["stage1Done"], bool):
            return None, "stage1Done 必须是布尔值"
        cleaned["stage1Done"] = payload["stage1Done"]

    if "mockBestScore" in payload:
        score = payload["mockBestScore"]
        if score is not None and (not _is_strict_int(score) or score < 0 or score > 100):
            return None, "mockBestScore 必须是 null 或 0~100 的整数"
        cleaned["mockBestScore"] = score

    if "practiceAnswers" in payload:
        pa = payload["practiceAnswers"]
        if not isinstance(pa, dict):
            return None, "practiceAnswers 必须是对象"
        out_pa = {}
        for k, v in pa.items():
            if not isinstance(k, str) or not k or len(k) > 128:
                return None, "practiceAnswers 键非法"
            if not isinstance(v, dict) or set(v.keys()) != {"value", "correct"}:
                return None, f"practiceAnswers[{k}] 必须仅包含 value 与 correct"
            if not isinstance(v["correct"], bool):
                return None, f"practiceAnswers[{k}].correct 必须是布尔值"
            val = v["value"]
            valid_val = (
                (isinstance(val, str) and len(val) <= 512)
                or _is_strict_int(val)
                or (isinstance(val, list) and len(val) <= 32 and all(_is_strict_int(x) for x in val))
            )
            if not valid_val:
                return None, f"practiceAnswers[{k}].value 类型非法"
            out_pa[k] = {"value": val, "correct": v["correct"]}
        cleaned["practiceAnswers"] = out_pa

    if "mockAnswers" in payload:
        ma = payload["mockAnswers"]
        if not isinstance(ma, dict):
            return None, "mockAnswers 必须是对象"
        out_ma = {}
        for k, v in ma.items():
            if not isinstance(k, str) or not k or len(k) > 128:
                return None, "mockAnswers 键非法"
            if not (_is_strict_int(v) or (isinstance(v, str) and len(v) <= 512)):
                return None, f"mockAnswers[{k}] 必须是整数或字符串"
            out_ma[k] = v
        cleaned["mockAnswers"] = out_ma

    if "codingDrafts" in payload:
        cd = payload["codingDrafts"]
        if not isinstance(cd, dict):
            return None, "codingDrafts 必须是对象"
        out_cd = {}
        for k, v in cd.items():
            if not isinstance(k, str) or not k or len(k) > 128:
                return None, "codingDrafts 键非法"
            if not isinstance(v, str) or len(v.encode("utf-8")) > machine_exam_harnesses.MAX_CODE_BYTES:
                return None, f"codingDrafts[{k}] 必须是不超过 32 KiB 的字符串"
            out_cd[k] = v
        cleaned["codingDrafts"] = out_cd

    for map_key in ("codingPassed", "stepFillPassed", "trapsChecked"):
        if map_key in payload:
            m = payload[map_key]
            if not isinstance(m, dict):
                return None, f"{map_key} 必须是对象"
            out_m = {}
            for k, v in m.items():
                if not isinstance(k, str) or not k or len(k) > 128:
                    return None, f"{map_key} 键非法"
                if not isinstance(v, bool):
                    return None, f"{map_key}[{k}] 必须是布尔值"
                out_m[k] = v
            cleaned[map_key] = out_m

    return cleaned, None


def _machine_exam_gcc_status() -> tuple[bool, str]:
    gcc_path = shutil.which("gcc")
    if not gcc_path:
        return False, "未在 PATH 中找到 gcc"
    try:
        out = subprocess.run(
            [gcc_path, "--version"],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=5,
        )
        if out.returncode == 0:
            first_line = (out.stdout or out.stderr or "").splitlines()
            return True, (first_line[0].strip() if first_line else gcc_path)
        err_line = (out.stderr or out.stdout or "").splitlines()
        return False, (err_line[0].strip() if err_line else f"gcc --version 退出码 {out.returncode}")
    except Exception as exc:
        return False, f"gcc 检测异常：{exc}"


class ExerciseHandler(SimpleHTTPRequestHandler):
    ai_upstream = DEFAULT_UPSTREAM
    notes_dir: Path | None = None
    notes_vault: str = ""
    notes_prefix: str = ""
    machine_exam_progress_path: Path = DEFAULT_MACHINE_PROGRESS_PATH
    quiet = False

    def log_message(self, format: str, *args) -> None:
        if self.quiet or sys.stderr is None:
            return
        super().log_message(format, *args)

    def _allowed_origin(self) -> str:
        origin = (self.headers.get("Origin") or "").strip()
        return origin if origin and ALLOWED_ORIGIN_RE.match(origin) else ""

    def _send_cors_headers(self) -> None:
        origin = self._allowed_origin()
        if not origin:
            return
        self.send_header("Access-Control-Allow-Origin", origin)
        self.send_header("Vary", "Origin")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Allow-Private-Network", "true")

    def _is_matching_local_url(self, raw_url: str, *, exact_origin: bool = False) -> bool:
        if not raw_url:
            return False
        try:
            parsed = urllib.parse.urlsplit(raw_url)
        except ValueError:
            return False
        server_port = getattr(self.server, "server_port", None)
        if parsed.scheme != "http":
            return False
        if parsed.netloc.lower() not in {f"127.0.0.1:{server_port}", f"localhost:{server_port}"}:
            return False
        if exact_origin and (parsed.path or parsed.query or parsed.fragment):
            return False
        return True

    def _is_local_same_origin(self, *, require_origin: bool = False) -> bool:
        """严格 Fail-Closed 同源校验：缺失来源证明或非本机同端口一律拒绝（403）。"""
        server_port = getattr(self.server, "server_port", None)
        host = (self.headers.get("Host") or "").strip().lower()
        if host not in {f"127.0.0.1:{server_port}", f"localhost:{server_port}"}:
            return False

        if (self.headers.get("X-Machine-Exam-Client") or "").strip() != "1":
            return False

        sec_fetch = (self.headers.get("Sec-Fetch-Site") or "").strip().lower()
        if sec_fetch and sec_fetch != "same-origin":
            return False

        origin = (self.headers.get("Origin") or "").strip()
        referer = (self.headers.get("Referer") or "").strip()

        if origin and not self._is_matching_local_url(origin, exact_origin=True):
            return False
        if referer and not self._is_matching_local_url(referer, exact_origin=False):
            return False

        if require_origin:
            return bool(origin)

        # GET 请求也必须至少具备一项显式同源证明（Origin / Referer / Sec-Fetch-Site: same-origin）
        return bool(origin or referer or sec_fetch == "same-origin")

    def _send_json(self, status: int, payload: dict, *, cors: bool = True) -> None:
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        if cors:
            self._send_cors_headers()
        self.end_headers()
        self.wfile.write(raw)

    def _send_bytes(
        self,
        status: int,
        data: bytes,
        content_type: str,
        cache_control: str = "public, max-age=300",
    ) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", cache_control)
        self._send_cors_headers()
        self.end_headers()
        self.wfile.write(data)

    def _notes_root(self) -> Path | None:
        root = self.notes_dir
        if root is not None and root.is_dir():
            return root
        return None

    def _handle_notes_get(self, path: str, query_str: str) -> None:
        root = self._notes_root()
        if path == "/api/notes/health":
            file_count = len(list(root.glob("*.md"))) if root else 0
            self._send_json(
                200,
                {
                    "ok": True,
                    "available": bool(root),
                    "vault": self.notes_vault,
                    "prefix": self.notes_prefix,
                    "fileCount": file_count,
                },
            )
            return

        if not root:
            self._send_json(
                503,
                {
                    "ok": False,
                    "available": False,
                    "error": "未找到本地 Obsidian 笔记目录，请检查配置或使用 --notes-dir 指定。",
                },
            )
            return

        params = urllib.parse.parse_qs(query_str, keep_blank_values=False)

        if path == "/api/notes/list":
            files = []
            for md_path in sorted(root.glob("*.md")):
                try:
                    stat = md_path.stat()
                    text = md_path.read_text(encoding="utf-8")
                except OSError:
                    continue
                headings = parse_headings(text)
                first_h1 = next((h["title"] for h in headings if h["level"] == 1), md_path.stem)
                files.append(
                    {
                        "name": md_path.name,
                        "title": first_h1,
                        "size": stat.st_size,
                        "mtime": int(stat.st_mtime),
                        "headings": headings,
                    }
                )
            self._send_json(
                200,
                {
                    "available": True,
                    "vault": self.notes_vault,
                    "prefix": self.notes_prefix,
                    "files": files,
                },
            )
            return

        if path == "/api/notes/file":
            name = (params.get("name") or [""])[0]
            if not name.lower().endswith(".md"):
                self._send_json(400, {"error": "仅支持读取 Markdown 笔记文件"})
                return
            target = _safe_resolve_under(root, name)
            if not target or not target.is_file():
                self._send_json(404, {"error": "找不到指定的笔记文件"})
                return
            try:
                content = target.read_text(encoding="utf-8")
                mtime = int(target.stat().st_mtime)
            except OSError:
                self._send_json(500, {"error": "读取笔记文件失败"})
                return
            headings = parse_headings(content)
            first_h1 = next((h["title"] for h in headings if h["level"] == 1), target.stem)
            self._send_json(
                200,
                {
                    "name": target.name,
                    "title": first_h1,
                    "content": content,
                    "mtime": mtime,
                    "vault": self.notes_vault,
                    "prefix": self.notes_prefix,
                    "headings": headings,
                },
            )
            return

        if path == "/api/notes/section":
            name = (params.get("file") or params.get("name") or [""])[0]
            title = (params.get("title") or [""])[0] or None
            line_raw = (params.get("line") or [""])[0]
            line_num = int(line_raw) if line_raw.isdigit() else None
            if not name.lower().endswith(".md"):
                self._send_json(400, {"error": "仅支持读取 Markdown 笔记文件"})
                return
            target = _safe_resolve_under(root, name)
            if not target or not target.is_file():
                self._send_json(404, {"error": "找不到指定的笔记文件"})
                return
            try:
                content = target.read_text(encoding="utf-8")
            except OSError:
                self._send_json(500, {"error": "读取笔记文件失败"})
                return
            sec = extract_section(content, line=line_num, title=title)
            if not sec:
                self._send_json(404, {"error": "未在笔记中定位到指定小节"})
                return
            self._send_json(200, {"file": target.name, **sec})
            return

        if path == "/api/notes/search":
            q = (params.get("q") or [""])[0].strip()
            limit_raw = (params.get("limit") or ["30"])[0]
            limit = int(limit_raw) if limit_raw.isdigit() else 30
            if not q:
                self._send_json(200, {"query": "", "results": []})
                return
            results = search_notes(root, q, limit=limit)
            self._send_json(200, {"query": q, "results": results})
            return

        if path.startswith("/api/notes/asset/"):
            rel = urllib.parse.unquote(path[len("/api/notes/asset/") :])
            target = _safe_resolve_under(root, rel)
            if not target or not target.is_file() or target.suffix.lower() not in ALLOWED_ASSET_EXTS:
                self._send_json(404, {"error": "找不到指定的笔记附件"})
                return
            ctype, _ = mimetypes.guess_type(target.name)
            try:
                raw = target.read_bytes()
            except OSError:
                self._send_json(500, {"error": "读取附件失败"})
                return
            self._send_bytes(200, raw, ctype or "application/octet-stream")
            return

        self._send_json(404, {"error": "Not found"})

    def _read_json_body(self, max_bytes: int) -> tuple[dict | None, int | None, str | None]:
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            return None, 400, "Invalid Content-Length"
        if length <= 0:
            return None, 400, "请求体不能为空"
        if length > max_bytes:
            return None, 413, "请求体过大"
        raw = self.rfile.read(length)
        try:
            data = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            return None, 400, f"JSON 格式错误：{exc}"
        if not isinstance(data, dict):
            return None, 400, "请求体必须是 JSON 对象"
        return data, None, None

    def _handle_machine_exam_get(self, path: str) -> None:
        if not self._is_local_same_origin(require_origin=False):
            self._send_json(403, {"ok": False, "error": "仅允许本机同源访问上机考接口"}, cors=False)
            return

        if path == "/api/machine-exam/health":
            gcc_ok, gcc_info = _machine_exam_gcc_status()
            self._send_json(
                200,
                {
                    "ok": gcc_ok,
                    "gcc": gcc_info,
                    "problemCount": machine_exam_harnesses.PROBLEM_COUNT,
                },
                cors=False,
            )
            return

        if path == "/api/machine-exam/progress":
            target = self.machine_exam_progress_path
            with MACHINE_PROGRESS_LOCK:
                if target.is_file():
                    try:
                        data = json.loads(target.read_text(encoding="utf-8"))
                        cleaned, err = _validate_machine_progress(data)
                        if err is None and cleaned is not None:
                            self._send_json(200, cleaned, cors=False)
                            return
                    except Exception:
                        pass
            self._send_json(200, {}, cors=False)
            return

        self._send_json(404, {"error": "Not found"}, cors=False)

    def _handle_machine_exam_post(self, path: str) -> None:
        if not self._is_local_same_origin(require_origin=True):
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if 0 < length <= 4096:
                    self.rfile.read(length)
            except (ValueError, OSError):
                pass
            self._send_json(403, {"ok": False, "error": "仅允许本机同源访问上机考接口"}, cors=False)
            return

        if path == "/api/machine-exam/progress":
            payload, err_status, err_msg = self._read_json_body(MAX_MACHINE_PROGRESS_BYTES)
            if err_status is not None or payload is None:
                self._send_json(err_status or 400, {"ok": False, "error": err_msg or "请求无效"}, cors=False)
                return
            cleaned, val_err = _validate_machine_progress(payload)
            if val_err is not None or cleaned is None:
                self._send_json(400, {"ok": False, "error": val_err or "进度字段校验失败"}, cors=False)
                return
            target = self.machine_exam_progress_path
            tmp_path: Path | None = None
            try:
                with MACHINE_PROGRESS_LOCK:
                    target.parent.mkdir(parents=True, exist_ok=True)
                    with tempfile.NamedTemporaryFile(
                        mode="w",
                        encoding="utf-8",
                        dir=target.parent,
                        prefix="machine-exam-progress-",
                        suffix=".tmp",
                        delete=False,
                    ) as tf:
                        tmp_path = Path(tf.name)
                        json.dump(cleaned, tf, ensure_ascii=False, indent=2)
                    os.replace(tmp_path, target)
                    tmp_path = None
                self._send_json(200, {"ok": True}, cors=False)
            except OSError as exc:
                self._send_json(500, {"ok": False, "error": f"保存进度失败：{exc}"}, cors=False)
            finally:
                if tmp_path is not None:
                    try:
                        tmp_path.unlink(missing_ok=True)
                    except OSError:
                        pass
            return

        if path == "/api/machine-exam/run-c":
            payload, err_status, err_msg = self._read_json_body(MAX_MACHINE_RUN_BYTES)
            if err_status is not None or payload is None:
                self._send_json(
                    err_status or 400,
                    {"ok": False, "passedAll": False, "error": err_msg or "请求无效"},
                    cors=False,
                )
                return
            problem_id = payload.get("problemId")
            step_index = payload.get("stepIndex", 0)
            code = payload.get("code")
            if (
                not isinstance(problem_id, str)
                or not problem_id.strip()
                or isinstance(step_index, bool)
                or not isinstance(step_index, int)
                or not isinstance(code, str)
            ):
                self._send_json(
                    400,
                    {
                        "ok": False,
                        "passedAll": False,
                        "stage": "compile",
                        "compilerOutput": "参数错误：需要 problemId(str)、stepIndex(int)、code(str)",
                    },
                    cors=False,
                )
                return
            try:
                result = machine_exam_harnesses.run_c_submission(problem_id.strip(), step_index, code)
            except KeyError as exc:
                self._send_json(
                    400,
                    {
                        "ok": False,
                        "passedAll": False,
                        "stage": "compile",
                        "compilerOutput": f"未知题目或步骤：{exc}",
                    },
                    cors=False,
                )
                return
            except Exception as exc:
                self._send_json(
                    500,
                    {
                        "ok": False,
                        "passedAll": False,
                        "stage": "runtime",
                        "runtimeError": str(exc),
                    },
                    cors=False,
                )
                return
            self._send_json(200 if result.get("ok") else 400, result, cors=False)
            return

        self._send_json(404, {"error": "Not found"}, cors=False)

    def do_OPTIONS(self) -> None:
        path = urllib.parse.urlsplit(self.path).path
        if path.startswith("/api/machine-exam/"):
            self._send_json(403, {"ok": False, "error": "上机考接口不支持跨源预检"}, cors=False)
            return
        if path in {"/api/ai/chat/completions", "/api/ai/health"} or path.startswith("/api/notes/"):
            self.send_response(204)
            self._send_cors_headers()
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        self._send_json(404, {"error": "Not found"})

    def do_GET(self) -> None:
        parsed = urllib.parse.urlsplit(self.path)
        path = parsed.path
        if path == "/api/ai/health":
            self._send_json(200, {"ok": True, "model": DEFAULT_MODEL})
            return
        if path.startswith("/api/notes/"):
            self._handle_notes_get(path, parsed.query)
            return
        if path.startswith("/api/machine-exam/"):
            self._handle_machine_exam_get(path)
            return
        super().do_GET()

    def do_POST(self) -> None:
        path = urllib.parse.urlsplit(self.path).path
        if path.startswith("/api/machine-exam/"):
            self._handle_machine_exam_post(path)
            return
        if path != "/api/ai/chat/completions":
            self._send_json(404, {"error": "Not found"})
            return

        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self._send_json(400, {"error": "Invalid Content-Length"})
            return

        if length <= 0 or length > MAX_BODY_BYTES:
            self._send_json(413 if length > MAX_BODY_BYTES else 400, {"error": "请求体大小无效"})
            return

        body = self.rfile.read(length)
        req = urllib.request.Request(
            self.ai_upstream,
            data=body,
            headers={"Content-Type": "application/json"},
            method="POST",
        )

        try:
            with urllib.request.urlopen(req, timeout=90) as resp:
                ctype = resp.headers.get("Content-Type") or "application/json; charset=utf-8"
                self.send_response(resp.status)
                self.send_header("Content-Type", ctype)
                self._send_cors_headers()
                if "text/event-stream" in ctype:
                    self.send_header("Cache-Control", "no-cache")
                self.end_headers()
                while True:
                    chunk = resp.read1(512) if hasattr(resp, "read1") else resp.read(512)
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    self.wfile.flush()
        except urllib.error.HTTPError as err:
            err_body = err.read(4096)
            ctype = err.headers.get("Content-Type") or "application/json; charset=utf-8"
            try:
                self.send_response(err.code)
                self.send_header("Content-Type", ctype)
                self.send_header("Content-Length", str(len(err_body)))
                self._send_cors_headers()
                self.end_headers()
                if err_body:
                    self.wfile.write(err_body)
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                pass
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass
        except (urllib.error.URLError, OSError):
            try:
                self._send_json(
                    502,
                    {"error": "无法连接本机 GPT 网关（127.0.0.1:3425），请确认 magpie / Codex 网关已运行。"},
                )
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                pass


def main() -> None:
    parser = argparse.ArgumentParser(description="OS 练习室本地 HTTP 服务、AI 代理与 Obsidian 笔记只读服务")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--bind", default="127.0.0.1")
    parser.add_argument("--directory", default="dist")
    parser.add_argument(
        "--ai-upstream",
        default=os.environ.get("OS_AI_UPSTREAM") or DEFAULT_UPSTREAM,
    )
    parser.add_argument(
        "--notes-dir",
        default=None,
        help="本地 Obsidian OS 笔记目录（可选，默认自动探测）",
    )
    parser.add_argument("--quiet", action="store_true")
    args = parser.parse_args()

    directory = str(Path(args.directory).resolve())
    notes_cfg = resolve_notes_config(explicit_dir=args.notes_dir)
    ExerciseHandler.ai_upstream = args.ai_upstream
    ExerciseHandler.notes_dir = notes_cfg["notes_dir"]
    ExerciseHandler.notes_vault = notes_cfg["vault"]
    ExerciseHandler.notes_prefix = notes_cfg["prefix"]
    ExerciseHandler.quiet = args.quiet or (sys.stderr is None)
    handler = partial(ExerciseHandler, directory=directory)
    try:
        server = ThreadingHTTPServer((args.bind, args.port), handler)
    except OSError as err:
        if err.errno == errno.EADDRINUSE or getattr(err, "winerror", None) == 10048:
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{args.port}/api/ai/health", timeout=2) as resp:
                    if resp.status == 200:
                        return
            except Exception:
                pass
        raise
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
