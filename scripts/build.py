#!/usr/bin/env python3
"""把数据与前端资源组装成可运行的静态站点 ``dist/``。

``dist/`` 是可重建产物，不提交；所有输入都在仓库内（``data/``、``app/``、``vendor/``）。

产物结构：

    dist/
    ├─ index.html / styles.css / js/…      前端应用
    ├─ data/meta.json                      章节、题量、学习默认值
    ├─ data/index.json                     全库轻量索引（搜索、错题、统计）
    ├─ data/questions/ch1.json …           按主归属章节切分的完整题目
    ├─ data/topics.json / errata.json
    └─ vendor/kaoyan-408-os/               原题库快照（原站阅读入口）
    └─ vendor/katex/                       本地公式渲染资源
"""

from __future__ import annotations

import json
import shutil
import sys
from collections import Counter, OrderedDict
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "data"
APP = ROOT / "app"
VENDOR = ROOT / "vendor" / "kaoyan-408-os"
DIST = ROOT / "dist"

TIER_LABELS = {
    "core": "核心",
    "bridge": "桥接",
    "later": "稍后",
    "supplement": "补充",
    "disputed": "争议",
}

# 上游页面统一从 jsDelivr 加载 KaTeX；构建时改写为本地相对路径，保证断网可用。
# 注意：只改 dist 副本，vendor/ 快照保持原始字节。
CDN_REWRITES = [
    ("https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.css", "katex.min.css"),
    ("https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.js", "katex.min.js"),
    ("https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/contrib/auto-render.min.js", "auto-render.min.js"),
]


def localize_vendor_pages(target_root: Path) -> int:
    """把 dist 内上游页面的 CDN 公式资源改成相对路径，返回改写的文件数。"""
    rewritten = 0
    for path in target_root.rglob("*.html"):
        rel = path.relative_to(target_root)
        prefix = "../" * len(rel.parts)  # 回到 dist/vendor/
        raw = path.read_bytes().decode("utf-8")
        updated = raw
        for url, filename in CDN_REWRITES:
            updated = updated.replace(url, f"{prefix}katex/{filename}")
        if updated != raw:
            path.write_bytes(updated.encode("utf-8"))
            rewritten += 1
    return rewritten


def load_local_config() -> dict:
    """读取本机笔记路径配置；缺失或格式错误时返回空，不硬编码 vault 名称。"""
    path = ROOT / "config.local.json"
    if not path.exists():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(data, dict):
            raise ValueError("顶层不是对象")
        return data
    except (json.JSONDecodeError, ValueError, OSError) as error:
        print(f"  警告：config.local.json 无法解析（{error}），笔记链接保持关闭。")
        return {}


def load(name: str) -> dict:
    return json.loads((DATA / name).read_text(encoding="utf-8"))


def main() -> int:
    questions_doc = load("questions.json")
    mappings_doc = load("mappings.json")
    chapters_doc = load("chapters.json")
    topics_doc = load("topics.json")
    study = load("study-defaults.json")
    errata = load("overrides/errata.json")

    excluded_path = DATA / "overrides" / "excluded-questions.json"
    excluded_ids: set[str] = set()
    if excluded_path.exists():
        excluded_doc = json.loads(excluded_path.read_text(encoding="utf-8"))
        excluded_ids = {str(item["id"]) for item in excluded_doc.get("excluded", []) if item.get("id")}

    zju_notes_path = DATA / "overrides" / "zju-notes.json"
    zju_notes_map: dict[str, str] = {}
    if zju_notes_path.exists():
        zju_notes_doc = json.loads(zju_notes_path.read_text(encoding="utf-8"))
        zju_notes_map = {
            str(k): str(v).strip()
            for k, v in (zju_notes_doc.get("byQuestion") or {}).items()
            if str(v).strip()
        }

    errata_by_q: dict[str, list[dict]] = {}
    for entry in errata["entries"]:
        errata_by_q.setdefault(entry["questionId"], []).append(entry)

    questions = []
    followups = {row["questionId"]: row for row in load("reviews/dispute-followup.json")["questions"]}
    year_notices = {row["questionId"]: row for row in load("reviews/exam-years.json")["questions"] if row.get("displayNotice")}
    for q in questions_doc["questions"]:
        if q["id"] in excluded_ids:
            continue
        m = mappings_doc["byQuestion"][q["id"]]
        merged = OrderedDict(q)
        merged["primaryChapterId"] = m["primaryChapterId"]
        merged["secondaryChapterIds"] = m.get("secondaryChapterIds", [])
        merged["topicIds"] = m.get("topicIds", [])
        merged["prerequisiteTopicIds"] = m.get("prerequisiteTopicIds", [])
        merged["readinessTier"] = m["readinessTier"]
        merged["mappingStatus"] = m["mappingStatus"]
        merged["mappingReason"] = m["mappingReason"]
        merged["reviewStatus"] = m.get("reviewStatus", "unreviewed")
        merged["answerReview"] = m.get("answerReview")
        merged["prerequisiteGaps"] = m.get("prerequisiteGaps", [])
        merged["errata"] = errata_by_q.get(q["id"], [])
        if q["id"] in followups:
            if followups[q["id"]]["sourceContentHash"] != q["source"]["contentHash"]:
                raise ValueError(f"争议复审来源哈希失效：{q['id']}")
            merged["disputeFollowup"] = followups[q["id"]]
        if q["id"] in year_notices:
            if year_notices[q["id"]]["sourceContentHash"] != q["source"]["contentHash"]:
                raise ValueError(f"年份核查来源哈希失效：{q['id']}")
            merged["yearAuditNotice"] = year_notices[q["id"]]["displayNotice"]
        merged["scoring"] = (
            "excluded"
            if any(e.get("scoring") == "excluded" for e in merged["errata"])
            else ("auto" if q["type"] == "single_choice" else "self_assess")
        )
        questions.append(merged)

    if DIST.exists():
        if DIST.resolve() != ROOT.resolve() / "dist" or DIST.is_symlink():
            raise RuntimeError("dist 指向项目外或为链接，停止清理；请检查构建目录")
        shutil.rmtree(DIST)
    (DIST / "data" / "questions").mkdir(parents=True)

    # ---- 前端资源 ----
    for name in ("index.html", "styles.css"):
        shutil.copy2(APP / name, DIST / name)
    shutil.copytree(APP / "js", DIST / "js")
    shutil.copytree(APP / "vendor", DIST / "vendor")
    if (APP / "machine-exam").is_dir():
        shutil.copytree(APP / "machine-exam", DIST / "machine-exam")
    shutil.copytree(VENDOR, DIST / "vendor" / "kaoyan-408-os")
    localized = localize_vendor_pages(DIST / "vendor" / "kaoyan-408-os")

    # ---- 可选：浙大本校期末真题 / 作业 / 小测题库（按所属章节合入各章，同时保留套卷索引） ----
    confirmed_chapters = {str(c) for c in study.get("confirmedCompletedChapters", [])}
    zju_path = DATA / "zju-exams.json"
    zju_assets_src = DATA / "zju-assets"
    zju_doc = None
    zju_meta = None
    zju_merged_questions: list[dict] = []
    if zju_path.exists():
        zju_doc = json.loads(zju_path.read_text(encoding="utf-8"))
        zju_questions = [zq for zq in zju_doc.get("questions", []) if zq.get("id") not in excluded_ids]
        set_title_map = {s["id"]: s.get("title", s["id"]) for s in zju_doc.get("sets", [])}
        zju_by_set: dict[str, list[dict]] = {}
        for zq in zju_questions:
            merged_zq = OrderedDict(zq)
            ch_id = str(zq.get("primaryChapterId") or "1")
            merged_zq["primaryChapterId"] = ch_id
            # 按与 408 相同的课程进度规则设置初始分层：已学章归 core，未学章归 later，确保同章内 408 与浙大题平权融合
            merged_zq["readinessTier"] = "core" if ch_id in confirmed_chapters else "later"
            src = dict(zq.get("source") or {})
            src["bank"] = "zju"
            src["setTitle"] = set_title_map.get(zq["setId"], zq["setId"])
            merged_zq["source"] = src
            zju_by_set.setdefault(zq["setId"], []).append(merged_zq)
            zju_merged_questions.append(merged_zq)
        zju_sets_meta = []
        for s in zju_doc.get("sets", []):
            s_items = zju_by_set.get(s["id"], [])
            zju_sets_meta.append(
                {
                    **s,
                    "counts": {
                        "total": len(s_items),
                        "singleChoice": sum(1 for item in s_items if item["type"] == "single_choice"),
                        "constructed": sum(1 for item in s_items if item["type"] != "single_choice"),
                        "scored": sum(1 for item in s_items if item.get("scoring") == "auto"),
                    },
                }
            )
        zju_meta = {
            "datasetVersion": zju_doc.get("datasetVersion", ""),
            "total": len(zju_merged_questions),
            "singleChoice": sum(1 for item in zju_merged_questions if item["type"] == "single_choice"),
            "constructed": sum(1 for item in zju_merged_questions if item["type"] != "single_choice"),
            "sets": zju_sets_meta,
        }
        if zju_assets_src.exists() and any(zju_assets_src.iterdir()):
            shutil.copytree(zju_assets_src, DIST / "assets" / "zju")

    all_questions = questions + zju_merged_questions

    # ---- 可选：全站题干与选项英文覆盖层（仅替换题干/选项，解析/答案/UI 保持原样） ----
    en_stems_path = DATA / "overrides" / "en-stems.json"
    en_applied = 0
    if en_stems_path.exists():
        en_doc = json.loads(en_stems_path.read_text(encoding="utf-8"))
        en_map = en_doc.get("byQuestion", {})
        for q in all_questions:
            ov = en_map.get(q["id"])
            if not ov:
                continue
            q["stemHtml"] = ov["stemHtml"]
            q["stemText"] = ov["stemText"]
            if "options" in ov and isinstance(ov["options"], list):
                q["options"] = ov["options"]
            if "optionBlocks" in ov and isinstance(ov["optionBlocks"], list):
                q["optionBlocks"] = ov["optionBlocks"]
            en_applied += 1

    # ---- 可选：浙大口径提醒覆盖层（仅在存在真实口径差异/高频陷阱的题目解析区按需显示） ----
    zju_notes_applied = 0
    if zju_notes_map:
        for q in all_questions:
            note = zju_notes_map.get(q["id"])
            if note:
                q["zjuScopeNote"] = note
                zju_notes_applied += 1

    if zju_doc is not None:
        (DIST / "data" / "zju-exams.json").write_text(
            json.dumps({**zju_doc, "questions": zju_merged_questions}, ensure_ascii=False, separators=(",", ":")) + "\n",
            encoding="utf-8",
        )

    # ---- 按章节写入合并后的题目文件 ----
    by_chapter: dict[str, list[dict]] = {}
    for q in all_questions:
        by_chapter.setdefault(q["primaryChapterId"] or "unmapped", []).append(q)

    for chapter_id, items in by_chapter.items():
        payload = {
            "chapterId": chapter_id,
            "datasetVersion": questions_doc["datasetVersion"],
            "questions": items,
        }
        (DIST / "data" / "questions" / f"{chapter_id}.json").write_text(
            json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8"
        )

    chapter_meta = []
    for chapter in chapters_doc["chapters"]:
        items = by_chapter.get(chapter["id"], [])
        tiers = Counter(q["readinessTier"] for q in items)
        statuses = Counter(q["reviewStatus"] for q in items)
        zju_count = sum(1 for q in items if (q.get("source") or {}).get("bank") == "zju")
        chapter_meta.append(
            {
                "id": chapter["id"],
                "order": chapter["order"],
                "kind": chapter["kind"],
                "title": chapter["title"],
                "titleZh": chapter["titleZh"],
                "file": chapter["file"],
                "topicIds": chapter["topicIds"],
                "counts": {
                    "total": len(items),
                    "baseTotal": len(items) - zju_count,
                    "zjuTotal": zju_count,
                    "core": tiers.get("core", 0),
                    "bridge": tiers.get("bridge", 0),
                    "later": tiers.get("later", 0),
                    "supplement": tiers.get("supplement", 0),
                    "disputed": statuses.get("disputed", 0),
                    "systematic": statuses.get("systematic", 0),
                    "unreviewed": statuses.get("unreviewed", 0) + statuses.get("systematic", 0),
                    "scored": sum(1 for q in items if q["scoring"] == "auto"),
                    "coreScored": sum(1 for q in items if q["scoring"] == "auto" and q["readinessTier"] == "core"),
                    "coreSelfAssess": sum(
                        1 for q in items if q["scoring"] == "self_assess" and q["readinessTier"] == "core"
                    ),
                },
            }
        )

    local_config = load_local_config()
    vault = (local_config.get("obsidianVault") or "").strip()
    notes_root = (local_config.get("notesRoot") or "").strip()

    type_totals = Counter(q["type"] for q in all_questions)
    merged_counts = {
        **questions_doc["counts"],
        "total": len(all_questions),
        "baseTotal": len(questions),
        "zjuTotal": len(zju_merged_questions),
        "excludedCount": len(excluded_ids),
        "zjuScopeNoteCount": zju_notes_applied,
        "byType": dict(type_totals),
    }

    meta = {
        "schemaVersion": 1,
        "datasetVersion": questions_doc["datasetVersion"],
        "generatedAt": date.today().isoformat(),
        "upstream": questions_doc["upstream"],
        "counts": merged_counts,
        "studyDefaults": study,
        "chapters": chapter_meta,
        "tierLabels": TIER_LABELS,
        "zjuExams": zju_meta,
        "notes": {
            "configured": bool(vault),
            "vault": vault,
            "root": notes_root,
        },
    }
    (DIST / "data" / "meta.json").write_text(
        json.dumps(meta, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8"
    )

    chapter_text_map = {c["id"]: f"{c['titleZh']} {c['title']}" for c in chapter_meta}
    index_items = []
    for q in all_questions:
        src = q.get("source") or {}
        is_zju = src.get("bank") == "zju"
        entry = {
            "id": q["id"],
            "ch": q["primaryChapterId"],
            "chapterText": chapter_text_map.get(q["primaryChapterId"], ""),
            "sec": src.get("sectionTitle", ""),
            "sub": src.get("subsectionTitle"),
            "label": src.get("originalLabel", ""),
            "type": q["type"],
            "tier": q["readinessTier"],
            "status": q["mappingStatus"],
            "review": q["reviewStatus"],
            "scoring": q["scoring"],
            "bank": "zju" if is_zju else "408",
            # 只允许本次新增争议的旧单选自动记录作为历史事实迁入，不恢复其计分。
            "legacyAutoAllowed": (not is_zju) and q.get("chapter") in ("ch2", "ch3", "ch4", "ch5") and q["type"] == "single_choice" and q["reviewStatus"] == "disputed",
            # 题干保留全文：索引同时承担搜索语料，截断会让长题干的题搜不到关键词。
            # 题单里只显示前 90 字，靠 CSS 省略，不需要在数据层裁剪。
            "stem": q["stemText"],
            "topics": q["topicIds"],
            "errata": len(q.get("errata", [])),
            "answer": q["originalAnswer"],
        }
        if is_zju:
            entry["setId"] = q["setId"]
            entry["setTitle"] = src.get("setTitle", q["setId"])
            entry["year"] = src.get("year", "")
            entry["teacher"] = src.get("teacher", "")
        index_items.append(entry)
    (DIST / "data" / "index.json").write_text(
        json.dumps({"datasetVersion": questions_doc["datasetVersion"], "questions": index_items}, ensure_ascii=False, separators=(",", ":")) + "\n",
        encoding="utf-8",
    )

    shutil.copy2(DATA / "topics.json", DIST / "data" / "topics.json")
    filtered_errata = {
        **errata,
        "entries": [e for e in errata.get("entries", []) if e.get("questionId") not in excluded_ids],
    }
    (DIST / "data" / "errata.json").write_text(
        json.dumps(filtered_errata, ensure_ascii=False, indent=1) + "\n", encoding="utf-8"
    )

    total_bytes = sum(p.stat().st_size for p in DIST.rglob("*") if p.is_file())
    print(f"构建完成：dist/（共 {len(all_questions)} 道题：408 基准 {len(questions)} + 浙大真题 {len(zju_merged_questions)}，{len(by_chapter)} 个章节文件，{total_bytes / 1024 / 1024:.1f} MB）")
    print(f"  上游页面公式资源本地化：{localized} 个 HTML 文件")
    print(f"  笔记链接：{'已配置 ' + vault if vault else '未配置（config.local.json 缺失或未填 obsidianVault）'}")
    ch1 = next((c for c in chapter_meta if c["id"] == "1"), None)
    if ch1:
        print(f"  第一章：共 {ch1['counts']['total']} 道，核心 {ch1['counts']['core']}、桥接 {ch1['counts']['bridge']}、"
              f"补充 {ch1['counts']['supplement']}、争议 {ch1['counts']['disputed']}；"
              f"核心可自动判分 {ch1['counts']['coreScored']} 道 + 自评 {ch1['counts']['coreSelfAssess']} 道")
    return 0


if __name__ == "__main__":
    sys.exit(main())
