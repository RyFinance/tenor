"""python -m tenor serve | refresh | lock-test"""
from __future__ import annotations

import sys


def main():
    cmd = sys.argv[1] if len(sys.argv) > 1 else "serve"
    if cmd == "serve":
        from . import server
        port = int(sys.argv[2]) if len(sys.argv) > 2 else server.PORT
        server.serve(port)
    elif cmd == "refresh":
        from . import engine
        print(engine.refresh(progress=lambda d, n: print(f"\r{d}/{n}", end="", flush=True)))
    elif cmd == "api":
        # one API call without a server: python -m tenor api GET /api/state | POST /api/book '{"action":...}'
        import json
        from urllib.parse import parse_qs, urlparse
        from . import server
        method, url = sys.argv[2].upper(), urlparse(sys.argv[3])
        if method == "GET":
            r = server.api_get(url.path, {k: v[-1] for k, v in parse_qs(url.query).items()})
        else:
            r = server.api_post(url.path, json.loads(sys.argv[4]) if len(sys.argv) > 4 else {}, cli=True)
        code, body = r or (404, b'{"error": "not found"}')
        sys.stdout.write(body.decode())
        sys.exit(0 if code == 200 else 3)
    else:
        sys.exit("usage: python -m tenor serve [port] | refresh | api GET|POST <path> [json]")


main()
