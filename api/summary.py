"""Vercel function: GET /api/summary returns the latest summary of English Wikipedia.

Needs ANTHROPIC_API_KEY and Upstash Redis (UPSTASH_REDIS_REST_URL and _TOKEN, or the
KV_REST_API_URL and _TOKEN names), set in the Vercel project's environment variables.
"""

import json
import os
import sys
from http.server import BaseHTTPRequestHandler

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _summarizer as core  # noqa: E402  (the files starting with _ aren't web addresses)


class handler(BaseHTTPRequestHandler):
    def do_GET(self):
        try:
            store = core.RedisStore.from_environment()
            status, body = core.summarize(store, core.claude_client())
        except core.SetupError as error:
            status, body = 500, {"error": str(error)}
        except Exception as error:  # Redis unreachable, for example; details go to Vercel's logs
            print(f"Summary failed: {type(error).__name__}: {error}", file=sys.stderr)
            status, body = 500, {"error": "The summary service had a problem. Try again later."}
        self.reply(status, body)

    def reply(self, status, body):
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)
