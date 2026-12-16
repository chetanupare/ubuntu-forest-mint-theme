#!/usr/bin/env python3
"""Forest Mint Studio — local web configuration server for ~/.config/forest-mint/config.json."""
import argparse
import json
import os
import subprocess
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(Path(__file__).resolve().parent) not in sys.path:
    sys.path.insert(0, str(Path(__file__).resolve().parent))

from forest_mint.config import load_config
from forest_mint.system import get_wallpaper_colors

USER_CFG = Path.home() / ".config" / "forest-mint" / "config.json"
STUDIO_DIR = ROOT_DIR / "studio"
if not STUDIO_DIR.exists():
    STUDIO_DIR = Path.home() / ".local" / "share" / "forest-mint" / "studio"


def _write_user_config(data: dict):
    USER_CFG.parent.mkdir(parents=True, exist_ok=True)
    tmp = USER_CFG.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")
    tmp.replace(USER_CFG)


def _reset_ui_defaults(cur: dict) -> dict:
    preserved = {
        k: cur[k]
        for k in ("freellm_api_key", "ha_token", "city", "github_username")
        if k in cur and cur[k]
    }
    base_cfg = ROOT_DIR / "config.json"
    defaults = json.loads(base_cfg.read_text(encoding="utf-8")) if base_cfg.exists() else {}
    defaults.update(preserved)
    return defaults


class StudioHandler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        pass

    def _send_json(self, code: int, payload):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _send_file(self, path: Path, mime: str):
        if not path.is_file():
            self.send_error(404)
            return
        data = path.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path in ("/", "/index.html"):
            self._send_file(STUDIO_DIR / "index.html", "text/html; charset=utf-8")
        elif self.path == "/studio.css":
            self._send_file(STUDIO_DIR / "studio.css", "text/css; charset=utf-8")
        elif self.path == "/studio.js":
            self._send_file(STUDIO_DIR / "studio.js", "application/javascript; charset=utf-8")
        elif self.path == "/api/config":
            self._send_json(200, load_config())
        else:
            self.send_error(404)

    def do_POST(self):
        length = int(self.headers.get("Content-Length", "0") or 0)
        raw = self.rfile.read(length) if length > 0 else b"{}"
        if self.path == "/api/config":
            try:
                data = json.loads(raw.decode("utf-8"))
                if not isinstance(data, dict):
                    raise ValueError("Expected JSON object")
                _write_user_config(data)
                self._send_json(200, {"ok": True})
            except Exception as exc:
                self._send_json(400, {"ok": False, "error": str(exc)})
        elif self.path == "/api/reset":
            updated = _reset_ui_defaults(load_config())
            _write_user_config(updated)
            self._send_json(200, updated)
        elif self.path == "/api/wallpaper-colors":
            self._send_json(200, get_wallpaper_colors())
        else:
            self.send_error(404)


def main():
    parser = argparse.ArgumentParser(description="Forest Mint Studio configuration server")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--no-open", action="store_true")
    args = parser.parse_args()

    server = ThreadingHTTPServer(("127.0.0.1", args.port), StudioHandler)
    url = f"http://127.0.0.1:{args.port}"
    print(f"Forest Mint Studio running at {url} (Ctrl+C to stop)")
    if not args.no_open:
        try:
            subprocess.Popen(["xdg-open", url], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        except Exception:
            pass
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
