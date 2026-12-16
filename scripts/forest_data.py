#!/usr/bin/env python3
"""Live English data provider for Forest Mint GNOME Desktop Theme."""

import argparse
import json
import sys
from pathlib import Path

_SCRIPT_DIR = str(Path(__file__).resolve().parent)
if _SCRIPT_DIR not in sys.path:
    sys.path.insert(0, _SCRIPT_DIR)

from forest_mint import config as config_mod
from forest_mint.ai import handle_ai
from forest_mint.config import (
    CACHE_DIR,
    CONFIG_DOCS,
    CONFIG_PATHS,
    SECRET_KEYS,
    _merged_config,
    _parse_value,
    handle_config,
    is_fresh,
    load_config,
    read_json,
    write_json,
)
from forest_mint.media import _gdbus_mpris, get_mpris, play_song, seek_to
from forest_mint.smarthome import handle_smarthome
from forest_mint.system import (
    get_agenda,
    get_doctor,
    get_github,
    get_rss,
    get_system,
    get_wallpaper_colors,
    get_weather,
    handle_agenda,
    handle_control,
    handle_docker,
    handle_notes,
    handle_todos,
)

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("cmd", choices=["weather", "system", "agenda", "github", "rss", "mpris", "mpris-action", "todos", "notes", "control", "docker", "smarthome", "ai", "config", "wallpaper-colors", "doctor", "live", "all"])
    parser.add_argument("--action", default="list")
    parser.add_argument("--arg", default="")
    parser.add_argument("--force", action="store_true")
    parser.add_argument("--no-speak", action="store_true")
    args = parser.parse_args()
    cfg = load_config()

    if args.cmd == "weather":
        print(json.dumps(get_weather(cfg, force=args.force), ensure_ascii=False))
    elif args.cmd == "system":
        print(json.dumps(get_system(), ensure_ascii=False))
    elif args.cmd == "agenda":
        print(json.dumps(handle_agenda(cfg, args.action, args.arg), ensure_ascii=False))
    elif args.cmd == "github":
        print(json.dumps(get_github(cfg), ensure_ascii=False))
    elif args.cmd == "rss":
        print(json.dumps(get_rss(cfg), ensure_ascii=False))
    elif args.cmd == "mpris":
        print(json.dumps(get_mpris(), ensure_ascii=False))
    elif args.cmd == "mpris-action":
        if args.action == "PlayLast" and args.arg:
            play_song(args.arg)
        elif args.action == "SeekTo" and args.arg:
            seek_to(args.arg)
        else:
            _gdbus_mpris(args.action, is_method=True)
        print(json.dumps({"ok": True}))
    elif args.cmd == "todos":
        print(json.dumps(handle_todos(cfg, args.action, args.arg), ensure_ascii=False))
    elif args.cmd == "notes":
        print(json.dumps(handle_notes(cfg, args.action, args.arg), ensure_ascii=False))
    elif args.cmd == "control":
        print(json.dumps(handle_control(args.action, args.arg), ensure_ascii=False))
    elif args.cmd == "docker":
        print(json.dumps(handle_docker(args.action, args.arg), ensure_ascii=False))
    elif args.cmd == "smarthome":
        print(json.dumps(handle_smarthome(cfg, args.action, args.arg), ensure_ascii=False))
    elif args.cmd == "ai":
        print(json.dumps(handle_ai(cfg, args.action, args.arg, speak=not args.no_speak), ensure_ascii=False))
    elif args.cmd == "config":
        print(json.dumps(handle_config(cfg, args.action, args.arg), ensure_ascii=False, indent=2))
    elif args.cmd == "wallpaper-colors":
        print(json.dumps(get_wallpaper_colors(), ensure_ascii=False))
    elif args.cmd == "doctor":
        print(json.dumps(get_doctor(cfg), ensure_ascii=False, indent=2))
    elif args.cmd == "live":
        # Fast path for the 2-second desktop tick: system meters + player in one spawn
        print(json.dumps({"system": get_system(), "mpris": get_mpris()}, ensure_ascii=False))
    elif args.cmd == "all":
        print(json.dumps({
            "weather": get_weather(cfg),
            "system": get_system(),
            "agenda": get_agenda(cfg),
            "github": get_github(cfg),
            "rss": get_rss(cfg),
            "mpris": get_mpris(),
            "todos": handle_todos(cfg, "list"),
        }, ensure_ascii=False))


if __name__ == "__main__":
    main()
