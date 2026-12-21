"""Runs the site on this Mac, including Claude summaries, like the Vercel version.

Sign in once:  ant auth login   (or set ANTHROPIC_API_KEY for this program only)
Run:           python server.py    then open http://localhost:8000
"""

import json
import sys
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

FOLDER = Path(__file__).resolve().parent
sys.path.insert(0, str(FOLDER / "api"))
import _summarizer as core  # noqa: E402  (shared with the Vercel function)

HOST = "127.0.0.1"  # only this Mac can connect
PORT = 8000
PAGE_FILES = {"/index.html", "/app.js", "/tally.js", "/summary.js", "/style.css"}
store = core.FileStore(FOLDER / ".summary-spend.json")  # today's spending; not committed


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(FOLDER), **kwargs)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def do_GET(self):
        # Answer only to this Mac's own addresses, so other websites can't reach it by name
        if self.headers.get("Host") not in {f"localhost:{PORT}", f"127.0.0.1:{PORT}"}:
            self.send_error(HTTPStatus.NOT_FOUND)
            return
        path = self.path.split("?")[0]
        if path == "/api/summary":
            self.reply(*core.summarize(store, core.claude_client()))
            return
        if path == "/":
            path = self.path = "/index.html"
        if path not in PAGE_FILES:
            self.send_error(HTTPStatus.NOT_FOUND)
            return
        super().do_GET()

    def do_HEAD(self):
        self.do_GET()

    def reply(self, status, body):
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


if __name__ == "__main__":
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    print(f"Open http://localhost:{PORT}  (daily summary budget ${core.DAILY_BUDGET_USD:.2f}; Ctrl+C to stop)")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
