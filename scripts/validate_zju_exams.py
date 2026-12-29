from __future__ import annotations

import html
import json
import re
import sys
from collections import Counter, defaultdict
from html.parser import HTMLParser
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DATA_PATH = ROOT / "data" / "zju-exams.json"
CHAPTERS_PATH = ROOT / "data" / "chapters.json"
TOPICS_PATH = ROOT / "data" / "topics.json"
EXCLUDED_PATH = ROOT / "data" / "overrides" / "excluded-questions.json"
ASSET_ROOT = ROOT / "data"
EXPECTED_SET_COUNTS = {
    "zju-2024-final": 38,
    "zju-2024-ws-hw": 43,
    "zju-2025-sld-quiz": 103,
    "zju-2021-jjm-quiz": 57,
    "zju-past-constructed": 19,
    "zju-2026-focus-drill": 23,
}

MIN_EXPLANATION_CHARS = 36
FAKE_EXPLANATION_PATTERNS = (
    ("generic_def_rule", re.compile(r"依据题干中的操作系统定义和状态转换规则判断")),
    ("generic_basic_principle", re.compile(r"该选项符合题干对应的操作系统基本原理")),
    ("generic_match_cond", re.compile(r"与题干给出的进程、同步、内存或文件系统条件相符")),
    ("generic_textbook_rule", re.compile(r"符合操作系统教材中的定义或计算规则")),
    ("generic_tf_rule", re.compile(r"答案由题干陈述是否符合操作系统定义决定")),
    ("generic_calc_placeholder", re.compile(r"这是计算或程序执行题。答案按进程创建、调度、同步或地址转换的逐步规则计算")),
    ("generic_disk_placeholder", re.compile(r"磁盘调度按各算法的访问顺序累加磁头移动距离。RAID 容量和小写入吞吐")),
    ("generic_keep_raw_data", re.compile(r"保留原题中的代码和数据供自答核对")),
    ("generic_concept_ownership", re.compile(r"已复核各选项的概念归属")),
    ("generic_stub_only", re.compile(r"^(?:解析[：:]\s*)?(?:正确(?:答案|选项)是\s*[A-F][。.]?\s*)?(?:符合题意|按原题|由定义可知|根据定义可知|参见教材|详见原题|略|暂无解析)[。.]?$")),
)
BROKEN_LATEX_RE = re.compile(r"(?<!\$)\^\{\d+\}\$")
TRUNCATED_STEM_RE = re.compile(r"(?:\bat\s+Line\s*$|shown\s+in\s+following\s*$)", re.I)
REF_REQUIRES_BLOCK_RE = re.compile(
    r"\b(?:shown\s+in\s+following|program\s+shown\s+below|code\s+fragment\b|precedence\s+graph\s+below|"
    r"segment\s+table\s+below|page\s+table\s+is\s+as\s+follows)\b",
    re.I,
)
RAW_MD_TABLE_RE = re.compile(r"\|\s*-{3,}\s*\|")
LETTER_ONLY_ANS_RE = re.compile(r"^[A-F](?:[,，\s]+[A-F])*$")
EXPLICIT_VERDICT_RE = re.compile(
    r"(?:"
    r"(?:故|因此|所以|综上[，,]?\s*)?(?:应)?(?<!不)(?<!错)(?<!误)选\s*(?:\*\*)?([A-F])(?:\*\*)?(?![、,/，与和及]\s*[A-F])"
    r"|(?:正确)?(?:答案|选项)\s*(?:为|是|应为|应是)\s*[:：]?\s*(?:\*\*)?([A-F])(?:\*\*)?(?![、,/，与和及]\s*[A-F])"
    r"|选项\s*(?:\*\*)?([A-F])(?:\*\*)?\s*(?:才是正确答案|为正确答案|是正确答案)"
    r")"
)


def strip_html_text(raw_html: str) -> str:
    text = re.sub(r"<[^>]+>", " ", str(raw_html or ""))
    text = html.unescape(text)
    return re.sub(r"\s+", " ", text).strip()


def extract_explicit_verdicts(plain: str) -> list[str]:
    found: list[str] = []
    for match in EXPLICIT_VERDICT_RE.finditer(plain):
        letter = next((g for g in match.groups() if g), "")
        if letter:
            found.append(letter)
    return found


def validate_explanation_quality(questions: list[dict], excluded_ids: set[str] | None = None) -> list[str]:
    """反假解析静态门禁：拦截套话模板、过短占位解析、重复复读解析、残缺公式标记与自相矛盾结论。"""
    errors: list[str] = []
    excluded = excluded_ids or set()
    seen_explanations: dict[str, str] = {}
    for index, q in enumerate(questions, start=1):
        if not isinstance(q, dict):
            continue
        qid = str(q.get("id") or f"question[{index}]")
        plain = strip_html_text(q.get("originalExplanationHtml", ""))
        body = re.sub(r"^解析(?:（[^）]*）|\([^)]*\))?[：:]\s*", "", plain).strip()
        for rule_name, pattern in FAKE_EXPLANATION_PATTERNS:
            if pattern.search(plain):
                errors.append(f"{qid} hit banned fake-explanation template ({rule_name})")
        if BROKEN_LATEX_RE.search(plain):
            errors.append(f"{qid} contains broken LaTeX markup in explanation")
        if len(body) < MIN_EXPLANATION_CHARS:
            errors.append(
                f"{qid} explanation too short ({len(body)} < {MIN_EXPLANATION_CHARS} chars)"
            )
        if qid not in excluded and q.get("type") == "single_choice":
            ans = str(q.get("originalAnswer", "")).strip()
            verdicts = extract_explicit_verdicts(plain)
            if verdicts and ans not in verdicts:
                errors.append(
                    f"{qid} explanation concludes {verdicts} which conflicts with originalAnswer {ans}"
                )
        norm = normalized(body)
        if norm:
            if norm in seen_explanations:
                errors.append(
                    f"{qid} shares duplicate explanation with {seen_explanations[norm]}"
                )
            else:
                seen_explanations[norm] = qid
    return errors


def validate_stem_completeness(questions: list[dict], excluded_ids: set[str] | None = None) -> list[str]:
    """残缺题干与缺失代码/表格/配图门禁：拦截半句截断、引而不现、裸 Markdown 表格及缺选项字母题。"""
    errors: list[str] = []
    excluded = excluded_ids or set()
    for index, q in enumerate(questions, start=1):
        if not isinstance(q, dict):
            continue
        qid = str(q.get("id") or f"question[{index}]")
        if qid in excluded:
            continue
        stem_html = str(q.get("stemHtml", ""))
        stem_text = strip_html_text(stem_html)
        has_zh = bool(re.search(r"[\u4e00-\u9fff]", stem_text))
        min_len = 10 if has_zh else 18
        if len(stem_text) < min_len:
            errors.append(f"{qid} stem too short ({len(stem_text)} < {min_len} chars): {stem_text!r}")
        if TRUNCATED_STEM_RE.search(stem_text):
            errors.append(f"{qid} stem appears truncated mid-sentence: {stem_text[-48:]!r}")
        if RAW_MD_TABLE_RE.search(stem_html):
            errors.append(f"{qid} stemHtml contains raw Markdown pipe table instead of HTML <table>")
        if r"\-" in stem_html:
            errors.append(f"{qid} stemHtml contains raw Markdown escaped hyphen (\\-)")
        has_block = bool(re.search(r"<(?:pre|table|img)\b", stem_html, re.I))
        if REF_REQUIRES_BLOCK_RE.search(stem_text) and not has_block:
            errors.append(f"{qid} stem references code/table/graph but lacks <pre>/<table>/<img>")
        if q.get("type") == "constructed_response":
            ans = str(q.get("originalAnswer", "")).strip()
            if LETTER_ONLY_ANS_RE.fullmatch(ans):
                has_inline_opts = bool(re.search(r"\bA\.", stem_text) and re.search(r"\bB\.", stem_text))
                if not has_inline_opts:
                    errors.append(
                        f"{qid} constructed_response has letter answer {ans!r} without visible A./B. options"
                    )
    return errors

class HTMLReferenceParser(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.images = []
        self.errors = []

    def handle_starttag(self, tag, attrs):
        attrs_dict = {key.lower(): value or "" for key, value in attrs}
        if tag.lower() == "img":
            self.images.append(attrs_dict.get("src", ""))
        for key in attrs_dict:
            if key.lower().startswith("on"):
                self.errors.append(f"event attribute {key}")
        if tag.lower() in {"script", "details"}:
            self.errors.append(f"forbidden tag <{tag}>")


def normalized(value: str) -> str:
    return re.sub(r"\s+", "", value or "")


def fail(errors: list[str], message: str):
    errors.append(message)


def main() -> int:
    errors: list[str] = []
    if not DATA_PATH.is_file():
        print(f"BLOCK: missing {DATA_PATH}")
        return 1
    try:
        data = json.loads(DATA_PATH.read_text(encoding="utf-8"))
        chapters_data = json.loads(CHAPTERS_PATH.read_text(encoding="utf-8"))
        topics_data = json.loads(TOPICS_PATH.read_text(encoding="utf-8"))
    except Exception as exc:
        print(f"BLOCK: JSON load failed: {exc}")
        return 1

    if data.get("schemaVersion") != 1:
        fail(errors, "schemaVersion must be 1")
    if not re.fullmatch(r"zju-os-\d{4}-\d{2}-\d{2}", str(data.get("datasetVersion", ""))):
        fail(errors, "datasetVersion format is invalid")

    sets = data.get("sets")
    questions = data.get("questions")
    if not isinstance(sets, list) or not isinstance(questions, list):
        fail(errors, "sets and questions must be arrays")
        sets = sets if isinstance(sets, list) else []
        questions = questions if isinstance(questions, list) else []

    set_ids = [item.get("id") for item in sets if isinstance(item, dict)]
    set_id_set = set(set_ids)
    if len(set_ids) != len(set_id_set):
        fail(errors, "set IDs are not unique")
    for set_id, expected in EXPECTED_SET_COUNTS.items():
        if set_id not in set_id_set:
            fail(errors, f"missing expected set {set_id}")
    actual_counts = Counter(q.get("setId") for q in questions if isinstance(q, dict))
    for set_id, expected in EXPECTED_SET_COUNTS.items():
        if actual_counts.get(set_id, 0) != expected:
            fail(errors, f"{set_id} count {actual_counts.get(set_id, 0)} != {expected}")

    chapter_ids = {str(x.get("id")) for x in chapters_data.get("chapters", [])}
    topic_ids = {str(x.get("id")) for x in topics_data.get("topics", [])}
    question_ids = set()
    duplicate_stems = defaultdict(list)
    allowed_types = {"single_choice", "constructed_response"}
    allowed_tiers = {"core", "stretch", "challenge"}

    for index, q in enumerate(questions, start=1):
        prefix = f"question[{index}]"
        if not isinstance(q, dict):
            fail(errors, f"{prefix} is not an object")
            continue
        qid = q.get("id")
        if not isinstance(qid, str) or not re.fullmatch(r"zju-[a-z0-9-]+", qid):
            fail(errors, f"{prefix} id must match ^zju-[a-z0-9-]+$")
        if qid in question_ids:
            fail(errors, f"duplicate question id {qid}")
        question_ids.add(qid)
        if q.get("setId") not in set_id_set:
            fail(errors, f"{prefix} unknown setId {q.get('setId')}")
        chapter = str(q.get("primaryChapterId"))
        if chapter not in chapter_ids:
            fail(errors, f"{prefix} unknown primaryChapterId {chapter}")
        topic_list = q.get("topicIds")
        if not isinstance(topic_list, list) or not topic_list:
            fail(errors, f"{prefix} topicIds must contain at least one topic")
        else:
            for topic in topic_list:
                if topic not in topic_ids:
                    fail(errors, f"{prefix} unknown topicId {topic}")
        if q.get("readinessTier") not in allowed_tiers:
            fail(errors, f"{prefix} invalid readinessTier")
        qtype = q.get("type")
        if qtype not in allowed_types:
            fail(errors, f"{prefix} invalid type {qtype}")
        if not str(q.get("stemHtml", "")).strip() or not str(q.get("stemText", "")).strip():
            fail(errors, f"{prefix} stem is empty")
        if not str(q.get("originalAnswer", "")).strip():
            fail(errors, f"{prefix} originalAnswer is empty")
        if not str(q.get("originalExplanationHtml", "")).strip():
            fail(errors, f"{prefix} originalExplanationHtml is empty")

        errata_list = q.get("errata", [])
        if not isinstance(errata_list, list):
            fail(errors, f"{prefix} errata must be a list")
        else:
            for e_item in errata_list:
                if not isinstance(e_item, dict) or not str(e_item.get("issue", "")).strip():
                    fail(errors, f"{prefix} errata item must be an object with non-empty issue")

        if any("\u2e80" <= ch <= "\u2eff" or "\u2f00" <= ch <= "\u2fdf" for ch in str(q.get("stemText", ""))):
            fail(errors, f"{prefix} stemText contains Kangxi radical characters")
        if re.search(r"[\ufb00-\ufb06]", str(q.get("stemText", "")) + " ".join(str(o.get("text", "")) for o in q.get("options", []))):
            fail(errors, f"{prefix} contains PDF ligature characters")
        if re.search(r"(?:单选题|多选题|判断题)\s*\(\d+\s*分\)|回答(?:错误|正确)", str(q.get("stemText", ""))):
            fail(errors, f"{prefix} stemText contains PDF score-tag or answer-status noise")

        all_html = "\n".join(str(q.get(key, "")) for key in ("stemHtml", "originalAnswerHtml", "originalExplanationHtml"))
        if re.search(r"<script\b|<details\b|javascript:", all_html, flags=re.I):
            fail(errors, f"{prefix} contains forbidden HTML or javascript URL")
        if re.search(r"\bon\w+\s*=", all_html, flags=re.I):
            fail(errors, f"{prefix} contains an event attribute")
        if re.search(
            r"https?://|(?:[A-Z]:[\\/]|\\\\|/(?:Users|home)/[^\\/\s]+)",
            all_html,
            flags=re.I,
        ):
            fail(errors, f"{prefix} contains external URL or local absolute path")

        parser = HTMLReferenceParser()
        try:
            parser.feed(all_html)
        except Exception as exc:
            fail(errors, f"{prefix} HTML parse failed: {exc}")
        for parser_error in parser.errors:
            fail(errors, f"{prefix} {parser_error}")
        for src in parser.images:
            if not src.startswith("assets/zju/"):
                fail(errors, f"{prefix} image source must use assets/zju/: {src}")
            else:
                asset_path = ASSET_ROOT / "zju-assets" / Path(src).name
                if not asset_path.is_file() or asset_path.stat().st_size == 0:
                    fail(errors, f"{prefix} missing or empty image asset {src}")

        options = q.get("options")
        if not isinstance(options, list):
            fail(errors, f"{prefix} options must be an array")
            options = []
        if qtype == "single_choice":
            if q.get("scoring") != "auto":
                fail(errors, f"{prefix} single_choice scoring must be auto")
            keys = [item.get("key") for item in options if isinstance(item, dict)]
            expected_keys = [chr(ord("A") + i) for i in range(len(keys))]
            if len(keys) < 2 or keys != expected_keys:
                fail(errors, f"{prefix} option keys must be continuous A.. and have at least two options")
            if q.get("originalAnswer") not in keys:
                fail(errors, f"{prefix} originalAnswer must match an option key")
            for option in options:
                if not isinstance(option, dict) or not str(option.get("text", "")).strip() or not str(option.get("html", "")).strip():
                    fail(errors, f"{prefix} has an empty option")
        else:
            if q.get("scoring") != "self_assess":
                fail(errors, f"{prefix} constructed_response scoring must be self_assess")
            if options:
                fail(errors, f"{prefix} constructed_response options must be empty")

        duplicate_stems[str(q.get("setId"))].append((normalized(str(q.get("stemText", ""))), qid))

    for set_id, entries in duplicate_stems.items():
        seen = {}
        for stem, qid in entries:
            if not stem:
                continue
            if stem in seen:
                fail(errors, f"duplicate stem in {set_id}: {seen[stem]} and {qid}")
            seen[stem] = qid

    excluded_ids: set[str] = set()
    if EXCLUDED_PATH.is_file():
        excl_doc = json.loads(EXCLUDED_PATH.read_text(encoding="utf-8"))
        excluded_ids = {str(item["id"]) for item in excl_doc.get("excluded", []) if item.get("id")}

    errors.extend(validate_explanation_quality(questions, excluded_ids=excluded_ids))
    errors.extend(validate_stem_completeness(questions, excluded_ids=excluded_ids))

    if errors:
        print("VERDICT: BLOCK")
        for error in errors:
            print(f"- {error}")
        return 1

    type_counts = Counter(q.get("type") for q in questions)
    print("VERDICT: PASS")
    print(f"sets={len(sets)} questions={len(questions)}")
    print(f"by_set={dict(actual_counts)}")
    print(f"by_type={dict(type_counts)}")
    print(f"assets={sorted({src for q in questions for src in HTMLReferenceParserImages(q)})}")
    return 0


def HTMLReferenceParserImages(question):
    parser = HTMLReferenceParser()
    parser.feed("\n".join(str(question.get(key, "")) for key in ("stemHtml", "originalAnswerHtml", "originalExplanationHtml")))
    return parser.images


if __name__ == "__main__":
    sys.exit(main())
