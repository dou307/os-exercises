from functools import partial
import http.client
from http.server import ThreadingHTTPServer
import json
from pathlib import Path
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
        serve.ExerciseHandler.notes_dir = notes_root
        serve.ExerciseHandler.notes_vault = "TestVault"
        serve.ExerciseHandler.notes_prefix = "Course/OS"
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
        cls._tmpdir.cleanup()
        cls._notes_tmp.cleanup()

    def _request(self, method: str, path: str, headers: dict[str, str] | None = None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            conn.request(method, path, headers=headers or {})
            resp = conn.getresponse()
            body = resp.read()
            return resp.status, dict(resp.getheaders()), body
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


if __name__ == "__main__":
    unittest.main()
