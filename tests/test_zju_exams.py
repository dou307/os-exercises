import json
import os
import re
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import validate_zju_exams
import validate_en_stems


class ZjuExamsDatasetTest(unittest.TestCase):
    def test_repository_text_has_no_private_absolute_paths(self):
        """源码、测试、数据和构建产物不得携带本机绝对路径或当前用户目录名。"""
        roots = (
            ROOT / "app",
            ROOT / "tests",
            ROOT / "scripts",
            ROOT / "data",
            ROOT / "archive",
            ROOT / "dist",
        )
        absolute_path = re.compile(
            r"(?i)(?:(?<![a-z0-9+.-])[a-z]:(?:\\\\|/(?!/)|\\(?![rnftb\"'\\]))[^ \t\r\n\"']+|"
            r"/(?:Users|home)/[^ \t\r\n\"']+)"
        )
        # 动态拼接合成样本，验证单/双反斜杠、正斜杠与 Unix 家目录均能命中，且不误报转义换行或 URL
        bs = chr(92)
        samples = (
            "X" + ":" + bs + bs + "dir" + bs + bs + "file.txt",
            "X" + ":" + bs + "dir" + bs + "file.txt",
            "X" + ":" + "/dir/file.txt",
            "/" + "Users/sample/file.txt",
            "/" + "home/sample/file.txt",
        )
        for sample in samples:
            self.assertIsNotNone(absolute_path.search(sample), f"隐私正则漏检样本：{sample}")
        for benign in ("A:" + bs + "n", "https://example.com/a/b", "C:" + bs + "r" + bs + "n"):
            self.assertIsNone(absolute_path.search(benign), f"隐私正则误报样本：{benign}")
        current_user = Path.home().name.strip()
        generic_ci_users = {
            "runner", "root", "user", "admin", "ubuntu", "github",
            "vscode", "codespace", "actions", "build", "ci", "default",
        }
        personal_name = (
            re.compile(rf"(?<![\w-]){re.escape(current_user)}(?![\w-])", re.I)
            if current_user and not os.environ.get("CI") and current_user.lower() not in generic_ci_users
            else None
        )
        ignored_parts = {"vendor", "__pycache__", ".git"}
        scanned = 0
        for root in roots:
            if not root.is_dir():
                continue
            for path in root.rglob("*"):
                if not path.is_file() or ignored_parts.intersection(path.parts):
                    continue
                raw = path.read_bytes()
                if b"\x00" in raw:
                    continue
                text = raw.decode("utf-8", errors="replace")
                scanned += 1
                relative = path.relative_to(ROOT)
                self.assertIsNone(
                    absolute_path.search(text),
                    f"发现本机绝对路径：{relative}",
                )
                if personal_name:
                    self.assertIsNone(
                        personal_name.search(text),
                        f"发现当前用户目录名：{relative}",
                    )
        self.assertGreater(scanned, 0)

    def test_validate_zju_exams_passes(self):
        self.assertEqual(validate_zju_exams.main(), 0)

    def test_explanation_quality_gate_rejects_fake_templates_stubs_and_duplicates(self):
        bad_samples = [
            {
                "id": "zju-test-1",
                "originalExplanationHtml": "<p>解析：依据题干中的操作系统定义和状态转换规则判断。</p>",
            },
            {
                "id": "zju-test-2",
                "originalExplanationHtml": "<p>解析：正确答案是 C。该选项符合题干对应的操作系统基本原理。</p>",
            },
            {
                "id": "zju-test-3",
                "originalExplanationHtml": "<p>解析：正确选项是 A。0与题干给出的进程、同步、内存或文件系统条件相符。</p>",
            },
            {
                "id": "zju-test-4",
                "originalExplanationHtml": "<p>解析：正确选项是 B。Isolation符合操作系统教材中的定义或计算规则。</p>",
            },
            {
                "id": "zju-test-5",
                "originalExplanationHtml": "<p>解析：True/False 判断题已统一为 A=对、B=错，答案由题干陈述是否符合操作系统定义决定。</p>",
            },
            {
                "id": "zju-test-6",
                "originalExplanationHtml": "<p>解析：进程是资源分配单位。</p>",
            },
            {
                "id": "zju-test-7",
                "originalExplanationHtml": "<p>解析：目录项中索引节点号占 4 字节共 32 位，因此最多支持 ^{32}$ 个唯一文件标识，文件名长度并非系统瓶颈。</p>",
            },
            {
                "id": "zju-test-8",
                "originalExplanationHtml": "<p>解析：在分页存储管理中，逻辑地址由页号和页内偏移两部分构成，页表负责把页号映射到物理页框号并完成地址拼接。</p>",
            },
            {
                "id": "zju-test-9",
                "originalExplanationHtml": "<p>解析：在分页存储管理中，逻辑地址由页号和页内偏移两部分构成，页表负责把页号映射到物理页框号并完成地址拼接。</p>",
            },
        ]
        errs = validate_zju_exams.validate_explanation_quality(bad_samples)
        joined = "\n".join(errs)
        self.assertIn("zju-test-1", joined)
        self.assertIn("zju-test-2", joined)
        self.assertIn("zju-test-3", joined)
        self.assertIn("zju-test-4", joined)
        self.assertIn("zju-test-5", joined)
        self.assertIn("zju-test-6", joined)
        self.assertIn("zju-test-7", joined)
        self.assertIn("zju-test-9", joined)
        good_sample = [
            {
                "id": "zju-test-good",
                "type": "single_choice",
                "originalAnswer": "B",
                "originalExplanationHtml": "<p>解析：TLB 命中耗时 20 + 100 = 120 ns，未命中需查页表与数据共 20 + 100 + 100 = 220 ns；80% 命中率下有效访存时间 EAT = 0.8 × 120 + 0.2 × 220 = 140 ns，故选 B。</p>",
            }
        ]
        self.assertEqual(validate_zju_exams.validate_explanation_quality(good_sample), [])

        conflict_samples = [
            {
                "id": "zju-test-conflict-1",
                "type": "single_choice",
                "originalAnswer": "A",
                "originalExplanationHtml": "<p>解析：按分页地址换算 0x11123456 右移 12 位得虚页号 0x11123，故排除 A/B/C，故选 D。</p>",
            },
            {
                "id": "zju-test-conflict-2",
                "type": "single_choice",
                "originalAnswer": "A",
                "originalExplanationHtml": "<p>解析：按 TLB 有效访存时间公式计算得 140 ns，对应 B 项数值，因此正确答案是 B。</p>",
            },
            {
                "id": "zju-test-conflict-3",
                "type": "single_choice",
                "originalAnswer": "A",
                "originalExplanationHtml": "<p>解析：分段管理按逻辑段划分且无页内零头，因此选项 B 才是正确答案，其余三项均存在内部碎片。</p>",
            },
            {
                "id": "zju-test-conflict-4",
                "type": "single_choice",
                "originalAnswer": "A",
                "originalExplanationHtml": "<p>解析：进程调度在单核上依据就绪队列优先级分派 CPU，结合题意分析故应选 C。</p>",
            },
        ]
        conflict_errs = "\n".join(validate_zju_exams.validate_explanation_quality(conflict_samples))
        for qid in ("zju-test-conflict-1", "zju-test-conflict-2", "zju-test-conflict-3", "zju-test-conflict-4"):
            self.assertIn(qid, conflict_errs)

    def test_stem_completeness_gate_rejects_truncated_missing_blocks_and_raw_tables(self):
        bad_stems = [
            {
                "id": "zju-stem-1",
                "type": "constructed_response",
                "stemHtml": "<p>Using the program shown in following, explain what will be the output at Line</p>",
                "originalAnswer": "8",
            },
            {
                "id": "zju-stem-2",
                "type": "single_choice",
                "stemHtml": "<p>Spinlocks true</p>",
                "originalAnswer": "B",
            },
            {
                "id": "zju-stem-3",
                "type": "constructed_response",
                "stemHtml": "<p>Consider: | P | AT | | --- | --- | | P1 | 0 |</p>",
                "originalAnswer": "2.5",
            },
            {
                "id": "zju-stem-4",
                "type": "constructed_response",
                "stemHtml": "<p>Pick as many correct answers as you can for OS requirements.</p>",
                "originalAnswer": "A,B,D",
            },
            {
                "id": "zju-stem-5",
                "type": "single_choice",
                "stemHtml": "<p>The following code fragment is from the textbook. What is it assuming?</p>",
                "originalAnswer": "B",
            },
        ]
        errs = validate_zju_exams.validate_stem_completeness(bad_stems)
        joined = "\n".join(errs)
        for qid in ("zju-stem-1", "zju-stem-2", "zju-stem-3", "zju-stem-4", "zju-stem-5"):
            self.assertIn(qid, joined)
        good_stem = [
            {
                "id": "zju-stem-good",
                "type": "constructed_response",
                "stemHtml": "<p>Using the program shown below, what is the output at LINE A?</p><pre><code>int x = 8;</code></pre>",
                "originalAnswer": "8",
            }
        ]
        self.assertEqual(validate_zju_exams.validate_stem_completeness(good_stem), [])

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

        # 408 基准 755 题（已归档移出 5 道明确不考 Monitor/CV 题）与 285 道活跃浙大题（归档移出 3 道异常/缺表/错选项题）合并入 16 章（共 1040 题）
        self.assertEqual(meta["counts"]["baseTotal"], 755)
        self.assertEqual(meta["counts"]["zjuTotal"], len(zju["questions"]))
        self.assertEqual(meta["counts"]["zjuTotal"], 285)
        self.assertEqual(meta["counts"]["total"], 755 + len(zju["questions"]))
        self.assertEqual(len(meta["chapters"]), 16)
        self.assertEqual(len(index["questions"]), 755 + len(zju["questions"]))
        self.assertEqual(sum(1 for q in index["questions"] if q.get("bank") == "408"), 755)
        self.assertEqual(sum(1 for q in index["questions"] if q.get("bank") == "zju"), len(zju["questions"]))

        # 已移出归档的 8 道题不得出现在 dist/data/ 任何构建产物中，且 archive/ 不进入 dist/
        excluded_ids = {
            "c2-s3-0-q015", "c2-s3-0-q028", "c2-s3-0-q029", "c2-s3-0-q052", "c2-s3-0-q054",
            "zju-24f-q026", "zju-25-sld-q094", "zju-2021-jjm-quiz-t5-q005",
        }
        index_ids = {q["id"] for q in index["questions"]}
        self.assertTrue(index_ids.isdisjoint(excluded_ids))
        self.assertFalse((dist / "archive").exists())
        for dist_json in (dist / "data").rglob("*.json"):
            raw_text = dist_json.read_text(encoding="utf-8")
            for eid in excluded_ids:
                self.assertNotIn(eid, raw_text, f"excluded ID {eid} leaked into {dist_json.relative_to(dist)}")

        # 每章 questions/<ch>.json 均真实包含归属该章的浙大题
        for ch in meta["chapters"]:
            cid = str(ch["id"])
            ch_file = dist / "data" / "questions" / f"{cid}.json"
            self.assertTrue(ch_file.is_file(), f"missing chapter file {ch_file}")
            ch_doc = json.loads(ch_file.read_text(encoding="utf-8"))
            self.assertEqual(len(ch_doc["questions"]), ch["counts"]["total"])
            self.assertTrue({q["id"] for q in ch_doc["questions"]}.isdisjoint(excluded_ids))
            zju_in_file = sum(1 for q in ch_doc["questions"] if (q.get("source") or {}).get("bank") == "zju")
            self.assertEqual(zju_in_file, ch["counts"]["zjuTotal"])

        # 浙大题库独立套卷元数据与配图完整构建
        self.assertIn("zjuExams", meta)
        self.assertEqual(meta["zjuExams"]["total"], len(zju["questions"]))
        self.assertEqual(len(meta["zjuExams"]["sets"]), 6)
        self.assertTrue((dist / "assets" / "zju" / "sv39-2024.webp").is_file())
        self.assertTrue((dist / "assets" / "zju" / "ws-hw-fig1.png").is_file())
        self.assertTrue((dist / "assets" / "zju" / "jjm-t3-q008-clock.jpeg").is_file())
        self.assertTrue((dist / "assets" / "zju" / "ch11-tree-dir-io.png").is_file())

    def test_topic_mappings_match_chapter_and_are_granular(self):
        topics = {
            t["id"]: str(t["chapterId"])
            for t in json.loads((ROOT / "data" / "topics.json").read_text(encoding="utf-8"))["topics"]
        }
        mappings = json.loads((ROOT / "data" / "mappings.json").read_text(encoding="utf-8"))["byQuestion"]
        zju = json.loads((ROOT / "data" / "zju-exams.json").read_text(encoding="utf-8"))["questions"]

        for qid, m in mappings.items():
            tids = m.get("topicIds") or []
            self.assertTrue(tids, f"408 {qid} missing topicIds")
            for tid in tids:
                self.assertIn(tid, topics, f"408 {qid} unknown topic {tid}")
            self.assertEqual(topics[tids[0]], str(m["primaryChapterId"]), f"408 {qid} topic[0] chapter mismatch")

        zju_by_id = {}
        ch4_t0 = []
        for q in zju:
            qid = q["id"]
            zju_by_id[qid] = q
            tids = q.get("topicIds") or []
            self.assertTrue(tids, f"zju {qid} missing topicIds")
            for tid in tids:
                self.assertIn(tid, topics, f"zju {qid} unknown topic {tid}")
            self.assertEqual(topics[tids[0]], str(q["primaryChapterId"]), f"zju {qid} topic[0] chapter mismatch")
            if str(q["primaryChapterId"]) == "4":
                ch4_t0.append(tids[0])

        # 防回退：第 4 章浙大题不再全部堆积在 t4-1 Overview
        self.assertGreaterEqual(len(set(ch4_t0)), 6)
        self.assertLessEqual(ch4_t0.count("t4-1"), 3)
        self.assertEqual(zju_by_id["zju-25-sld-q030"]["topicIds"][0], "t4-3-1")
        self.assertEqual(zju_by_id["zju-25-sld-q037"]["topicIds"][0], "t4-6-3")
        self.assertEqual(zju_by_id["zju-25-sld-q038"]["topicIds"][0], "t4-6-1")
        self.assertEqual(zju_by_id["zju-24-ws-q008"]["topicIds"][0], "t4-6-1")
        self.assertEqual(zju_by_id["zju-25-sld-q073"]["primaryChapterId"], "10")
        self.assertEqual(zju_by_id["zju-25-sld-q073"]["topicIds"][0], "t10-8-1")


if __name__ == "__main__":
    unittest.main()
