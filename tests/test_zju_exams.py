import json
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import validate_zju_exams


class ZjuExamsDatasetTest(unittest.TestCase):
    def test_validate_zju_exams_passes(self):
        self.assertEqual(validate_zju_exams.main(), 0)

    def test_built_dist_includes_zju_exams_without_altering_408_baseline(self):
        dist = ROOT / "dist"
        meta_path = dist / "data" / "meta.json"
        index_path = dist / "data" / "index.json"
        zju_path = dist / "data" / "zju-exams.json"
        if not meta_path.is_file():
            self.skipTest("dist/ not built yet")
        meta = json.loads(meta_path.read_text(encoding="utf-8"))
        index = json.loads(index_path.read_text(encoding="utf-8"))
        zju = json.loads(zju_path.read_text(encoding="utf-8"))

        # 408 基准契约保持 760 题、16 章不变
        self.assertEqual(meta["counts"]["total"], 760)
        self.assertEqual(len(meta["chapters"]), 16)
        self.assertEqual(len(index["questions"]), 760)

        # 浙大题库独立元数据与资源完整构建
        self.assertIn("zjuExams", meta)
        self.assertEqual(meta["zjuExams"]["total"], len(zju["questions"]))
        self.assertEqual(len(meta["zjuExams"]["sets"]), 5)
        self.assertTrue((dist / "assets" / "zju" / "sv39-2024.webp").is_file())
        self.assertTrue((dist / "assets" / "zju" / "ws-hw-fig1.png").is_file())


if __name__ == "__main__":
    unittest.main()
