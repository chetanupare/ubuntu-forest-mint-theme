import hashlib
import json
import math
import os
import re
import struct
import subprocess
import time
import urllib.parse
import urllib.request
import wave
import xml.etree.ElementTree as ET
from datetime import datetime
from pathlib import Path

CONFIG_PATHS = [
    Path.home() / ".config" / "forest-mint" / "config.json",
    Path(__file__).resolve().parent.parent / "config.json",
]
CACHE_DIR = Path.home() / ".cache" / "forest-mint"
CACHE_DIR.mkdir(parents=True, exist_ok=True)


def load_config():
    for p in CONFIG_PATHS:
        if p.exists():
            try:
                return json.loads(p.read_text(encoding="utf-8"))
            except Exception:
                pass
    return {}


def is_fresh(path: Path, ttl_sec: int) -> bool:
    return path.exists() and (time.time() - path.stat().st_mtime) < ttl_sec


def read_json(path: Path):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return None


def write_json(path: Path, data):
    try:
        path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    except Exception:
        pass


WMO_EN = {
    0: "Clear sky",
    1: "Mainly clear",
    2: "Partly cloudy",
    3: "Overcast",
    45: "Foggy",
    48: "Freezing fog",
    51: "Light drizzle",
    53: "Moderate drizzle",
    55: "Dense drizzle",
    61: "Light rain",
    63: "Moderate rain",
    65: "Heavy rain",
    80: "Scattered showers",
    81: "Moderate showers",
    82: "Heavy showers",
    95: "Thunderstorm",
}

DAYS_EN = ["MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"]

SECRET_KEYS = {"freellm_api_key", "ha_token"}

CONFIG_DOCS = {
    "city": ("Weather city", 'e.g. "Pune", "London"'),
    "weather_cities": ("Optional list of cities to cycle on click", 'JSON array e.g. ["Pune", "London"]'),
    "weather_unit": ("Temperature unit", "celsius | fahrenheit"),
    "clock_24h": ("24-hour clock", "true | false (12-hour with AM/PM)"),
    "language": ("UI language (reserved)", "only 'en' is bundled; more languages later"),
    "preferred_monitor": ("Monitor that hosts the desktop widgets", '"primary" or a number (0, 1, ...)'),
    "calendar_ics": ("Path to your calendar file", "ICS format"),
    "agenda_days": ("Days of upcoming agenda events to show (1-7)", "default 1"),
    "todos_file": ("Path to the to-do list file", "JSON"),
    "notes_file": ("Path to the quick-notes file (Moss 'remember this' notes)", "JSON"),
    "github_username": ("GitHub user for the contributions widget", "e.g. chetanupare"),
    "freellm_url": ("FreeLLM AI API base URL", "default http://127.0.0.1:3001"),
    "freellm_api_key": ("FreeLLM API key", "stored in plaintext, keep screenshots clean"),
    "freellm_model": ("FreeLLM model name", "e.g. auto"),
    "freellm_voice": ("Text-to-speech voice", "e.g. alloy"),
    "ha_url": ("Home Assistant URL", "default http://127.0.0.1:8123"),
    "ha_token": ("Home Assistant long-lived token", "stored in plaintext, keep screenshots clean"),
    "matter_hub_url": ("Alexa Matter bridge URL", "default http://127.0.0.1:8482"),
    "bt_speaker_mac": ("Bluetooth speaker MAC address", "found in bluetoothctl devices"),
    "bt_speaker_name": ("Bluetooth speaker display name", "e.g. Aavante Bar 1190"),
    "router_ip": ("Router gateway IP for Smart Home status", "auto-detected from default route if unset"),
    "rss_url": ("RSS feed URL", "e.g. https://hnrss.org/frontpage"),
    "rss_source_label": ("Label shown above the RSS feed", "e.g. Hacker News"),
    "rss_feeds": ("Optional list of RSS feeds", 'JSON array of {"label": "...", "url": "..."}'),
    "rail_label": ("Vertical text on the left rail", "e.g. UBUNTU 26.04 LTS PERSONAL"),
    "rail_position": ("Screen edge for the vertical rail", "left | right"),
    "theme": ("Color scheme preset", "forest-mint | midnight-cyan | amber-moss | sakura-dusk | monochrome-slate | auto"),
    "theme_colors": ("Custom color overrides", "JSON object: accent, accent_soft, accent_fg, muted, text, surface_rgb"),
    "surface_opacity": ("Glass backdrop opacity (0.45-0.95)", "default 0.65"),
    "focus_min": ("Focus timer work duration (minutes)", "default 25"),
    "break_min": ("Focus timer break duration (minutes)", "default 5"),
    "focus_auto_break": ("Auto-start break when focus finishes", "true | false"),
    "focus_sound": ("Play chime when focus/break finishes", "true | false"),
    "moss_enabled": ("Show Moss, the desktop companion", "true | false"),
    "moss_keep_running_on_lock": ("Keep Moss running when the screen locks", "true | false"),
    "layout_edit_mode": ("Allow drag-and-drop repositioning of desktop widgets", "true | false"),
    "widget_positions": ("Saved [x, y] desktop coordinates for widget panels", "JSON object"),
    "collapsed_sections": ("Section headers kept collapsed across reloads", "JSON array"),
    "moss": ("Moss companion customization", "JSON object: species (moss|pebble|bramble|lumi|pip), skin (terracotta|forest-moss|ocean-slime|sakura-puff|midnight-ink), scale, roam_enabled, sleep_timeout_sec, show_thought_bubbles, show_fireflies, show_on_lock_screen, greeting_on_unlock, greeting_text"),
    "widgets": ("Per-widget on/off toggles", "JSON object: clock, weather, todos, music, lyrics, notifications, agenda, system, github, rss, docker, smarthome, ai, moss — set any to false to hide it"),
    "refresh_intervals": ("Widget refresh rates in seconds", 'JSON object: clock_sec, system_sec, mpris_sec, docker_sec, agenda_sec, weather_sec, github_sec, rss_sec'),
}


def _parse_value(raw):
    """Turn a CLI string into the right JSON type (bool, number, JSON, or string)."""
    t = raw.strip()
    low = t.lower()
    if low in ("true", "yes", "on"):
        return True
    if low in ("false", "no", "off"):
        return False
    try:
        return int(t)
    except ValueError:
        pass
    try:
        return float(t)
    except ValueError:
        pass
    if t.startswith(("{", "[")):
        try:
            return json.loads(t)
        except Exception:
            pass
    return t


def _merged_config():
    """User config on top of repo defaults, without writing anything."""
    merged = {}
    for p in CONFIG_PATHS:
        if p.exists():
            try:
                merged.update(json.loads(p.read_text(encoding="utf-8")))
            except Exception:
                pass
    return merged


def handle_config(cfg, action, arg):
    cfg_file = CONFIG_PATHS[0]

    if action in ("", "list", "show"):
        rows = []
        for k in sorted(set(list(CONFIG_DOCS) + list(cfg))):
            doc, hint = CONFIG_DOCS.get(k, ("Custom option", "added manually"))
            v = cfg.get(k, "<unset>")
            if k in SECRET_KEYS and isinstance(v, str) and v:
                v = v[:4] + "…******"
            rows.append({"key": k, "value": v, "doc": doc, "hint": hint})
        return {"config_file": str(cfg_file), "options": rows}

    if action == "get":
        if not arg:
            return {"ok": False, "error": 'usage: forest_data.py config --action get --arg "city"'}
        if arg not in cfg:
            return {"ok": False, "error": f"unknown or unset key: {arg}"}
        v = cfg.get(arg)
        if arg in SECRET_KEYS and isinstance(v, str) and v:
            v = v[:4] + "…******"
        return {"ok": True, "key": arg, "value": v}

    if action == "set":
        if "=" not in arg:
            return {"ok": False, "error": 'usage: forest_data.py config --action set --arg "city=London"'}
        key, _, raw = arg.partition("=")
        key, raw = key.strip(), raw.strip()
        if not key:
            return {"ok": False, "error": "missing key before '='"}
        if key in SECRET_KEYS and (not raw or raw.startswith("…")):
            return {"ok": False, "error": f"refusing to blank or copy masked value for {key}; pass the full secret"}
        merged = _merged_config()
        merged[key] = _parse_value(raw)
        cfg_file.parent.mkdir(parents=True, exist_ok=True)
        write_json(cfg_file, merged)
        return {
            "ok": True,
            "key": key,
            "value": merged[key],
            "note": "Weather, city, units, clock format and rail label apply live within seconds; widget toggles, Moss and monitor changes need a log out/in.",
        }

    if action in ("unset", "reset"):
        if not arg:
            return {"ok": False, "error": "usage: forest_data.py config --action unset --arg <key>"}
        merged = _merged_config()
        if arg not in merged:
            return {"ok": False, "error": f"unknown key: {arg}"}
        merged.pop(arg, None)
        write_json(cfg_file, merged)
        return {"ok": True, "removed": arg}

    if action == "open":
        try:
            subprocess.Popen(["xdg-open", str(cfg_file)])
            return {"ok": True, "opened": str(cfg_file)}
        except Exception as e:
            return {"ok": False, "error": str(e)}

    return {"ok": False, "error": f"unknown config action: {action} (use list, get, set, unset, open)"}


