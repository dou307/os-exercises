"""本地静态服务 + 同源流式 AI 代理（仅转发本机 magpie / Codex 网关）。"""

from __future__ import annotations

import argparse
import errno
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import sys
import urllib.error
import urllib.parse
import urllib.request

DEFAULT_UPSTREAM = "http://127.0.0.1:3425/v1/chat/completions"
DEFAULT_MODEL = "auto/gpt-6-luna"
MAX_BODY_BYTES = 256 * 1024
ALLOWED_ORIGIN_RE = re.compile(
    r"^(?:https://dou307\.github\.io|https?://(?:127\.0\.0\.1|localhost)(?::\d+)?)$"
)


class ExerciseHandler(SimpleHTTPRequestHandler):
    ai_upstream = DEFAULT_UPSTREAM
    quiet = False

    def log_message(self, format: str, *args) -> None:
        if self.quiet or sys.stderr is None:
            return
        super().log_message(format, *args)

    def _allowed_origin(self) -> str:
        origin = (self.headers.get("Origin") or "").strip()
        return origin if origin and ALLOWED_ORIGIN_RE.match(origin) else ""

    def _send_cors_headers(self) -> None:
        origin = self._allowed_origin()
        if not origin:
            return
        self.send_header("Access-Control-Allow-Origin", origin)
        self.send_header("Vary", "Origin")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Allow-Private-Network", "true")

    def _send_json(self, status: int, payload: dict) -> None:
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self._send_cors_headers()
        self.end_headers()
        self.wfile.write(raw)

    def do_OPTIONS(self) -> None:
        path = urllib.parse.urlsplit(self.path).path
        if path in {"/api/ai/chat/completions", "/api/ai/health"}:
            self.send_response(204)
            self._send_cors_headers()
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        self._send_json(404, {"error": "Not found"})

    def do_GET(self) -> None:
        path = urllib.parse.urlsplit(self.path).path
        if path == "/api/ai/health":
            self._send_json(200, {"ok": True, "model": DEFAULT_MODEL})
            return
        super().do_GET()

    def do_POST(self) -> None:
        path = urllib.parse.urlsplit(self.path).path
        if path != "/api/ai/chat/completions":
            self._send_json(404, {"error": "Not found"})
            return

        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self._send_json(400, {"error": "Invalid Content-Length"})
            return

        if length <= 0 or length > MAX_BODY_BYTES:
            self._send_json(413 if length > MAX_BODY_BYTES else 400, {"error": "请求体大小无效"})
            return

        body = self.rfile.read(length)
        req = urllib.request.Request(
            self.ai_upstream,
            data=body,
            headers={"Content-Type": "application/json"},
            method="POST",
        )

        try:
            with urllib.request.urlopen(req, timeout=90) as resp:
                ctype = resp.headers.get("Content-Type") or "application/json; charset=utf-8"
                self.send_response(resp.status)
                self.send_header("Content-Type", ctype)
                self._send_cors_headers()
                if "text/event-stream" in ctype:
                    self.send_header("Cache-Control", "no-cache")
                self.end_headers()
                while True:
                    chunk = resp.read1(512) if hasattr(resp, "read1") else resp.read(512)
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    self.wfile.flush()
        except urllib.error.HTTPError as err:
            err_body = err.read(4096)
            ctype = err.headers.get("Content-Type") or "application/json; charset=utf-8"
            try:
                self.send_response(err.code)
                self.send_header("Content-Type", ctype)
                self.send_header("Content-Length", str(len(err_body)))
                self._send_cors_headers()
                self.end_headers()
                if err_body:
                    self.wfile.write(err_body)
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                pass
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass
        except (urllib.error.URLError, OSError):
            try:
                self._send_json(
                    502,
                    {"error": "无法连接本机 GPT 网关（127.0.0.1:3425），请确认 magpie / Codex 网关已运行。"},
                )
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                pass


def main() -> None:
    parser = argparse.ArgumentParser(description="OS 练习室本地 HTTP 服务与 AI 代理")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--bind", default="127.0.0.1")
    parser.add_argument("--directory", default="dist")
    parser.add_argument(
        "--ai-upstream",
        default=os.environ.get("OS_AI_UPSTREAM") or DEFAULT_UPSTREAM,
    )
    parser.add_argument("--quiet", action="store_true")
    args = parser.parse_args()

    directory = str(Path(args.directory).resolve())
    ExerciseHandler.ai_upstream = args.ai_upstream
    ExerciseHandler.quiet = args.quiet or (sys.stderr is None)
    handler = partial(ExerciseHandler, directory=directory)
    try:
        server = ThreadingHTTPServer((args.bind, args.port), handler)
    except OSError as err:
        if err.errno == errno.EADDRINUSE or getattr(err, "winerror", None) == 10048:
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{args.port}/api/ai/health", timeout=2) as resp:
                    if resp.status == 200:
                        return
            except Exception:
                pass
        raise
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
