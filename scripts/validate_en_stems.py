#!/usr/bin/env python3
"""严格校验全站题干与选项英文覆盖层（data/overrides/en-stems.json 与 dist/ 产物）。

硬性要求：
1. 全库 1011 道题（408 基准 760 题 + 浙大真题 251 题）最终构建出的题干与选项（stemHtml、stemText、options、optionBlocks）
   中不得残留任何中文汉字（[\\u4e00-\\u9fff] 为 0）。
2. 每道题的选项数量与 key 序列、multi_blank 选项块数量、<img> src 集合、<table> 数量、<pre> 数量均与原题严格一致。
3. 不得出现 <script>、on*= 事件属性、javascript: 或本机绝对路径/私密路径。
4. 参考答案（originalAnswer）与参考解析（originalExplanationHtml）保持原样未改动。
"""

from __future__ import annotations

import json
import re
import sys
from html.parser import HTMLParser
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "data"
DIST = ROOT / "dist"
EN_PATH = DATA / "overrides" / "en-stems.json"

ZH_RE = re.compile(r"[\u4e00-\u9fff]")
FORBIDDEN_RE = re.compile(
    r"<script\b|javascript:|\bon\w+\s*=|"
    r"(?:[A-Z]:[\\/]|/(?:Users|home)/[^\\/\s]+)",
    re.I,
)


class StructParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.tables = 0
        self.pres = 0
        self.imgs: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        t = tag.lower()
        if t == "table":
            self.tables += 1
        elif t == "pre":
            self.pres += 1
        elif t == "img":
            ad = {k.lower(): (v or "") for k, v in attrs}
            self.imgs.append(ad.get("src", ""))


def struct_of(html: str) -> tuple[int, int, list[str]]:
    p = StructParser()
    p.feed(html or "")
    return p.tables, p.pres, p.imgs


def main() -> int:
    errors: list[str] = []
    if not EN_PATH.is_file():
        print(f"VERDICT: BLOCK\n- missing {EN_PATH}")
        return 1

    q408 = json.loads((DATA / "questions.json").read_text(encoding="utf-8"))["questions"]
    qzju = json.loads((DATA / "zju-exams.json").read_text(encoding="utf-8"))["questions"]
    en_doc = json.loads(EN_PATH.read_text(encoding="utf-8"))
    en_map = en_doc.get("byQuestion", {})

    orig_by_id = {q["id"]: q for q in q408 + qzju}
    unknown = sorted(set(en_map) - set(orig_by_id))
    if unknown:
        errors.append(f"unknown IDs in en-stems.json: {unknown[:10]} (total {len(unknown)})")

    for qid, orig in orig_by_id.items():
        ov = en_map.get(qid)
        stem_html = ov["stemHtml"] if ov else orig.get("stemHtml", "")
        stem_text = ov["stemText"] if ov else orig.get("stemText", "")
        options = ov.get("options", orig.get("options", [])) if ov else orig.get("options", [])
        option_blocks = ov.get("optionBlocks", orig.get("optionBlocks", [])) if ov else orig.get("optionBlocks", [])

        if not str(stem_html).strip() or not str(stem_text).strip():
            errors.append(f"{qid}: empty stem")
            continue

        combined = "\n".join(
            [stem_html, stem_text]
            + [f"{o.get('html', '')}\n{o.get('text', '')}" for o in options]
            + [b.get("rawHtml", "") for b in option_blocks]
        )
        if ZH_RE.search(combined):
            m = ZH_RE.findall(combined)
            errors.append(f"{qid}: residual Chinese characters ({''.join(m[:10])})")
        if FORBIDDEN_RE.search(combined):
            errors.append(f"{qid}: forbidden HTML/script/event/local-path token")

        orig_keys = [o["key"] for o in orig.get("options", [])]
        new_keys = [o.get("key") for o in options]
        if orig_keys != new_keys:
            errors.append(f"{qid}: option keys mismatch {new_keys} != {orig_keys}")
        for o in options:
            if not str(o.get("html", "")).strip() or not str(o.get("text", "")).strip():
                errors.append(f"{qid}: empty option {o.get('key')}")

        orig_blocks = orig.get("optionBlocks", [])
        if len(option_blocks) != len(orig_blocks):
            errors.append(f"{qid}: optionBlocks count mismatch {len(option_blocks)} != {len(orig_blocks)}")
        for ob, nb in zip(orig_blocks, option_blocks):
            if ob.get("keys") != nb.get("keys"):
                errors.append(f"{qid}: optionBlock keys mismatch {nb.get('keys')} != {ob.get('keys')}")

        orig_html = orig.get("stemHtml", "") + "".join(o.get("html", "") for o in orig.get("options", [])) + "".join(b.get("rawHtml", "") for b in orig_blocks)
        new_html = stem_html + "".join(o.get("html", "") for o in options) + "".join(b.get("rawHtml", "") for b in option_blocks)
        ot, op, oi = struct_of(orig_html)
        nt, np, ni = struct_of(new_html)
        if ot != nt:
            errors.append(f"{qid}: <table> count mismatch {nt} != {ot}")
        if op != np:
            errors.append(f"{qid}: <pre> count mismatch {np} != {op}")
        if oi != ni:
            errors.append(f"{qid}: <img> src mismatch {ni} != {oi}")

    # 若 dist/ 已构建，额外校验 dist/data/index.json 与 dist/data/questions/*.json 零中文题干/选项且原解析未改
    excluded_path = DATA / "overrides" / "excluded-questions.json"
    excluded_ids: set[str] = set()
    if excluded_path.is_file():
        excl_doc = json.loads(excluded_path.read_text(encoding="utf-8"))
        excluded_ids = {str(item["id"]) for item in excl_doc.get("excluded", []) if item.get("id")}
    expected_dist_ids = set(orig_by_id) - excluded_ids

    if (DIST / "data" / "index.json").is_file():
        dist_index = json.loads((DIST / "data" / "index.json").read_text(encoding="utf-8"))["questions"]
        dist_ids = {row["id"] for row in dist_index}
        if dist_ids != expected_dist_ids:
            errors.append(
                f"dist/data/index.json IDs mismatch: got {len(dist_ids)}, expected {len(expected_dist_ids)} "
                f"(extra={sorted(dist_ids - expected_dist_ids)[:5]}, missing={sorted(expected_dist_ids - dist_ids)[:5]})"
            )
        leaked = dist_ids & excluded_ids
        if leaked:
            errors.append(f"excluded IDs leaked into dist/data/index.json: {sorted(leaked)}")
        for row in dist_index:
            if ZH_RE.search(row.get("stem", "")):
                errors.append(f"dist index {row['id']}: stem still contains Chinese")
        for ch_file in sorted((DIST / "data" / "questions").glob("*.json")):
            ch_qs = json.loads(ch_file.read_text(encoding="utf-8"))["questions"]
            for q in ch_qs:
                qid = q["id"]
                blob = q.get("stemHtml", "") + q.get("stemText", "") + "".join(
                    o.get("html", "") + o.get("text", "") for o in q.get("options", [])
                ) + "".join(b.get("rawHtml", "") for b in q.get("optionBlocks", []))
                if ZH_RE.search(blob):
                    errors.append(f"dist {ch_file.name} {qid}: residual Chinese in stem/options")
                if qid in orig_by_id:
                    if q.get("originalAnswer") != orig_by_id[qid].get("originalAnswer"):
                        errors.append(f"dist {qid}: originalAnswer altered")
                    if q.get("originalExplanationHtml") != orig_by_id[qid].get("originalExplanationHtml"):
                        errors.append(f"dist {qid}: originalExplanationHtml altered")
        dist_zju_path = DIST / "data" / "zju-exams.json"
        if dist_zju_path.is_file():
            dist_zju_qs = json.loads(dist_zju_path.read_text(encoding="utf-8")).get("questions", [])
            for q in dist_zju_qs:
                qid = q["id"]
                blob = q.get("stemHtml", "") + q.get("stemText", "") + "".join(
                    o.get("html", "") + o.get("text", "") for o in q.get("options", [])
                ) + "".join(b.get("rawHtml", "") for b in q.get("optionBlocks", []))
                if ZH_RE.search(blob):
                    errors.append(f"dist zju-exams.json {qid}: residual Chinese in stem/options")
                if qid in orig_by_id:
                    if q.get("originalAnswer") != orig_by_id[qid].get("originalAnswer"):
                        errors.append(f"dist zju-exams.json {qid}: originalAnswer altered")
                    if q.get("originalExplanationHtml") != orig_by_id[qid].get("originalExplanationHtml"):
                        errors.append(f"dist zju-exams.json {qid}: originalExplanationHtml altered")

    if errors:
        print(f"VERDICT: BLOCK ({len(errors)} errors)")
        for e in errors[:40]:
            print(f"- {e}")
        if len(errors) > 40:
            print(f"... and {len(errors) - 40} more")
        return 1

    print("VERDICT: PASS")
    print(f"total_questions={len(orig_by_id)} overrides={len(en_map)} chinese_chars_in_stems_and_options=0")
    return 0


if __name__ == "__main__":
    sys.exit(main())
