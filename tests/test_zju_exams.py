import json
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import validate_zju_exams
import validate_en_stems


class ZjuExamsDatasetTest(unittest.TestCase):
    def test_validate_zju_exams_passes(self):
        self.assertEqual(validate_zju_exams.main(), 0)

    def test_validate_en_stems_passes(self):
        self.assertEqual(validate_en_stems.main(), 0)

    def test_built_dist_merges_zju_exams_into_chapters_preserving_408_baseline(self):
        dist = ROOT / "dist"
        meta_path = dist / "data" / "meta.json"
        index_path = dist / "data" / "index.json"
        zju_path = dist / "data" / "zju-exams.json"
        if not meta_path.is_file():
            self.skipTest("dist/ not built yet")
        meta = json.loads(meta_path.read_text(encoding="utf-8"))
        index = json.loads(index_path.read_text(encoding="utf-8"))
        zju = json.loads(zju_path.read_text(encoding="utf-8"))

        # 408 基准 760 题与 251 道浙大题合并入 16 章（共 1011 题）
        self.assertEqual(meta["counts"]["baseTotal"], 760)
        self.assertEqual(meta["counts"]["zjuTotal"], len(zju["questions"]))
        self.assertEqual(meta["counts"]["total"], 760 + len(zju["questions"]))
        self.assertEqual(len(meta["chapters"]), 16)
        self.assertEqual(len(index["questions"]), 760 + len(zju["questions"]))
        self.assertEqual(sum(1 for q in index["questions"] if q.get("bank") == "408"), 760)
        self.assertEqual(sum(1 for q in index["questions"] if q.get("bank") == "zju"), len(zju["questions"]))

        # 每章 questions/<ch>.json 均真实包含归属该章的浙大题
        for ch in meta["chapters"]:
            cid = str(ch["id"])
            ch_file = dist / "data" / "questions" / f"{cid}.json"
            self.assertTrue(ch_file.is_file(), f"missing chapter file {ch_file}")
            ch_doc = json.loads(ch_file.read_text(encoding="utf-8"))
            self.assertEqual(len(ch_doc["questions"]), ch["counts"]["total"])
            zju_in_file = sum(1 for q in ch_doc["questions"] if (q.get("source") or {}).get("bank") == "zju")
            self.assertEqual(zju_in_file, ch["counts"]["zjuTotal"])

        # 浙大题库独立套卷元数据与配图完整构建
        self.assertIn("zjuExams", meta)
        self.assertEqual(meta["zjuExams"]["total"], len(zju["questions"]))
        self.assertEqual(len(meta["zjuExams"]["sets"]), 5)
        self.assertTrue((dist / "assets" / "zju" / "sv39-2024.webp").is_file())
        self.assertTrue((dist / "assets" / "zju" / "ws-hw-fig1.png").is_file())


if __name__ == "__main__":
    unittest.main()
