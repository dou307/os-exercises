"""本地静态服务 + 同源流式 AI 代理 + 本地 Obsidian 笔记只读接口。"""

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
import sys
import urllib.error
import urllib.parse
import urllib.request

DEFAULT_UPSTREAM = "http://127.0.0.1:3425/v1/chat/completions"
DEFAULT_MODEL = "auto/gpt-6-luna"
MAX_BODY_BYTES = 256 * 1024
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
        for i, h in enumerate(headings):
            if h["title"].strip().lower() == norm_target or h["slug"] == target_slug:
                target_idx = i
                break
        if target_idx is None:
            for i, h in enumerate(headings):
                if norm_target in h["title"].strip().lower():
                    target_idx = i
                    break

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


class ExerciseHandler(SimpleHTTPRequestHandler):
    ai_upstream = DEFAULT_UPSTREAM
    notes_dir: Path | None = None
    notes_vault: str = ""
    notes_prefix: str = ""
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

    def _send_json(self, status: int, payload: dict) -> None:
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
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

    def do_OPTIONS(self) -> None:
        path = urllib.parse.urlsplit(self.path).path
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
        super().do_GET()

    def do_POST(self) -> None:
        path = urllib.parse.urlsplit(self.path).path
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
