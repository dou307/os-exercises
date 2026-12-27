#!/usr/bin/env python3
"""一键恢复已移出线上站点的超纲/异常归档题目。

用法示例（在仓库根目录执行）：
    python -X utf8 archive/excluded-out-of-scope/restore.py --list
    python -X utf8 archive/excluded-out-of-scope/restore.py --id c2-s3-0-q028
    python -X utf8 archive/excluded-out-of-scope/restore.py --topic monitor-cv
    python -X utf8 archive/excluded-out-of-scope/restore.py --all
    python -X utf8 archive/excluded-out-of-scope/restore.py --topic monitor-cv --dry-run

恢复后重新运行 ``python -X utf8 scripts/build.py`` 即可将这些题目重新纳入构建产物 ``dist/``。
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

ARCHIVE_DIR = Path(__file__).resolve().parent
REPO_ROOT = ARCHIVE_DIR.parents[1]
EXCLUDED_PATH = REPO_ROOT / "data" / "overrides" / "excluded-questions.json"
SNAPSHOT_PATH = ARCHIVE_DIR / "excluded-questions-snapshot.json"


def load_json(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="从本地归档恢复已剔除的题目到构建清单")
    parser.add_argument("--list", action="store_true", help="列出当前所有已剔除题目与专题标签")
    parser.add_argument("--id", action="append", default=[], dest="ids", help="按题号恢复（可重复传入）")
    parser.add_argument("--topic", action="append", default=[], dest="topics", help="按专题标签恢复（如 monitor-cv）")
    parser.add_argument("--all", action="store_true", help="恢复全部已剔除题目")
    parser.add_argument("--dry-run", action="store_true", help="仅预览将恢复的题号，不写入文件")
    args = parser.parse_args(argv)

    if not EXCLUDED_PATH.is_file():
        print(f"未找到 {EXCLUDED_PATH}", file=sys.stderr)
        return 1

    doc = load_json(EXCLUDED_PATH)
    entries = doc.get("excluded", [])

    if args.list or not (args.ids or args.topics or args.all):
        print(f"当前已剔除题目共 {len(entries)} 道（快照文件：{SNAPSHOT_PATH.name}）：")
        for item in entries:
            print(f"  - {item['id']:16s} [{item['topic']:15s}] Ch{item['primaryChapterId']:3s} | {item['reason']}")
        return 0

    target_ids = set(args.ids)
    target_topics = set(args.topics)
    kept = []
    restored = []
    for item in entries:
        if args.all or item["id"] in target_ids or item.get("topic") in target_topics:
            restored.append(item)
        else:
            kept.append(item)

    if not restored:
        print("没有匹配到可恢复的题目，请用 --list 查看当前清单。")
        return 0

    print(f"将恢复 {len(restored)} 道题：{[x['id'] for x in restored]}")
    if args.dry_run:
        print("（--dry-run 模式，未修改文件）")
        return 0

    doc["excluded"] = kept
    EXCLUDED_PATH.write_text(json.dumps(doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"已更新 {EXCLUDED_PATH.relative_to(REPO_ROOT)}（剩余剔除 {len(kept)} 道）。")
    print("请接着运行：python -X utf8 scripts/build.py")
    return 0


if __name__ == "__main__":
    sys.exit(main())
