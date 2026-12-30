#!/usr/bin/env python3
"""将精简后的 Obsidian OS 全 16 章真实标题与行号同步回练习站数据层。

同步范围：
1. 读取本地 Obsidian OS 全 16 篇正文，重写 ``docs/audit/notes-outline.json``（真实 SHA-256、标题与精确行号），
   同时为所有保留小节锁死既有 ``topicId``，避免重排编号破坏旧映射。
2. 将已随精简版移除的极少数旧 topicId（如 t3-4-1、t6-6/t6-6-1、t10-4-7、t12-2-12）在
   ``data/reviews/ch2..5.json`` 中平滑重映射到最近的现存小节，并同步更新全部 ``noteEvidence.noteLine``。
3. 自动调用 ``scripts/build_mappings.py`` 重新生成 ``data/chapters.json``、``data/topics.json``、
   ``data/mappings.json``，并校验 100% 锚点全部命中真实 Obsidian 行号（0 死锚点）。
"""

from __future__ import annotations

import hashlib
import json
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "data"
OUTLINE_PATH = ROOT / "docs" / "audit" / "notes-outline.json"
LOCAL_CONFIG_PATH = ROOT / "config.local.json"

# 已从精简版笔记中移除的旧 topicId -> 最近的现存有效 topicId
REMOVED_TOPIC_REMAP = {
    "t3-4-1": "t3-2-3",   # Restricted Operations -> Context Switch
    "t4-6-2": "t4-6",     # Signal Handling -> Threading Issues（Ch4 笔记已精简移除）
    "t4-6-4": "t4-6",     # Thread-Local Storage -> Threading Issues（同上）
    "t4-6-5": "t4-6",     # Scheduler Activation -> Threading Issues（同上）
    "t6-6": "t6-5",       # Monitors -> Semaphores（Monitor 单选题已在 build.py 剔除；保留信号量题的辅助标签改指 Semaphores）
    "t6-6-1": "t6-5",     # Monitor Usage -> Semaphores（同上）
    "t10-4-7": "t10-4",   # Page-Buffering -> Page Replacement
    "t12-2-12": "t12-3",  # Kernel Data Structures -> Transforming I/O Requests to Hardware Operations
}


def strip_zh_suffix(text: str) -> str:
    cleaned = re.sub(r"^(?:[🔥🟡]\s+)+", "", text.strip())
    return re.sub(r"（[^）]+）$", "", cleaned).strip()


def norm_key(text: str) -> str:
    s = strip_zh_suffix(text).lower()
    s = re.sub(r"[^a-z0-9\u4e00-\u9fff]+", "", s)
    return s


def parse_md_headings(md_path: Path) -> list[dict]:
    headings: list[dict] = []
    in_code = False
    fence = "`" * 3
    for lineno, raw_line in enumerate(md_path.read_text(encoding="utf-8").splitlines(), start=1):
        s = raw_line.strip()
        if s.startswith(fence):
            in_code = not in_code
            continue
        if in_code:
            continue
        m = re.match(r"^(#{1,3})\s+(.+?)\s*$", s)
        if not m:
            continue
        level = len(m.group(1))
        full_text = m.group(2).strip()
        en_text = strip_zh_suffix(full_text) or full_text
        headings.append({"level": level, "text": en_text, "fullText": full_text, "line": lineno})
    return headings


def remap_list(items: list[str]) -> list[str]:
    seen: list[str] = []
    for tid in items:
        mapped = REMOVED_TOPIC_REMAP.get(tid, tid)
        if mapped not in seen:
            seen.append(mapped)
    return seen


def resolve_notes_root(cli_value: Path | None) -> Path | None:
    if cli_value is not None:
        return cli_value.expanduser()
    if not LOCAL_CONFIG_PATH.is_file():
        return None
    try:
        config = json.loads(LOCAL_CONFIG_PATH.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise ValueError(f"config.local.json 无法解析：{exc}") from exc
    raw = config.get("notesRoot")
    if not isinstance(raw, str) or not raw.strip():
        return None
    return Path(raw).expanduser()


def main() -> int:
    import argparse

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--notes-root", type=Path, help="Obsidian OS 笔记根目录")
    args = parser.parse_args()
    try:
        obs_dir = resolve_notes_root(args.notes_root)
    except ValueError as exc:
        print(f"错误：{exc}", file=sys.stderr)
        return 2
    if obs_dir is None:
        print(
            "错误：未找到笔记根目录。请传入 --notes-root <目录>，"
            "或在 gitignored 的 config.local.json 中设置 notesRoot。",
            file=sys.stderr,
        )
        return 2
    if not obs_dir.is_dir():
        print(f"错误：找不到 Obsidian 笔记目录 {obs_dir}", file=sys.stderr)
        return 1

    old_outline = json.loads(OUTLINE_PATH.read_text(encoding="utf-8"))
    old_topics = json.loads((DATA / "topics.json").read_text(encoding="utf-8"))["topics"]
    old_by_id = {t["id"]: t for t in old_topics}

    # 按章建立旧小节索引：(parent_norm, level, title_norm) -> topic dict
    old_by_chapter: dict[str, list[dict]] = {}
    for t in old_topics:
        old_by_chapter.setdefault(str(t["chapterId"]), []).append(t)

    new_chapters_outline = []
    live_topic_map: dict[str, dict] = {}
    matched_count = 0
    new_heading_count = 0

    for ch in old_outline["chapters"]:
        key = str(ch["chapter_key"])
        md_file = ch["file"]
        md_path = obs_dir / md_file
        if not md_path.is_file():
            raise FileNotFoundError(f"缺少笔记文件：{md_path}")
        raw_bytes = md_path.read_bytes()
        sha = hashlib.sha256(raw_bytes).hexdigest()
        headings = parse_md_headings(md_path)

        ch_old = old_by_chapter.get(key, [])
        used_old_ids: set[str] = set()
        used_new_ids: set[str] = set()
        # 收集同章旧小节查找表
        def find_old_match(level: int, text: str, parent_h2_old_id: str | None) -> dict | None:
            nk = norm_key(text)
            # 1) 精确匹配同父级 + 同层级 + 同标题
            for t in ch_old:
                if t["id"] in used_old_ids:
                    continue
                if t["level"] == level and t["parentId"] == parent_h2_old_id and norm_key(t["title"]) == nk:
                    return t
            # 2) 同层级 + 同标题（父级可能精简合并，但排除同名易混子标题如 Usage）
            if nk not in {"usage", "implementation", "overview", "background", "basic", "performance", "efficiency"}:
                for t in ch_old:
                    if t["id"] in used_old_ids:
                        continue
                    if t["level"] == level and norm_key(t["title"]) == nk:
                        return t
            # 3) 跨层级提升（如 System Boot 从 H3 升为 H2、Performance --> 改为 Performance）
            if nk not in {"usage", "implementation", "overview", "background", "basic"}:
                for t in ch_old:
                    if t["id"] in used_old_ids:
                        continue
                    if norm_key(t["title"]) == nk:
                        return t
            return None

        out_headings = []
        current_h2_id: str | None = None
        extra_idx = 1
        for h in headings:
            if h["level"] == 1:
                out_headings.append({"level": 1, "text": h["text"], "line": h["line"]})
                continue
            parent_for_match = None if h["level"] == 2 else current_h2_id
            matched = find_old_match(h["level"], h["text"], parent_for_match)
            if matched:
                tid = matched["id"]
                used_old_ids.add(tid)
                matched_count += 1
            else:
                # 新出现或合并改名后的标题，分配不与任何旧 ID 冲突的新 ID
                while True:
                    cand = f"t{key}-n{extra_idx}"
                    extra_idx += 1
                    if cand not in old_by_id and cand not in used_new_ids:
                        tid = cand
                        break
                new_heading_count += 1
            used_new_ids.add(tid)
            if h["level"] == 2:
                current_h2_id = tid
                parent_id = None
            else:
                parent_id = current_h2_id
            out_headings.append(
                {
                    "level": h["level"],
                    "text": h["text"],
                    "line": h["line"],
                    "topicId": tid,
                    "parentId": parent_id,
                }
            )
            live_topic_map[tid] = {
                "id": tid,
                "chapterId": key,
                "level": h["level"],
                "parentId": parent_id,
                "title": h["text"],
                "noteFile": md_file,
                "noteLine": h["line"],
            }

        new_chapters_outline.append(
            {
                "chapter_key": key,
                "file": md_file,
                "sha256": sha,
                "headings": out_headings,
            }
        )

    OUTLINE_PATH.write_text(
        json.dumps({"note_count": len(new_chapters_outline), "chapters": new_chapters_outline}, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    print(f"已刷新 {OUTLINE_PATH.relative_to(ROOT)}：保留既有 topicId {matched_count} 个，新增/合并标题 {new_heading_count} 个，总计 {len(live_topic_map)} 个有效小节。")

    # 同步更新 data/reviews/ch2..5.json 中的 topicIds / prerequisiteTopicIds / noteEvidence.noteLine
    for review_name in ("ch2.json", "ch3.json", "ch4.json", "ch5.json"):
        rpath = DATA / "reviews" / review_name
        rdoc = json.loads(rpath.read_text(encoding="utf-8"))
        remapped_qs = 0
        for row in rdoc["questions"]:
            m = row["mapping"]
            old_t = list(m["topicIds"])
            old_p = list(m["prerequisiteTopicIds"])
            m["topicIds"] = remap_list(old_t)
            m["prerequisiteTopicIds"] = remap_list(old_p)
            if m["topicIds"] != old_t or m["prerequisiteTopicIds"] != old_p:
                remapped_qs += 1
            # 重新生成精确的 noteEvidence
            new_ev = []
            for tid in m["prerequisiteTopicIds"]:
                if tid not in live_topic_map:
                    raise KeyError(f"{review_name} {row['questionId']} 引用了不存在的 topicId: {tid}")
                tinfo = live_topic_map[tid]
                new_ev.append({"topicId": tid, "noteFile": tinfo["noteFile"], "noteLine": tinfo["noteLine"]})
            row["noteEvidence"] = new_ev
        rpath.write_text(json.dumps(rdoc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print(f"  同步 {rpath.relative_to(ROOT)}：重映射 {remapped_qs} 题，刷新全部 noteEvidence 行号。")

    # 校验 zju-exams.json 的全部 topicIds 均在 live_topic_map 中
    zju_path = DATA / "zju-exams.json"
    zju_doc = json.loads(zju_path.read_text(encoding="utf-8"))
    zju_remapped = 0
    for zq in zju_doc["questions"]:
        old_t = list(zq.get("topicIds", []))
        new_t = remap_list(old_t)
        for tid in new_t:
            if tid not in live_topic_map:
                raise KeyError(f"zju-exams.json {zq['id']} 引用了不存在的 topicId: {tid}")
        if new_t != old_t:
            zq["topicIds"] = new_t
            zju_remapped += 1
    if zju_remapped:
        zju_path.write_text(json.dumps(zju_doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"  校验 zju-exams.json：{len(zju_doc['questions'])} 题 topicIds 100% 命中有效精简笔记锚点（重映射 {zju_remapped} 题）。")

    # 重新执行 build_mappings.py，重新生成 chapters.json / topics.json / mappings.json / errata.json
    res = subprocess.run([sys.executable, "-X", "utf8", str(ROOT / "scripts" / "build_mappings.py")], cwd=str(ROOT))
    if res.returncode != 0:
        return res.returncode

    # 终检：逐条核对 topics.json 的每一行在真实 Obsidian 文件中确实是标题行
    topics_out = json.loads((DATA / "topics.json").read_text(encoding="utf-8"))["topics"]
    file_lines_cache: dict[str, list[str]] = {}
    bad_lines = []
    for t in topics_out:
        nf = t["noteFile"]
        if nf not in file_lines_cache:
            file_lines_cache[nf] = (obs_dir / nf).read_text(encoding="utf-8").splitlines()
        ln = t["noteLine"]
        lines = file_lines_cache[nf]
        if ln < 1 or ln > len(lines) or not lines[ln - 1].lstrip().startswith("#"):
            bad_lines.append((t["id"], nf, ln))
    if bad_lines:
        print(f"锚点校验失败：{bad_lines[:10]}", file=sys.stderr)
        return 1
    print(f"✓ 终检通过：{len(topics_out)}/{len(topics_out)} 个知识点锚点 100% 精确指向精简后 Obsidian 笔记的真实标题行（0 死锚点）。")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
