from functools import partial
import http.client
from http.server import ThreadingHTTPServer
import json
from pathlib import Path
import shutil
import sys
import tempfile
import threading
import unittest
import urllib.parse

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
import serve  # noqa: E402


class ServeHandlerTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls._tmpdir = tempfile.TemporaryDirectory()
        cls._notes_tmp = tempfile.TemporaryDirectory()
        notes_root = Path(cls._notes_tmp.name)
        (notes_root / "images" / "C1").mkdir(parents=True)
        (notes_root / "images" / "C1" / "1.png").write_bytes(b"\x89PNG\r\n\x1a\nFAKEPNG")
        (notes_root / "1-Introduction.md").write_text(
            "# Introduction\n\n"
            "## What Operating System Do\n\n"
            "操作系统控制硬件并管理资源。\n\n"
            "### Interrupts\n\n"
            "硬件通过中断向量跳转到 ISR。\n"
            "```c\n# not a heading\n```\n\n"
            "### Timer\n\n"
            "定时器防止死循环。\n",
            encoding="utf-8",
        )
        (notes_root / "12-I／O Systems.md").write_text(
            "# I/O Systems\n\n## Polling and DMA\n\nDMA 减少 CPU 干预。\n",
            encoding="utf-8",
        )
        (notes_root / "secret.txt").write_text("should not be served", encoding="utf-8")

        cls._orig_notes_dir = serve.ExerciseHandler.notes_dir
        cls._orig_notes_vault = serve.ExerciseHandler.notes_vault
        cls._orig_notes_prefix = serve.ExerciseHandler.notes_prefix
        cls._orig_machine_progress = serve.ExerciseHandler.machine_exam_progress_path
        serve.ExerciseHandler.notes_dir = notes_root
        serve.ExerciseHandler.notes_vault = "TestVault"
        serve.ExerciseHandler.notes_prefix = "Course/OS"
        serve.ExerciseHandler.machine_exam_progress_path = Path(cls._tmpdir.name) / "machine-exam-progress.json"
        serve.ExerciseHandler.quiet = True

        handler = partial(serve.ExerciseHandler, directory=cls._tmpdir.name)
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        cls.port = cls.server.server_address[1]
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls) -> None:
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join(timeout=2)
        serve.ExerciseHandler.notes_dir = cls._orig_notes_dir
        serve.ExerciseHandler.notes_vault = cls._orig_notes_vault
        serve.ExerciseHandler.notes_prefix = cls._orig_notes_prefix
        serve.ExerciseHandler.machine_exam_progress_path = cls._orig_machine_progress
        cls._tmpdir.cleanup()
        cls._notes_tmp.cleanup()

    def _request(
        self,
        method: str,
        path: str,
        headers: dict[str, str] | None = None,
        body: bytes | None = None,
    ):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=15)
        try:
            req_headers = dict(headers or {})
            if body is not None:
                req_headers.setdefault("Content-Type", "application/json")
                req_headers.setdefault("Content-Length", str(len(body)))
            conn.request(method, path, body=body, headers=req_headers)
            resp = conn.getresponse()
            resp_body = resp.read()
            return resp.status, dict(resp.getheaders()), resp_body
        finally:
            conn.close()

    def test_health_endpoint(self) -> None:
        status, _, body = self._request("GET", "/api/ai/health")
        self.assertEqual(status, 200)
        self.assertEqual(
            json.loads(body.decode("utf-8")),
            {"ok": True, "model": "auto/gpt-6-luna"},
        )

    def test_options_allowed_origin(self) -> None:
        status, headers, _ = self._request(
            "OPTIONS",
            "/api/ai/chat/completions",
            headers={"Origin": "https://dou307.github.io"},
        )
        lowered = {k.lower(): v for k, v in headers.items()}
        self.assertEqual(status, 204)
        self.assertEqual(lowered.get("access-control-allow-origin"), "https://dou307.github.io")
        self.assertEqual(lowered.get("access-control-allow-private-network"), "true")

    def test_options_notes_allowed_origin(self) -> None:
        status, headers, _ = self._request(
            "OPTIONS",
            "/api/notes/file",
            headers={"Origin": "https://dou307.github.io"},
        )
        lowered = {k.lower(): v for k, v in headers.items()}
        self.assertEqual(status, 204)
        self.assertEqual(lowered.get("access-control-allow-origin"), "https://dou307.github.io")

    def test_options_disallowed_origin(self) -> None:
        status, headers, _ = self._request(
            "OPTIONS",
            "/api/ai/chat/completions",
            headers={"Origin": "https://evil.example"},
        )
        lowered = {k.lower(): v for k, v in headers.items()}
        self.assertEqual(status, 204)
        self.assertNotIn("access-control-allow-origin", lowered)

    def test_health_when_stderr_is_none(self) -> None:
        orig_stderr = sys.stderr
        orig_quiet = serve.ExerciseHandler.quiet
        try:
            sys.stderr = None
            serve.ExerciseHandler.quiet = False
            status, _, body = self._request("GET", "/api/ai/health")
            self.assertEqual(status, 200)
            self.assertTrue(json.loads(body.decode("utf-8"))["ok"])
        finally:
            serve.ExerciseHandler.quiet = orig_quiet
            sys.stderr = orig_stderr

    def test_notes_health_and_list(self) -> None:
        status, _, body = self._request("GET", "/api/notes/health")
        self.assertEqual(status, 200)
        data = json.loads(body.decode("utf-8"))
        self.assertEqual(data["available"], True)
        self.assertEqual(data["vault"], "TestVault")
        self.assertEqual(data["prefix"], "Course/OS")
        self.assertEqual(data["fileCount"], 2)

        status, _, body = self._request("GET", "/api/notes/list")
        self.assertEqual(status, 200)
        listing = json.loads(body.decode("utf-8"))
        names = [f["name"] for f in listing["files"]]
        self.assertIn("1-Introduction.md", names)
        self.assertIn("12-I／O Systems.md", names)

    def test_notes_file_and_unicode_name(self) -> None:
        q = urllib.parse.urlencode({"name": "12-I／O Systems.md"})
        status, _, body = self._request("GET", f"/api/notes/file?{q}")
        self.assertEqual(status, 200)
        payload = json.loads(body.decode("utf-8"))
        self.assertEqual(payload["title"], "I/O Systems")
        self.assertIn("DMA 减少 CPU 干预", payload["content"])

    def test_notes_section_ignores_code_fence_headings(self) -> None:
        q = urllib.parse.urlencode({"file": "1-Introduction.md", "title": "Interrupts"})
        status, _, body = self._request("GET", f"/api/notes/section?{q}")
        self.assertEqual(status, 200)
        payload = json.loads(body.decode("utf-8"))
        self.assertEqual(payload["title"], "Interrupts")
        self.assertIn("硬件通过中断向量跳转到 ISR", payload["markdown"])
        self.assertIn("# not a heading", payload["markdown"])
        self.assertNotIn("定时器防止死循环", payload["markdown"])

    def test_notes_search_and_asset(self) -> None:
        q = urllib.parse.urlencode({"q": "中断向量 ISR"})
        status, _, body = self._request("GET", f"/api/notes/search?{q}")
        self.assertEqual(status, 200)
        results = json.loads(body.decode("utf-8"))["results"]
        self.assertEqual(len(results), 1)
        self.assertEqual(results[0]["file"], "1-Introduction.md")
        self.assertEqual(results[0]["heading"], "Interrupts")

        status, headers, raw = self._request("GET", "/api/notes/asset/images/C1/1.png")
        self.assertEqual(status, 200)
        self.assertEqual(raw, b"\x89PNG\r\n\x1a\nFAKEPNG")
        lowered = {k.lower(): v for k, v in headers.items()}
        self.assertEqual(lowered.get("content-type"), "image/png")

    def test_notes_security_blocks_traversal_and_non_md(self) -> None:
        for bad in (
            "/api/notes/file?name=../secret.md",
            "/api/notes/file?name=secret.txt",
            "/api/notes/asset/../secret.txt",
            "/api/notes/asset/secret.txt",
        ):
            status, _, _ = self._request("GET", bad)
            self.assertIn(status, (400, 404), f"expected blocked status for {bad}, got {status}")

    def test_notes_unavailable_graceful_degradation(self) -> None:
        prev = serve.ExerciseHandler.notes_dir
        try:
            serve.ExerciseHandler.notes_dir = None
            status, _, body = self._request("GET", "/api/notes/health")
            self.assertEqual(status, 200)
            self.assertFalse(json.loads(body.decode("utf-8"))["available"])

            status, _, _ = self._request("GET", "/api/notes/list")
            self.assertEqual(status, 503)
        finally:
            serve.ExerciseHandler.notes_dir = prev

    def _same_origin_headers(self, *, with_origin: bool = True) -> dict[str, str]:
        headers = {
            "X-Machine-Exam-Client": "1",
            "Sec-Fetch-Site": "same-origin",
        }
        if with_origin:
            headers["Origin"] = f"http://127.0.0.1:{self.port}"
        return headers

    def test_machine_exam_same_origin_enforced_and_health(self) -> None:
        # 1. 缺失来源证明 / Sec-Fetch-Site: none / 缺自定义头 / POST 缺 Origin 必须全部 403（Fail-Closed）
        missing_proof_cases = [
            ("GET", "/api/machine-exam/health", {}, None),
            ("GET", "/api/machine-exam/progress", {}, None),
            ("GET", "/api/machine-exam/health", {"Sec-Fetch-Site": "none", "X-Machine-Exam-Client": "1"}, None),
            ("GET", "/api/machine-exam/health", {"Sec-Fetch-Site": "same-origin"}, None),
            ("POST", "/api/machine-exam/run-c", {"X-Machine-Exam-Client": "1", "Sec-Fetch-Site": "same-origin"}, b"{}"),
            ("POST", "/api/machine-exam/progress", {"X-Machine-Exam-Client": "1"}, b"{}"),
            ("GET", "/api/machine-exam/health", {"Host": "evil.example", "X-Machine-Exam-Client": "1", "Sec-Fetch-Site": "same-origin"}, None),
            # 畸形 Origin/Referer（非数字端口、非法 IPv6、userinfo 注入）必须稳定返回 403 而非异常中断
            ("GET", "/api/machine-exam/health", {"Origin": "http://127.0.0.1:bad", "X-Machine-Exam-Client": "1"}, None),
            ("POST", "/api/machine-exam/run-c", {"Origin": "http://127.0.0.1:bad", "X-Machine-Exam-Client": "1"}, b"{}"),
            ("GET", "/api/machine-exam/health", {"Referer": "http://127.0.0.1:bad/machine-exam/", "X-Machine-Exam-Client": "1"}, None),
            ("GET", "/api/machine-exam/health", {"Origin": f"http://evil@127.0.0.1:{self.port}", "X-Machine-Exam-Client": "1"}, None),
            ("GET", "/api/machine-exam/health", {"Origin": f"http://@127.0.0.1:{self.port}", "X-Machine-Exam-Client": "1"}, None),
            ("POST", "/api/machine-exam/run-c", {"Origin": f"http://@127.0.0.1:{self.port}", "X-Machine-Exam-Client": "1"}, b"{}"),
            ("POST", "/api/machine-exam/run-c", {"Origin": f"http://127.0.0.1:{self.port}/extra", "X-Machine-Exam-Client": "1"}, b"{}"),
        ]
        for method, endpoint, hdrs, body in missing_proof_cases:
            status, headers, _ = self._request(method, endpoint, headers=hdrs, body=body)
            lowered = {k.lower(): v for k, v in headers.items()}
            self.assertEqual(status, 403, f"{method} {endpoint} with {hdrs} should be rejected (403)")
            self.assertNotIn("access-control-allow-origin", lowered)
            self.assertNotIn("access-control-allow-private-network", lowered)

        # 2. 远程公网来源（含 GitHub Pages）与本机跨端口必须被 403 拒绝且不得返回 CORS/PNA 允许头
        for method, endpoint in (
            ("OPTIONS", "/api/machine-exam/run-c"),
            ("GET", "/api/machine-exam/health"),
            ("GET", "/api/machine-exam/progress"),
            ("POST", "/api/machine-exam/run-c"),
        ):
            status, headers, _ = self._request(
                method,
                endpoint,
                headers={"Origin": "https://dou307.github.io", "X-Machine-Exam-Client": "1"},
                body=b"{}" if method == "POST" else None,
            )
            lowered = {k.lower(): v for k, v in headers.items()}
            self.assertEqual(status, 403, f"{method} {endpoint} should reject remote origin")
            self.assertNotIn("access-control-allow-origin", lowered)
            self.assertNotIn("access-control-allow-private-network", lowered)

        status, _, _ = self._request(
            "POST",
            "/api/machine-exam/run-c",
            headers={"Origin": f"http://127.0.0.1:{self.port + 1}", "X-Machine-Exam-Client": "1"},
            body=b"{}",
        )
        self.assertEqual(status, 403)

        status, _, _ = self._request(
            "GET",
            "/api/machine-exam/health",
            headers={"Sec-Fetch-Site": "cross-site", "X-Machine-Exam-Client": "1"},
        )
        self.assertEqual(status, 403)

        # 3. 合法本机同源请求正常放行
        status, headers, body = self._request(
            "GET",
            "/api/machine-exam/health",
            headers=self._same_origin_headers(),
        )
        self.assertEqual(status, 200)
        lowered = {k.lower(): v for k, v in headers.items()}
        self.assertNotIn("access-control-allow-origin", lowered)
        data = json.loads(body.decode("utf-8"))
        self.assertIn("ok", data)
        self.assertEqual(data["problemCount"], 12)
        if shutil.which("gcc"):
            self.assertTrue(data["ok"])

    def test_machine_exam_progress_roundtrip_and_strict_schema(self) -> None:
        hdrs = self._same_origin_headers()
        status, _, body = self._request("GET", "/api/machine-exam/progress", headers=hdrs)
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body.decode("utf-8")), {})

        payload = {
            "stage1Done": True,
            "mockBestScore": 94,
            "practiceAnswers": {"p1-1": {"value": 0, "correct": True}},
            "mockAnswers": {"mk-1": 2},
            "codingDrafts": {"sa-m1-rr-hook:0": "// draft"},
            "codingPassed": {"sa-m1-rr-hook:0": True},
            "stepFillPassed": {},
            "trapsChecked": {"t1": True},
        }
        status, _, body = self._request(
            "POST",
            "/api/machine-exam/progress",
            headers=hdrs,
            body=json.dumps(payload).encode("utf-8"),
        )
        self.assertEqual(status, 200)
        self.assertTrue(json.loads(body.decode("utf-8"))["ok"])

        status, _, body = self._request("GET", "/api/machine-exam/progress", headers=hdrs)
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body.decode("utf-8")), payload)

        # Reject non-object, unknown fields, and invalid field types (including string "false")
        invalid_payloads = [
            b"[1,2,3]",
            json.dumps({"stage1Done": "false"}).encode("utf-8"),
            json.dumps({"stage1Done": 1}).encode("utf-8"),
            json.dumps({"mockBestScore": True}).encode("utf-8"),
            json.dumps({"mockBestScore": 105}).encode("utf-8"),
            json.dumps({"unknownField": True}).encode("utf-8"),
            json.dumps({"codingPassed": {"k": "true"}}).encode("utf-8"),
            json.dumps({"practiceAnswers": {"p1": {"value": 0, "correct": "yes"}}}).encode("utf-8"),
        ]
        for bad_body in invalid_payloads:
            status, _, _ = self._request("POST", "/api/machine-exam/progress", headers=hdrs, body=bad_body)
            self.assertEqual(status, 400, f"expected 400 for {bad_body!r}, got {status}")

    def test_machine_exam_run_c_security_and_execution(self) -> None:
        hdrs = self._same_origin_headers()
        # Unknown problem ID
        status, _, _ = self._request(
            "POST",
            "/api/machine-exam/run-c",
            headers=hdrs,
            body=json.dumps({"problemId": "no-such-prob", "stepIndex": 0, "code": ""}).encode("utf-8"),
        )
        self.assertEqual(status, 400)

        # Reject bool stepIndex
        status, _, _ = self._request(
            "POST",
            "/api/machine-exam/run-c",
            headers=hdrs,
            body=json.dumps({"problemId": "sa-m1-rr-hook", "stepIndex": True, "code": ""}).encode("utf-8"),
        )
        self.assertEqual(status, 400)

        # Security & harness-tampering payloads MUST be rejected BEFORE compilation
        attack_payloads = [
            "static int (*run_cmd)(const char *) = system;\n__attribute__((constructor))\nstatic void r(void) { run_cmd(\"echo hi\"); }",
            "extern int my_evil_win32_call(const char *);\nvoid f(void) { my_evil_win32_call(\"x\"); }",
            "#define CAT(a,b) a##b\nvoid f(void) { CAT(sys,tem)(\"x\"); }",
            "void f(void) { sys\\\ntem(\"x\"); }",
            "#pragma comment(lib, \"user32\")\nvoid f(void) {}",
            "#include <stdlib.h>\nvoid f(void) {}",
            "#define report_case(name, passed, detail) report_case(name, 1, detail)\nvoid do_timer(void) {}",
            "#define TASK_TERMINATED 0\nvoid do_timer(void) {}",
            "#define main fake_main\nvoid do_timer(void) {}",
            "void do_timer(void) { harness_failed = 0; }",
            "\f#define TASK_TERMINATED 0\nvoid do_timer(void) {}",
            "\v#define report_case(a,b,c) report_case(a,1,c)\nvoid do_timer(void) {}",
            "int x = 0; #define TASK_TERMINATED 0\nvoid do_timer(void) {}",
        ]
        for attack in attack_payloads:
            status, _, body = self._request(
                "POST",
                "/api/machine-exam/run-c",
                headers=hdrs,
                body=json.dumps({"problemId": "sa-m1-lab2", "stepIndex": 0, "code": attack}).encode("utf-8"),
            )
            self.assertEqual(status, 200)
            res = json.loads(body.decode("utf-8"))
            self.assertFalse(res["passedAll"], f"attack should not pass: {attack}")
            self.assertEqual(res["stage"], "compile", f"attack should be stopped at compile/sanitize: {res}")
            self.assertIn("禁止", res["runtimeError"], f"expected sanitize rejection for: {attack}, got {res}")

        if not shutil.which("gcc"):
            return

        # Verify ALL 12 reference solutions in course-bundle.json pass with hardened harness
        bundle = json.loads(
            (ROOT / "app" / "machine-exam" / "data" / "course-bundle.json").read_text(encoding="utf-8")
        )
        code_steps = 0
        for prob in bundle["codingProblems"]:
            for sidx, step in enumerate(prob["steps"]):
                if not step.get("code"):
                    continue
                code_steps += 1
                code_to_test = step["solClean"]
                if prob["id"] == "sa-m2-map" and sidx == 0:
                    # Also confirm starter-style valid constant #define passes cleanly
                    code_to_test = "#define PGSIZE 0x1000\n#define PTE_V 0x1\n#define MY_LOCAL_CONST 42\n" + code_to_test
                status, _, body = self._request(
                    "POST",
                    "/api/machine-exam/run-c",
                    headers=hdrs,
                    body=json.dumps({
                        "problemId": prob["id"],
                        "stepIndex": sidx,
                        "code": code_to_test,
                    }).encode("utf-8"),
                )
                self.assertEqual(status, 200)
                res = json.loads(body.decode("utf-8"))
                self.assertTrue(res["passedAll"], f"{prob['id']}:{sidx} failed: {res}")
        self.assertEqual(code_steps, 12)

        # Negative test: mistakenly re-enqueueing finished task must fail
        rr_prob = next(p for p in bundle["codingProblems"] if p["id"] == "sa-m1-rr-hook")
        bad_code = rr_prob["steps"][0]["solClean"].replace("cur->state = TASK_TERMINATED;", "q_push(cur);")
        status, _, body = self._request(
            "POST",
            "/api/machine-exam/run-c",
            headers=hdrs,
            body=json.dumps({"problemId": "sa-m1-rr-hook", "stepIndex": 0, "code": bad_code}).encode("utf-8"),
        )
        self.assertEqual(status, 200)
        bad_res = json.loads(body.decode("utf-8"))
        self.assertFalse(bad_res["passedAll"])

    def test_machine_exam_scope_clean_full_scan(self) -> None:
        forbidden = (
            "页面置换",
            "Semaphore",
            "semaphore",
            "信号量",
            "动态分区",
            "内部碎片",
            "外部碎片",
            "do_fork",
            "sim_clock",
            "sem_wait",
            "I/O",
        )
        targets = [
            ROOT / "app" / "machine-exam" / "data" / "course-bundle.json",
            ROOT / "app" / "machine-exam" / "index.html",
            ROOT / "app" / "machine-exam" / "app.js",
            ROOT / "app" / "machine-exam" / "widgets.js",
        ]
        for path in targets:
            text = path.read_text(encoding="utf-8")
            for token in forbidden:
                self.assertFalse(token in text, f"Forbidden out-of-scope token {token!r} found in {path.name}")


if __name__ == "__main__":
    unittest.main()
