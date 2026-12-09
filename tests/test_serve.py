from functools import partial
import http.client
from http.server import ThreadingHTTPServer
import json
from pathlib import Path
import sys
import tempfile
import threading
import unittest

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
import serve  # noqa: E402


class ServeHandlerTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls._tmpdir = tempfile.TemporaryDirectory()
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
        cls._tmpdir.cleanup()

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


if __name__ == "__main__":
    unittest.main()
