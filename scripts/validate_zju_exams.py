from __future__ import annotations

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
ASSET_ROOT = ROOT / "data"
EXPECTED_SET_COUNTS = {
    "zju-2024-final": 38,
    "zju-2024-ws-hw": 43,
    "zju-2025-sld-quiz": 103,
    "zju-2021-jjm-quiz": 57,
    "zju-past-constructed": 19,
    "zju-2026-focus-drill": 23,
}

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
