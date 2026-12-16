#!/usr/bin/env python3
"""Live English data provider for Forest Mint GNOME Desktop Theme."""

import argparse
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
    "weather_unit": ("Temperature unit", "celsius | fahrenheit"),
    "clock_24h": ("24-hour clock", "true | false (12-hour with AM/PM)"),
    "language": ("UI language (reserved)", "only 'en' is bundled; more languages later"),
    "preferred_monitor": ("Monitor that hosts the desktop widgets", '"primary" or a number (0, 1, ...)'),
    "calendar_ics": ("Path to your calendar file", "ICS format"),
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
    "rss_url": ("RSS feed URL", "e.g. https://hnrss.org/frontpage"),
    "rss_source_label": ("Label shown above the RSS feed", "e.g. Hacker News"),
    "rail_label": ("Vertical text on the left rail", "e.g. UBUNTU 26.04 LTS PERSONAL"),
    "moss_enabled": ("Show Moss, the desktop companion", "true | false"),
    "moss_keep_running_on_lock": ("Keep Moss running when the screen locks", "true | false"),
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


def _conv_temp(celsius, imperial):
    """Convert a Celsius value to the configured display unit (rounded)."""
    if celsius is None:
        return None
    return round(celsius * 9 / 5 + 32) if imperial else round(celsius)


def get_weather(cfg, force=False):
    city = cfg.get("city", "Pune")
    unit = str(cfg.get("weather_unit") or "celsius").strip().lower()
    imperial = unit in ("fahrenheit", "fahrenheit ", "f", "imperial", "us")
    ttl = cfg.get("refresh_intervals", {}).get("weather_sec", 900)
    cache_file = CACHE_DIR / f"weather_{'f' if imperial else 'c'}_{re.sub(r'[^a-z0-9]', '_', city.lower())}.json"
    if not force and is_fresh(cache_file, ttl):
        cached = read_json(cache_file)
        if cached:
            return cached

    try:
        geo_url = f"https://geocoding-api.open-meteo.com/v1/search?name={urllib.parse.quote(city)}&count=1&language=en"
        with urllib.request.urlopen(urllib.request.Request(geo_url, headers={"User-Agent": "ForestMint/1.0"}), timeout=5) as r:
            geo = json.loads(r.read().decode("utf-8"))
        results = geo.get("results") or []
        if not results:
            raise ValueError("City not found")
        lat, lon = results[0]["latitude"], results[0]["longitude"]
        w_url = (
            f"https://api.open-meteo.com/v1/forecast?latitude={lat}&longitude={lon}"
            "&current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,is_day"
            "&daily=temperature_2m_max,weather_code&timezone=auto&forecast_days=3"
        )
        with urllib.request.urlopen(urllib.request.Request(w_url, headers={"User-Agent": "ForestMint/1.0"}), timeout=5) as r:
            w = json.loads(r.read().decode("utf-8"))
        cur = w["current"]
        daily = w["daily"]
        code = int(cur["weather_code"])
        is_day = bool(cur.get("is_day", 1))
        if code in (0, 1):
            icon_file = "weather-clear-day.svg" if is_day else "weather-clear-night.svg"
        elif code == 2:
            icon_file = "weather-partly-cloudy.svg"
        elif code in (3, 45, 48):
            icon_file = "weather-cloudy.svg"
        else:
            icon_file = "weather-rain.svg"

        forecast = []
        for idx, d_str in enumerate(daily["time"][:3]):
            dt = datetime.strptime(d_str, "%Y-%m-%d")
            lbl = "TODAY" if idx == 0 else DAYS_EN[dt.weekday()]
            forecast.append({"day": lbl, "temp": _conv_temp(daily["temperature_2m_max"][idx], imperial)})
        out = {
            "available": True,
            "city": results[0].get("name", city),
            "unit": "F" if imperial else "C",
            "temp": _conv_temp(cur["temperature_2m"], imperial),
            "apparent": _conv_temp(cur["apparent_temperature"], imperial),
            "humidity": round(cur["relative_humidity_2m"]),
            "desc": WMO_EN.get(code, "Variable"),
            "code": code,
            "is_day": is_day,
            "icon": icon_file,
            "forecast": forecast,
        }
        write_json(cache_file, out)
        return out
    except Exception:
        cached = read_json(cache_file)
        if cached:
            cached["stale"] = True
            return cached
        return {"available": False, "city": city, "desc": "Weather unavailable"}


def get_system():
    state_file = CACHE_DIR / "sys_prev.json"
    prev = read_json(state_file) or {}

    cpu_pct = 0
    with open("/proc/stat", "r", encoding="utf-8") as f:
        parts = [int(x) for x in f.readline().split()[1:8]]
    idle = parts[3] + parts[4]
    total = sum(parts)
    if "cpu_total" in prev and total > prev["cpu_total"]:
        dt = total - prev["cpu_total"]
        di = idle - prev["cpu_idle"]
        cpu_pct = max(0, min(100, round(100.0 * (dt - di) / dt)))

    meminfo = {}
    with open("/proc/meminfo", "r", encoding="utf-8") as f:
        for line in f:
            k, v = line.split(":", 1)
            meminfo[k] = int(v.strip().split()[0])
    mem_total = meminfo.get("MemTotal", 1)
    mem_avail = meminfo.get("MemAvailable", mem_total)
    mem_pct = max(0, min(100, round(100.0 * (mem_total - mem_avail) / mem_total)))

    st = os.statvfs("/")
    disk_total = st.f_blocks * st.f_frsize
    disk_free = st.f_bavail * st.f_frsize
    disk_pct = max(0, min(100, round(100.0 * (disk_total - disk_free) / max(1, disk_total))))

    rx_bytes, tx_bytes = 0, 0
    with open("/proc/net/dev", "r", encoding="utf-8") as f:
        for line in f.readlines()[2:]:
            iface, data = line.split(":", 1)
            if iface.strip() == "lo":
                continue
            cols = data.split()
            rx_bytes += int(cols[0])
            tx_bytes += int(cols[8])

    now = time.time()
    rx_mbs, tx_mbs = 0.0, 0.0
    if "net_ts" in prev and now > prev["net_ts"]:
        elapsed = now - prev["net_ts"]
        rx_mbs = max(0.0, (rx_bytes - prev.get("rx", rx_bytes)) / elapsed / (1024 * 1024))
        tx_mbs = max(0.0, (tx_bytes - prev.get("tx", tx_bytes)) / elapsed / (1024 * 1024))
    net_pct = min(100, round((rx_mbs + tx_mbs) * 8.0))

    bat_pct = None
    bat_status = ""
    for bat_dir in sorted(Path("/sys/class/power_supply").glob("BAT*")):
        cap_file = bat_dir / "capacity"
        if cap_file.exists():
            try:
                bat_pct = max(0, min(100, int(cap_file.read_text(encoding="utf-8").strip())))
                st_file = bat_dir / "status"
                if st_file.exists():
                    bat_status = st_file.read_text(encoding="utf-8").strip()
                break
            except Exception:
                pass

    ac_online = False
    for ac_dir in sorted(Path("/sys/class/power_supply").glob("AC*")):
        on_file = ac_dir / "online"
        if on_file.exists():
            try:
                if on_file.read_text(encoding="utf-8").strip() == "1":
                    ac_online = True
                    break
            except Exception:
                pass

    write_json(state_file, {"cpu_total": total, "cpu_idle": idle, "rx": rx_bytes, "tx": tx_bytes, "net_ts": now})
    return {
        "cpu": cpu_pct,
        "mem": mem_pct,
        "disk": disk_pct,
        "net": net_pct,
        "rx_mbs": round(rx_mbs, 1),
        "tx_mbs": round(tx_mbs, 1),
        "battery": bat_pct,
        "battery_status": bat_status,
        "ac_online": ac_online,
    }


def handle_agenda(cfg, action="list", arg=""):
    ics_path = Path(os.path.expanduser(cfg.get("calendar_ics", "~/.config/forest-mint/agenda.ics")))
    ics_path.parent.mkdir(parents=True, exist_ok=True)
    if not ics_path.exists():
        ics_path.write_text("BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//Forest Mint Desktop//Agenda//EN\nEND:VCALENDAR\n", encoding="utf-8")

    raw_text = ics_path.read_text(encoding="utf-8", errors="ignore")

    if action == "add" and arg.strip():
        entry = arg.strip()
        m = re.match(r"^(\d{1,2}):(\d{2})\s+(.+)$", entry)
        today = datetime.now().strftime("%Y%m%d")
        if m:
            hh, mm, summary = m.group(1).zfill(2), m.group(2), m.group(3).strip()
            dtstart = f"{today}T{hh}{mm}00"
        else:
            summary = entry
            dtstart = f"{today}T090000"
        uid = f"fm-{int(time.time()*1000)}@local"
        vevent = f"BEGIN:VEVENT\nUID:{uid}\nDTSTART:{dtstart}\nSUMMARY:{summary}\nEND:VEVENT\n"
        if "END:VCALENDAR" in raw_text:
            raw_text = raw_text.replace("END:VCALENDAR", vevent + "END:VCALENDAR", 1)
        else:
            raw_text += "\n" + vevent + "END:VCALENDAR\n"
        ics_path.write_text(raw_text, encoding="utf-8")

    elif action == "delete" and arg.strip():
        uid_target = arg.strip()
        raw_text = re.sub(
            rf"BEGIN:VEVENT\s+UID:{re.escape(uid_target)}[\s\S]*?END:VEVENT\s*",
            "",
            raw_text,
        )
        ics_path.write_text(raw_text, encoding="utf-8")

    now_str = datetime.now().strftime("%Y%m%dT%H%M%S")
    events = []
    cur = {}
    for raw in raw_text.splitlines():
        line = raw.strip()
        if line == "BEGIN:VEVENT":
            cur = {}
        elif line == "END:VEVENT":
            if cur.get("summary") and cur.get("time"):
                cur["past"] = cur.get("sort", "") < now_str
                events.append(cur)
        elif line.startswith("UID:"):
            cur["id"] = line.split(":", 1)[1].strip()
        elif line.startswith("DTSTART"):
            val = line.split(":", 1)[-1]
            m = re.search(r"T(\d{2})(\d{2})", val)
            cur["time"] = f"{m.group(1)}:{m.group(2)}" if m else "All day"
            cur["sort"] = val
        elif line.startswith("SUMMARY:"):
            cur["summary"] = line.split(":", 1)[1].strip()
    events.sort(key=lambda e: (e.get("past", False), e.get("sort", "")))
    return {"available": True, "events": events[:5]}


def get_agenda(cfg):
    return handle_agenda(cfg, "list")


def get_github(cfg):
    user = (cfg.get("github_username") or "").strip()
    if not user:
        return {"available": False, "reason": "Set github_username in ~/.config/forest-mint/config.json"}

    ttl = cfg.get("refresh_intervals", {}).get("github_sec", 1800)
    cache_file = CACHE_DIR / f"github_{user}.json"
    if is_fresh(cache_file, ttl):
        cached = read_json(cache_file)
        if cached:
            return cached

    try:
        contrib_url = f"https://github.com/users/{urllib.parse.quote(user)}/contributions"
        req = urllib.request.Request(contrib_url, headers={"User-Agent": "ForestMint/1.0"})
        with urllib.request.urlopen(req, timeout=6) as r:
            html = r.read().decode("utf-8", errors="ignore")

        m_total = re.search(r"([\d,]+)\s+contributions?\s+in\s+the\s+last\s+year", html, re.I)
        total = int(m_total.group(1).replace(",", "")) if m_total else 0

        cells = re.findall(r'data-date="(\d{4}-\d{2}-\d{2})"[^>]*data-level="(\d)"', html)
        cells.sort(key=lambda x: x[0])
        last_98 = [int(lvl) for _, lvl in cells[-98:]]

        repos = None
        try:
            api_req = urllib.request.Request(f"https://api.github.com/users/{urllib.parse.quote(user)}", headers={"User-Agent": "ForestMint/1.0"})
            with urllib.request.urlopen(api_req, timeout=5) as r:
                uinfo = json.loads(r.read().decode("utf-8"))
                repos = uinfo.get("public_repos")
        except Exception:
            pass

        # Compute longest streak from non-zero days
        streak, cur_streak = 0, 0
        for _, lvl in cells:
            if int(lvl) > 0:
                cur_streak += 1
                streak = max(streak, cur_streak)
            else:
                cur_streak = 0

        out = {
            "available": True,
            "username": user,
            "total": total,
            "repos": repos,
            "streak": streak,
            "cells": last_98,
        }
        write_json(cache_file, out)
        return out
    except Exception:
        cached = read_json(cache_file)
        if cached:
            cached["stale"] = True
            return cached
        return {"available": False, "reason": f"GitHub data unavailable ({user})"}


def get_rss(cfg):
    url = (cfg.get("rss_url") or "").strip()
    source = cfg.get("rss_source_label") or "RSS"
    if not url:
        return {"available": False, "source": source, "items": []}

    ttl = cfg.get("refresh_intervals", {}).get("rss_sec", 1800)
    key = hashlib.md5(url.encode()).hexdigest()[:10]
    cache_file = CACHE_DIR / f"rss_{key}.json"
    if is_fresh(cache_file, ttl):
        cached = read_json(cache_file)
        if cached:
            return cached

    try:
        req = urllib.request.Request(url, headers={"User-Agent": "ForestMint/1.0"})
        with urllib.request.urlopen(req, timeout=6) as r:
            xml_data = r.read()
        root = ET.fromstring(xml_data)
        items = []
        ns = {"atom": "http://www.w3.org/2005/Atom"}
        entries = root.findall("atom:entry", ns) or root.findall(".//item")
        for entry in entries[:6]:
            title_el = entry.find("atom:title", ns) if entry.find("atom:title", ns) is not None else entry.find("title")
            date_el = (
                entry.find("atom:updated", ns)
                if entry.find("atom:updated", ns) is not None
                else entry.find("pubDate")
            )
            link_el = entry.find("atom:link", ns) if entry.find("atom:link", ns) is not None else entry.find("link")
            link = ""
            if link_el is not None:
                link = link_el.attrib.get("href") or (link_el.text or "").strip()
            title = (title_el.text or "").strip() if title_el is not None else ""
            raw_date = (date_el.text or "").strip() if date_el is not None else ""
            m_time = re.search(r"(\d{2}:\d{2})", raw_date)
            t_str = m_time.group(1) if m_time else "New"
            if title:
                items.append({"time": t_str, "title": title, "url": link})
        out = {"available": True, "source": source, "items": items[:4], "more": max(0, len(items) - 4)}
        write_json(cache_file, out)
        return out
    except Exception:
        cached = read_json(cache_file)
        if cached:
            cached["stale"] = True
            return cached
        return {"available": False, "source": source, "items": []}


def _gdbus_mpris(prop_or_method: str, is_method=False):
    try:
        res = subprocess.run(
            ["gdbus", "call", "--session", "--dest", "org.freedesktop.DBus", "--object-path", "/org/freedesktop/DBus", "--method", "org.freedesktop.DBus.ListNames"],
            capture_output=True, text=True, timeout=1.5
        )
        names = re.findall(r"org\.mpris\.MediaPlayer2\.[A-Za-z0-9_.-]+", res.stdout)
        if not names:
            return None
        dest = next((n for n in names if "spotify" in n.lower()), names[0])
        if is_method:
            subprocess.run(
                ["gdbus", "call", "--session", "--dest", dest, "--object-path", "/org/mpris/MediaPlayer2", "--method", f"org.mpris.MediaPlayer2.Player.{prop_or_method}"],
                capture_output=True, timeout=1.5
            )
            return True
        res2 = subprocess.run(
            ["gdbus", "call", "--session", "--dest", dest, "--object-path", "/org/mpris/MediaPlayer2", "--method", "org.freedesktop.DBus.Properties.GetAll", "org.mpris.MediaPlayer2.Player"],
            capture_output=True, text=True, timeout=1.5
        )
        return res2.stdout
    except Exception:
        return None


def _cache_art(art_url: str) -> str:
    if not art_url:
        return ""
    if art_url.startswith("file://"):
        return art_url[7:]
    if art_url.startswith("http"):
        key = hashlib.md5(art_url.encode()).hexdigest()[:12]
        art_file = CACHE_DIR / f"art_{key}.img"
        if not art_file.exists():
            try:
                req = urllib.request.Request(art_url, headers={"User-Agent": "ForestMint/1.0"})
                with urllib.request.urlopen(req, timeout=2.5) as r:
                    art_file.write_bytes(r.read())
            except Exception:
                return ""
        return str(art_file)
    return ""


def play_song(query: str):
    q = (query or "").strip()
    if not q:
        return False
    # Prefer official Spotify client if installed
    if subprocess.run(["which", "spotify"], capture_output=True).returncode == 0:
        uri = f"spotify:search:{urllib.parse.quote(q)}"
        subprocess.Popen(["spotify", f"--uri={uri}"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        last_file = CACHE_DIR / "last_track.json"
        write_json(last_file, {"title": q, "artist": "Spotify", "art_path": "", "query": q})
        return True
    pid_file = CACHE_DIR / "mpv_music.pid"
    if pid_file.exists():
        try:
            os.kill(int(pid_file.read_text().strip()), 15)
        except Exception:
            pass
    try:
        res = subprocess.run(
            [
                "yt-dlp", "--no-warnings", "--js-runtimes", "node:/usr/bin/node",
                "--print", "title", "--print", "thumbnail", "--print", "urls",
                "-f", "bestaudio/best", f"ytsearch1:{q}",
            ],
            capture_output=True, text=True, timeout=15,
        )
        lines = [ln.strip() for ln in res.stdout.splitlines() if ln.strip()]
        if len(lines) >= 3:
            title, thumb_url, stream_url = lines[0], lines[1], lines[2]
        elif len(lines) == 2:
            title, thumb_url, stream_url = lines[0], "", lines[1]
        else:
            return False
    except Exception:
        return False

    art_path = _cache_art(thumb_url) if thumb_url else ""
    proc = subprocess.Popen(
        ["mpv", "--no-video", "--ao=pulse", f"--force-media-title={title}", stream_url],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    pid_file.write_text(str(proc.pid))
    last_file = CACHE_DIR / "last_track.json"
    write_json(last_file, {"title": title, "artist": "YouTube Audio (mpv)", "art_path": art_path, "query": q})
    return True


def get_mpris():
    last_file = CACHE_DIR / "last_track.json"
    last_track = read_json(last_file)
    raw = _gdbus_mpris("GetAll")
    if not raw:
        return {"playing": False, "last_track": last_track}

    status_m = re.search(r"'PlaybackStatus': <'([^']+)'>", raw)
    status = status_m.group(1) if status_m else "Stopped"
    title_m = re.search(r"'xesam:title': <'([^']+)'>", raw)
    artist_m = re.search(r"'xesam:artist': <\['([^']+)'", raw)
    art_m = re.search(r"'mpris:artUrl': <'([^']+)'>", raw)
    len_m = re.search(r"'mpris:length': <(?:uint64 |int64 )?(\d+)>", raw)
    pos_m = re.search(r"'Position': <(?:int64 |uint64 )?(\d+)>", raw)

    title = title_m.group(1) if title_m else ""
    artist = artist_m.group(1) if artist_m else ""
    art_path = _cache_art(art_m.group(1) if art_m else "")
    length_s = int(len_m.group(1)) / 1_000_000 if len_m else 0
    pos_s = int(pos_m.group(1)) / 1_000_000 if pos_m else 0

    if not title or status == "Stopped":
        return {"playing": False, "last_track": last_track}

    # Save last played track
    write_json(last_file, {
        "title": title,
        "artist": artist,
        "art_path": art_path,
        "query": f"{artist} {title}".strip(),
    })

    lyric_line, lyric_next = "", ""
    if artist and title:
        key = hashlib.md5(f"{artist}|{title}".lower().encode()).hexdigest()[:12]
        l_cache = CACHE_DIR / f"lyrics_{key}.json"
        l_data = read_json(l_cache)
        if l_data is None:
            l_data = {"synced": []}
            try:
                u = f"https://lrclib.net/api/get?{urllib.parse.urlencode({'track_name': title, 'artist_name': artist})}"
                with urllib.request.urlopen(urllib.request.Request(u, headers={"User-Agent": "ForestMint/1.0"}), timeout=2.5) as r:
                    p = json.loads(r.read().decode("utf-8"))
                if p.get("syncedLyrics"):
                    parsed = []
                    for ln in p["syncedLyrics"].splitlines():
                        m = re.match(r"\[(\d+):(\d+(?:\.\d+)?)\]\s*(.*)", ln.strip())
                        if m and m.group(3).strip():
                            parsed.append([int(m.group(1)) * 60 + float(m.group(2)), m.group(3).strip()])
                    l_data["synced"] = parsed
            except Exception:
                pass
            write_json(l_cache, l_data)
        synced = l_data.get("synced", [])
        idx = -1
        for i, (ts, _) in enumerate(synced):
            if ts <= pos_s + 0.3:
                idx = i
            else:
                break
        if idx >= 0:
            lyric_line = synced[idx][1]
            lyric_next = synced[idx + 1][1] if idx + 1 < len(synced) else ""

    return {
        "playing": True,
        "status": status,
        "title": title,
        "artist": artist,
        "art_path": art_path,
        "pos": round(pos_s),
        "len": round(length_s),
        "lyric": lyric_line,
        "lyric_next": lyric_next,
    }


def handle_todos(cfg, action, arg=None):
    t_path = Path(os.path.expanduser(cfg.get("todos_file", "~/.config/forest-mint/todos.json")))
    todos = read_json(t_path) or []
    if action == "toggle" and arg:
        for t in todos:
            if t["id"] == arg:
                t["done"] = not t.get("done", False)
        write_json(t_path, todos)
    elif action == "add" and arg:
        todos.append({"id": f"t{int(time.time()*1000)}", "text": arg.strip(), "done": False})
        write_json(t_path, todos)
    elif action == "delete" and arg:
        todos = [t for t in todos if t["id"] != arg]
        write_json(t_path, todos)
    return todos


def _freellm_headers(cfg, content_type="application/json"):
    key = (cfg.get("freellm_api_key") or os.environ.get("FREELLM_API_KEY") or "").strip()
    hdrs = {"User-Agent": "ForestMint/1.0"}
    if content_type:
        hdrs["Content-Type"] = content_type
    if key:
        hdrs["Authorization"] = f"Bearer {key}"
    return hdrs, key


def _speak_text(cfg, text: str) -> bool:
    if not text.strip():
        return False
    base = (cfg.get("freellm_url") or "http://127.0.0.1:3001").rstrip("/")
    hdrs, _ = _freellm_headers(cfg)
    payload = json.dumps({
        "model": "auto",
        "input": text[:1000],
        "voice": cfg.get("freellm_voice", "alloy"),
        "response_format": "mp3",
    }).encode("utf-8")
    raw_audio = CACHE_DIR / "tts_reply.audio"
    wav_audio = CACHE_DIR / "tts_reply.wav"
    try:
        req = urllib.request.Request(f"{base}/v1/audio/speech", data=payload, headers=hdrs, method="POST")
        with urllib.request.urlopen(req, timeout=20) as r:
            raw_audio.write_bytes(r.read())
        ffmpeg_bin = str(Path.home() / ".local" / "bin" / "ffmpeg")
        if not Path(ffmpeg_bin).exists():
            ffmpeg_bin = "ffmpeg"
        subprocess.run([ffmpeg_bin, "-y", "-i", str(raw_audio), str(wav_audio)], capture_output=True, timeout=10)
        if wav_audio.exists():
            subprocess.Popen(["paplay", str(wav_audio)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            return True
    except Exception:
        pass
    return False


def _record_auto_vad(out_wav: Path) -> bool:
    proc = subprocess.Popen(
        ["arecord", "-q", "-t", "raw", "-f", "S16_LE", "-r", "16000", "-c", "1"],
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
    )
    chunks = []
    chunk_bytes = 3200  # 100ms at 16kHz 16-bit mono
    heard_speech = False
    silent_chunks = 0
    max_chunks = 120  # 12s max
    wait_speech_chunks = 60  # 6s to start speaking
    try:
        for i in range(max_chunks):
            data = proc.stdout.read(chunk_bytes)
            if not data or len(data) < 2:
                break
            samples = struct.unpack(f"<{len(data)//2}h", data[: (len(data) // 2) * 2])
            rms = math.sqrt(sum(s * s for s in samples) / max(1, len(samples)))
            if rms > 420:
                heard_speech = True
                silent_chunks = 0
                chunks.append(data)
            else:
                if heard_speech:
                    chunks.append(data)
                    silent_chunks += 1
                    if silent_chunks >= 13:  # 1.3s of silence after speech
                        break
                elif i >= wait_speech_chunks:
                    break
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=1)
        except Exception:
            proc.kill()

    if not heard_speech or not chunks:
        return False
    with wave.open(str(out_wav), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(16000)
        wf.writeframes(b"".join(chunks))
    return True


def _launch_any_app(query: str) -> bool:
    q = (query or "").strip().lower()
    if not q:
        return False
    aliases = {
        "terminal": "gnome-terminal", "files": "nautilus", "file manager": "nautilus",
        "browser": "google-chrome", "chrome": "google-chrome", "firefox": "firefox",
        "settings": "gnome-control-center", "system monitor": "gnome-system-monitor",
        "monitor": "gnome-system-monitor", "code": "code", "vscode": "code",
        "thunderbird": "thunderbird", "mail": "thunderbird", "calculator": "gnome-calculator",
        "calendar": "gnome-calendar", "text editor": "gnome-text-editor", "spotify": "spotify",
    }
    if q in aliases:
        try:
            subprocess.Popen([aliases[q]], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            return True
        except Exception:
            pass

    # Scan .desktop files dynamically for any installed app (apt or snap)
    desktop_dirs = [
        Path("/usr/share/applications"),
        Path("/var/lib/snapd/desktop/applications"),
        Path.home() / ".local" / "share" / "applications",
    ]
    best_exec = None
    for ddir in desktop_dirs:
        if not ddir.exists():
            continue
        for df in ddir.glob("*.desktop"):
            try:
                txt = df.read_text(encoding="utf-8", errors="ignore")
                name_m = re.search(r"^Name=(.+)$", txt, re.M)
                exec_m = re.search(r"^Exec=(.+)$", txt, re.M)
                if not exec_m:
                    continue
                dname = (name_m.group(1) if name_m else df.stem).strip().lower()
                if q == dname or q in dname or q in df.stem.lower():
                    cmd_str = re.sub(r"\s+%[fFuUdDnNickvm]", "", exec_m.group(1)).strip()
                    best_exec = cmd_str
                    if q == dname or q == df.stem.lower():
                        break
            except Exception:
                continue
        if best_exec:
            break

    if best_exec:
        try:
            subprocess.Popen(best_exec, shell=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            return True
        except Exception:
            pass
    # Fallback: try direct binary name
    try:
        subprocess.Popen([q], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        return True
    except Exception:
        return False


def _execute_ai_action(cfg, act: dict):
    atype = (act.get("type") or "").strip()
    arg = (act.get("arg") or "").strip()
    refresh = []
    ui_action = ""
    extra = None
    if atype == "add_event" and arg:
        handle_agenda(cfg, "add", arg)
        refresh.append("agenda")
    elif atype == "delete_event" and arg:
        ag = handle_agenda(cfg, "list")
        for ev in ag.get("events", []):
            if arg.lower() in ev.get("summary", "").lower() and ev.get("id"):
                handle_agenda(cfg, "delete", ev["id"])
                break
        refresh.append("agenda")
    elif atype == "add_task" and arg:
        handle_todos(cfg, "add", arg)
        refresh.append("todos")
    elif atype == "toggle_task" and arg:
        t_path = Path(os.path.expanduser(cfg.get("todos_file", "~/.config/forest-mint/todos.json")))
        for t in read_json(t_path) or []:
            if arg.lower() in t.get("text", "").lower():
                handle_todos(cfg, "toggle", t["id"])
                break
        refresh.append("todos")
    elif atype == "delete_task" and arg:
        t_path = Path(os.path.expanduser(cfg.get("todos_file", "~/.config/forest-mint/todos.json")))
        for t in read_json(t_path) or []:
            if arg.lower() in t.get("text", "").lower():
                handle_todos(cfg, "delete", t["id"])
                break
        refresh.append("todos")
    elif atype == "play_song" and arg:
        play_song(arg)
        refresh.append("mpris")
    elif atype == "media_control":
        if arg == "Stop":
            pid_file = CACHE_DIR / "mpv_music.pid"
            if pid_file.exists():
                try:
                    os.kill(int(pid_file.read_text().strip()), 15)
                except Exception:
                    pass
        elif arg in ("PlayPause", "Next", "Previous"):
            _gdbus_mpris(arg, is_method=True)
        refresh.append("mpris")
    elif atype == "set_config" and "=" in arg:
        res = handle_config(cfg, "set", arg)
        if res.get("ok"):
            k = res.get("key")
            if k in ("city", "weather_unit"):
                refresh.append("weather")
            elif k == "github_username":
                refresh.append("github")
            elif k == "rss_url":
                refresh.append("rss")
    elif atype == "set_city" and arg:
        cfg_file = Path.home() / ".config" / "forest-mint" / "config.json"
        if cfg_file.exists():
            c = read_json(cfg_file) or {}
            c["city"] = arg
            write_json(cfg_file, c)
        refresh.append("weather")
    elif atype == "volume_set" and arg.isdigit():
        pct = max(0, min(100, int(arg)))
        subprocess.run(["wpctl", "set-volume", "@DEFAULT_AUDIO_SINK@", f"{pct}%"], timeout=1.5)
        refresh.append("control")
    elif atype == "brightness_set" and arg.isdigit():
        pct = max(2, min(100, int(arg)))
        try:
            for d in Path("/sys/class/backlight").iterdir():
                mx = int((d / "max_brightness").read_text().strip())
                target = max(1000, round(mx * (pct / 100.0)))
                subprocess.run([
                    "gdbus", "call", "--system", "--dest", "org.freedesktop.login1",
                    "--object-path", "/org/freedesktop/login1/session/auto",
                    "--method", "org.freedesktop.login1.Session.SetBrightness",
                    "backlight", d.name, str(target),
                ], capture_output=True, timeout=1.5)
                break
        except Exception:
            pass
        refresh.append("control")
    elif atype in ("wifi_toggle", "bt_toggle", "vol_up", "vol_down", "vol_mute", "bright_up", "bright_down"):
        handle_control(atype.replace("_", "-"))
        refresh.append("control")
    elif atype == "wifi_connect" and arg:
        handle_control("wifi-connect", arg)
        refresh.append("control")
    elif atype == "docker_action" and " " in arg:
        d_act, d_name = arg.split(" ", 1)
        if d_act in ("start", "stop", "restart"):
            handle_docker(d_act, d_name.strip())
            refresh.append("docker")
    elif atype == "smarthome_toggle" and arg:
        handle_smarthome(cfg, "toggle", arg)
        refresh.append("smarthome")
    elif atype == "alexa_announce" and arg:
        handle_smarthome(cfg, "alexa_tts", arg)
    elif atype == "open_app" and arg:
        _launch_any_app(arg)
    elif atype == "open_url" and arg:
        link = arg if arg.startswith(("http://", "https://")) else "https://" + arg
        subprocess.Popen(["xdg-open", link], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    elif atype == "open_terminal" and arg:
        workdir = arg if arg else os.environ.get("HOME", "/")
        for term in ("gnome-terminal", "konsole", "xfce4-terminal", "xterm"):
            found = subprocess.run(["which", term], capture_output=True).returncode == 0
            if found:
                args = [term, "-w", workdir] if term == "gnome-terminal" and workdir else [term]
                subprocess.Popen(args, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                break
        else:
            subprocess.Popen(["xterm"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    elif atype == "web_search" and arg:
        res = _web_search(arg)
        extra = "\n".join(
            f"{i+1}. {r['title']} — {r['url']}" for i, r in enumerate(res[:4])
        ) or "No results found."
    elif atype == "note" and arg:
        _notes_action(cfg, "add", arg)
        refresh.append("notes")
    elif atype == "list_notes":
        _notes_action(cfg, "list", arg)
        refresh.append("notes")
        p = Path(os.path.expanduser(cfg.get("notes_file", "~/.config/forest-mint/notes.json")))
        items = read_json(p) or []
        texts = [i["text"] for i in items][-8:]
        extra = "Saved notes: " + ("; ".join(texts) if texts else "(none)")
    elif atype == "delete_note" and arg:
        _notes_action(cfg, "delete", arg)
        refresh.append("notes")
    elif atype == "calc" and arg:
        val = _safe_calc(arg)
        extra = f"Result: {val}"
    elif atype == "timer" and arg:
        ui_action = f"timer:{arg}"
    elif atype == "settings_panel" and arg:
        subprocess.Popen(["gnome-control-center", arg.lower()], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    elif atype in ("power_action", "ui_action") and arg:
        ui_action = f"{atype}:{arg.lower()}"
    return refresh, ui_action, extra, extra


def _safe_calc(expr: str):
    """Evaluate a math expression safely (no imports, no attribute access)."""
    import ast
    import operator as op
    allowed = {
        ast.Add: op.add, ast.Sub: op.sub, ast.Mult: op.mul,
        ast.Div: op.truediv, ast.FloorDiv: op.floordiv,
        ast.Mod: op.mod, ast.Pow: op.pow, ast.USub: op.neg, ast.UAdd: op.pos,
    }
    node = ast.parse(expr, mode="eval")

    def ev(n):
        if isinstance(n, ast.Constant):
            return n.value
        if isinstance(n, ast.BinOp) and type(n.op) in allowed:
            return allowed[type(n.op)](ev(n.left), ev(n.right))
        if isinstance(n, ast.UnaryOp) and type(n.op) in allowed:
            return allowed[type(n.op)](ev(n.operand))
        raise ValueError("Unsupported expression")

    try:
        return ev(node.body)
    except ZeroDivisionError:
        return "divided by zero"
    except Exception:
        return f"could not evaluate '{expr}'"


def _notes_action(cfg, action, arg):
    """Store quick notes (keyword reminders, ideas, anything Moss is told to remember)."""
    p = Path(os.path.expanduser(cfg.get("notes_file", "~/.config/forest-mint/notes.json")))
    items = read_json(p) or []
    if action == "add" and arg:
        items.append({"id": int(time.time() * 1000), "text": arg})
        write_json(p, items)
    elif action == "delete":
        items = [i for i in items if arg.lower() not in i.get("text", "").lower()]
        write_json(p, items)
    return {"ok": True, "notes": [i["text"] for i in items][-6:]}


def _web_search(query: str, results=5):
    """DuckDuckGo lite search, no API key. Returns [{title, url, snippet}]."""
    import html as _html
    import re
    from urllib.parse import unquote
    url = "https://lite.duckduckgo.com/lite/?q=" + urllib.parse.quote_plus(query)
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (X11; Linux x86_64)"})
        with urllib.request.urlopen(req, timeout=10) as r:
            body = r.read().decode("utf-8", "replace")
    except Exception:
        return []
    out = []
    for m in list(re.finditer(
        r'<a[^>]*rel="nofollow"[^>]*href="([^"]+)"[^>]*>(.*?)</a>', body
    ))[:results]:
        link, title = m.group(1), _html.unescape(re.sub(r"<[^>]+>", "", m.group(2)))
        dm = re.search(r"uddg=([^&]+)", link)
        if dm:
            link = unquote(dm.group(1))
        elif link.startswith("//"):
            link = "https:" + link
        out.append({"title": title.strip(), "url": link, "snippet": ""})
    return out


def _build_desktop_context(cfg) -> str:
    w = get_weather(cfg)
    t = handle_todos(cfg, "list")
    a = handle_agenda(cfg, "list")
    m = get_mpris()
    dk = handle_docker("list")
    try:
        s = get_system()
    except Exception:
        s = {}
    try:
        c = handle_control("status")
    except Exception:
        c = {}
    pending = [x["text"] for x in t if not x.get("done")][:4]
    evts = [f"{e['time']} {e['summary']}" for e in a.get("events", [])][:4]
    unit = w.get("unit") or "C"
    w_str = f"{w.get('city')} {w.get('temp')}{unit} ({w.get('desc')})" if w.get("available") else "unavailable"
    m_str = f"{m.get('title')} by {m.get('artist')}" if m.get("playing") else "idle"
    d_str = f"{dk.get('running',0)}/{dk.get('total',0)} running" if dk.get("available") else "unavailable"
    bat = s.get("battery")
    bat_str = f"{bat}% {'charging' if s.get('ac_online') else 'on battery'}" if bat is not None else "unknown"
    sys_str = (
        f"CPU {s.get('cpu', 0)}% Mem {s.get('mem', 0)}% Disk {s.get('disk', 0)}% "
        f"Battery {bat_str} Vol {c.get('volume', '?')}%{' muted' if c.get('muted') else ''} "
        f"Brightness {c.get('brightness', '?')}%"
    )
    return (
        f"System: {sys_str} | Weather: {w_str} | Pending tasks: {pending} | "
        f"Agenda: {evts} | Music: {m_str} | Docker: {d_str}"
    )


MOSS_VALID_MOODS = {
    "calm", "happy", "love", "curious", "thinking",
    "worried", "cry", "sad", "sleep", "dance", "shy", "cheer", "berry",
}


def _moss_freellm_sense(cfg, base, event_arg=""):
    hdrs, key = _freellm_headers(cfg)
    if not key:
        return {"ok": False, "mood": "calm", "thought": ""}
    ctx = _build_desktop_context(cfg)
    sys_p = (
        "You are Moss, a tiny, cute, warm-hearted terracotta-and-mint forest spirit living on the user's Ubuntu desktop. "
        "Respond with ONLY valid JSON: {\"mood\":\"calm|happy|love|curious|thinking|worried|sleep|dance|shy|cheer\",\"thought\":\"2-6 cute words\"}. "
        "No markdown, no extra text. Match the moment naturally."
    )
    usr_p = f"Moment: {event_arg or 'idle'}. Desktop: [{ctx}]."
    payload = json.dumps({
        "model": cfg.get("freellm_model", "auto"),
        "messages": [{"role": "system", "content": sys_p}, {"role": "user", "content": usr_p}],
        "max_tokens": 60,
        "temperature": 0.85,
    }).encode("utf-8")
    try:
        req = urllib.request.Request(f"{base}/v1/chat/completions", data=payload, headers=hdrs, method="POST")
        with urllib.request.urlopen(req, timeout=10) as r:
            resp = json.loads(r.read().decode("utf-8"))
        raw = resp["choices"][0]["message"]["content"].strip()
        m = re.search(r"\{.*\}", raw, re.S)
        data = json.loads(m.group(0) if m else raw)
        mood = str(data.get("mood", "calm")).strip().lower()
        if mood not in MOSS_VALID_MOODS:
            mood = "calm"
        thought = re.sub(r"\s+", " ", str(data.get("thought", "")).strip())[:38]
        return {"ok": True, "mood": mood, "thought": thought}
    except Exception:
        return {"ok": False, "mood": "calm", "thought": ""}


def handle_ai(cfg, action="chat", arg="", speak=True):
    base = (cfg.get("freellm_url") or "http://127.0.0.1:3001").rstrip("/")
    mic_wav = CACHE_DIR / "mic.wav"
    last_reply_file = CACHE_DIR / "ai_last_reply.txt"
    hist_file = CACHE_DIR / "ai_history.json"

    if action == "moss-sense":
        return _moss_freellm_sense(cfg, base, arg)

    if action == "history":
        return {"ok": True, "history": read_json(hist_file) or []}

    if action == "clear":
        write_json(hist_file, [])
        last_reply_file.unlink(missing_ok=True)
        return {"ok": True, "history": []}

    if action == "replay":
        if last_reply_file.exists():
            txt = last_reply_file.read_text(encoding="utf-8").strip()
            ok = _speak_text(cfg, txt)
            return {"ok": ok, "reply": txt}
        return {"ok": False, "error": "No previous reply to replay"}

    if action == "mic-auto":
        if not _record_auto_vad(mic_wav):
            return {"ok": False, "error": "No speech detected"}
        hdrs, key = _freellm_headers(cfg, content_type=None)
        if not key:
            return {"ok": False, "error": "Set freellm_api_key in ~/.config/forest-mint/config.json"}
        boundary = f"----ForestMint{int(time.time()*1000)}"
        audio_bytes = mic_wav.read_bytes()
        body = (
            f"--{boundary}\r\n"
            'Content-Disposition: form-data; name="model"\r\n\r\nauto\r\n'
            f"--{boundary}\r\n"
            'Content-Disposition: form-data; name="file"; filename="mic.wav"\r\n'
            "Content-Type: audio/wav\r\n\r\n"
        ).encode("utf-8") + audio_bytes + f"\r\n--{boundary}--\r\n".encode("utf-8")
        hdrs["Content-Type"] = f"multipart/form-data; boundary={boundary}"
        try:
            req = urllib.request.Request(f"{base}/v1/audio/transcriptions", data=body, headers=hdrs, method="POST")
            with urllib.request.urlopen(req, timeout=20) as r:
                tr = json.loads(r.read().decode("utf-8"))
            arg = (tr.get("text") or "").strip()
            if not arg:
                return {"ok": False, "error": "Could not transcribe audio"}
        except Exception as e:
            return {"ok": False, "error": f"STT error: {e}"}

    prompt = arg.strip()
    if not prompt:
        return {"ok": False, "error": "Empty prompt"}
    hdrs, key = _freellm_headers(cfg)
    if not key:
        return {"ok": False, "prompt": prompt, "error": "Set freellm_api_key in ~/.config/forest-mint/config.json"}

    ctx = _build_desktop_context(cfg)
    history = (read_json(hist_file) or [])[-12:]

    sys_prompt = (
        "You are Moss, a warm, cute, helpful little forest-mint spirit and full Ubuntu desktop voice & control assistant. "
        "Keep replies brief (1-2 sentences), natural, and expressive. "
        f"Live desktop state: [{ctx}]. "
        "Answer status questions (CPU, memory, battery, volume, brightness, weather, music) from the Live desktop state. "
        "Include one emotion tag [[MOOD:happy|love|curious|thinking|worried|cry|dance|sleep|berry|cheer|shy]] to match your feeling. "
        "If the user asks Moss to feel or act an emotion (e.g., cry, dance, sleep, think, love), ALWAYS include that [[MOOD:...]] tag. "
        "To perform an action, append ONE tag at the very end: "
        '[[ACTION:{"type":"open_app","arg":"app name"}]], '
        '[[ACTION:{"type":"settings_panel","arg":"wifi|bluetooth|sound|display|power|network|keyboard|privacy"}]], '
        '[[ACTION:{"type":"ui_action","arg":"overview|app_drawer|show_desktop|workspace:1..4"}]], '
        '[[ACTION:{"type":"power_action","arg":"lock|logout|suspend|reboot|poweroff"}]], '
        '[[ACTION:{"type":"volume_set","arg":"0..100"}]], '
        '[[ACTION:{"type":"brightness_set","arg":"5..100"}]], '
        '[[ACTION:{"type":"wifi_connect","arg":"SSID"}]], '
        '[[ACTION:{"type":"wifi_toggle|bt_toggle|vol_up|vol_down|vol_mute|bright_up|bright_down","arg":""}]], '
        '[[ACTION:{"type":"add_event","arg":"HH:MM Title"}]], '
        '[[ACTION:{"type":"delete_event","arg":"keyword"}]], '
        '[[ACTION:{"type":"add_task","arg":"Task text"}]], '
        '[[ACTION:{"type":"toggle_task","arg":"keyword"}]], '
        '[[ACTION:{"type":"delete_task","arg":"keyword"}]], '
        '[[ACTION:{"type":"play_song","arg":"song or artist"}]], '
        '[[ACTION:{"type":"media_control","arg":"PlayPause|Next|Previous|Stop"}]], '
        '[[ACTION:{"type":"set_city","arg":"CityName"}]], '
        '[[ACTION:{"type":"set_config","arg":"key=value"}]] (use for other settings: weather_unit=celsius|fahrenheit, clock_24h=true|false, moss_enabled=true|false, moss_keep_running_on_lock=true|false, github_username, rss_url, rss_source_label, rail_label; NEVER for freellm_api_key or ha_token), '
        '[[ACTION:{"type":"docker_action","arg":"start|stop|restart container_name"}]], '
        '[[ACTION:{"type":"smarthome_toggle","arg":"entity_id"}]], '
        '[[ACTION:{"type":"alexa_announce","arg":"message to speak on Echo Dot"}]], '
        '[[ACTION:{"type":"web_search","arg":"search query"}]] (DuckDuckGo web search; the results are included in the reply automatically), '
        '[[ACTION:{"type":"note","arg":"text to remember"}]] (store a quick note on this desktop), '
        '[[ACTION:{"type":"list_notes","arg":""}]] (list saved notes; the result is included in the reply automatically), '
        '[[ACTION:{"type":"delete_note","arg":"keyword"}]], '
        '[[ACTION:{"type":"calc","arg":"math expression like 12*7+3"}]] (the result is included in the reply automatically), '
        '[[ACTION:{"type":"timer","arg":"seconds message"}]] (set a desktop reminder, e.g. "90 pasta ready"), '
        '[[ACTION:{"type":"open_url","arg":"url"}]] (open a link in the browser, e.g. the top web_search result), '
        '[[ACTION:{"type":"open_terminal","arg":"working directory or empty"}]] (open a terminal). '
        "Only include [[ACTION:...]] when the user asks to perform an action. "
        "When you use set_city or set_config, confirm the change in your reply, e.g. 'Done, city is now Delhi.'"
    )
    messages = [{"role": "system", "content": sys_prompt}, *history, {"role": "user", "content": prompt}]
    payload = json.dumps({
        "model": cfg.get("freellm_model", "auto"),
        "messages": messages,
    }).encode("utf-8")
    try:
        req = urllib.request.Request(f"{base}/v1/chat/completions", data=payload, headers=hdrs, method="POST")
        with urllib.request.urlopen(req, timeout=25) as r:
            resp = json.loads(r.read().decode("utf-8"))
        raw_reply = resp["choices"][0]["message"]["content"].strip()
        refresh = []
        ui_action = ""
        m = re.search(r"\[\[ACTION:(\{.*?\})\]\]", raw_reply, re.S)
        extra = None
        if m:
            try:
                refresh, ui_action, extra = _execute_ai_action(cfg, json.loads(m.group(1)))
            except Exception:
                pass
            raw_reply = raw_reply[: m.start()].strip()
        if extra:
            try:
                follow = json.dumps({
                    "model": cfg.get("freellm_model", "auto"),
                    "messages": [
                        {"role": "system", "content": "You are Moss. Answer in 1-2 sentences using ONLY these tool results:"},
                        {"role": "user", "content": f"Results:\n{extra}\nOriginal request: {prompt}"},
                    ],
                }).encode("utf-8")
                req2 = urllib.request.Request(f"{base}/v1/chat/completions", data=follow, headers=hdrs, method="POST")
                with urllib.request.urlopen(req2, timeout=25) as r:
                    resp2 = json.loads(r.read().decode("utf-8"))
                follow_reply = resp2["choices"][0]["message"]["content"].strip()
                fm = re.search(r"\[\[MOOD:([a-zA-Z]+)\]\]", follow_reply)
                if fm:
                    follow_reply = (follow_reply[: fm.start()] + follow_reply[fm.end():]).strip()
                raw_reply = follow_reply
            except Exception:
                raw_reply = (raw_reply + " " if raw_reply else "") + extra
        mood = "cheer"
        mm = re.search(r"\[\[MOOD:([a-zA-Z]+)\]\]", raw_reply)
        if mm:
            cand = mm.group(1).strip().lower()
            if cand in MOSS_VALID_MOODS:
                mood = cand
            raw_reply = (raw_reply[:mm.start()] + raw_reply[mm.end():]).strip()
        history.extend([{"role": "user", "content": prompt}, {"role": "assistant", "content": raw_reply}])
        write_json(hist_file, history[-12:])
        last_reply_file.write_text(raw_reply, encoding="utf-8")
        spoke = _speak_text(cfg, raw_reply) if speak else False
        return {"ok": True, "prompt": prompt, "reply": raw_reply, "mood": mood, "spoke": spoke, "refresh": refresh, "ui_action": ui_action, "history": history[-12:]}
    except Exception as e:
        return {"ok": False, "prompt": prompt, "error": f"FreeLLM error: {e}"}


def _check_router():
    gw = "192.168.31.1"
    try:
        r = subprocess.run(["ip", "route"], capture_output=True, text=True, timeout=1.5)
        m = re.search(r"default via (\S+)", r.stdout)
        if m:
            gw = m.group(1)
    except Exception:
        pass
    online, lat = False, None
    try:
        p = subprocess.run(["ping", "-c", "1", "-W", "1", gw], capture_output=True, text=True, timeout=2.0)
        online = p.returncode == 0
        mt = re.search(r"time=([\d.]+)\s*ms", p.stdout)
        if mt:
            lat = float(mt.group(1))
    except Exception:
        pass
    return {"name": "Jio AirFiber", "ip": gw, "online": online, "latency_ms": lat, "url": f"https://{gw}/"}


def _bt_speaker_status(mac="D5:1A:86:26:88:23", name="Aavante Bar 1190", ha_entity="switch.aavante_bar_1190"):
    connected = False
    try:
        info = subprocess.run(["bluetoothctl", "info", mac], capture_output=True, text=True, timeout=1.5).stdout
        connected = "Connected: yes" in info
    except Exception:
        pass
    sink_name = f"bluez_output.{mac.replace(':', '_')}.1"
    is_default = False
    vol, muted = None, False
    try:
        cur_def = subprocess.run(["pactl", "get-default-sink"], capture_output=True, text=True, timeout=1.5).stdout.strip()
        is_default = sink_name in cur_def
        if connected:
            if is_default:
                v_out = subprocess.run(["wpctl", "get-volume", "@DEFAULT_AUDIO_SINK@"], capture_output=True, text=True, timeout=1.5).stdout
                m = re.search(r"Volume:\s*([\d.]+)", v_out)
                if m:
                    vol = round(float(m.group(1)) * 100)
                muted = "[MUTED]" in v_out
            else:
                v_out = subprocess.run(["pactl", "get-sink-volume", sink_name], capture_output=True, text=True, timeout=1.5).stdout
                m = re.search(r"(\d+)%", v_out)
                if m:
                    vol = int(m.group(1))
                m_out = subprocess.run(["pactl", "get-sink-mute", sink_name], capture_output=True, text=True, timeout=1.5).stdout
                muted = "yes" in m_out.lower()
    except Exception:
        pass
    return {
        "name": name,
        "mac": mac,
        "connected": connected,
        "is_default_sink": is_default,
        "sink": sink_name,
        "volume": vol,
        "muted": muted,
        "ha_entity": ha_entity,
    }


def _matter_hub_status(cfg):
    url = (cfg.get("matter_hub_url") or "http://127.0.0.1:8482").rstrip("/")
    try:
        with urllib.request.urlopen(urllib.request.Request(f"{url}/api/matter/bridges"), timeout=1.5) as r:
            bridges = json.loads(r.read().decode("utf-8"))
        if not bridges:
            return {"reachable": True, "url": url, "name": "Matter Bridge", "status": "no_bridges", "commissioned": False, "devices": 0, "fabrics": []}
        b = bridges[0]
        comm = b.get("commissioning", {})
        fabrics = [f.get("label") for f in comm.get("fabrics", []) if f.get("label")]
        return {
            "reachable": True,
            "url": url,
            "name": b.get("name") or "Matter Bridge",
            "status": b.get("status") or "unknown",
            "commissioned": bool(comm.get("isCommissioned")),
            "devices": int(b.get("deviceCount") or 0),
            "fabrics": fabrics,
            "code": comm.get("manualPairingCode") or "",
        }
    except Exception:
        return {"reachable": False, "url": url, "name": "Matter Bridge", "status": "offline", "commissioned": False, "devices": 0, "fabrics": []}


def _ha_post(base, hdrs, path, payload, timeout=4.0):
    req = urllib.request.Request(f"{base}{path}", data=json.dumps(payload).encode("utf-8"), headers=hdrs, method="POST")
    return urllib.request.urlopen(req, timeout=timeout).read()


def handle_smarthome(cfg, action="status", arg=""):
    base = (cfg.get("ha_url") or "http://127.0.0.1:8123").rstrip("/")
    token = (cfg.get("ha_token") or os.environ.get("HA_TOKEN") or "").strip()
    mac = cfg.get("bt_speaker_mac") or "D5:1A:86:26:88:23"
    bt_name = cfg.get("bt_speaker_name") or "Aavante Bar 1190"
    router = _check_router()
    matter = _matter_hub_status(cfg)

    if action == "bt_cmd" and arg:
        sink_name = f"bluez_output.{mac.replace(':', '_')}.1"
        try:
            st_now = _bt_speaker_status(mac, bt_name)
            if arg == "toggle":
                arg = "disconnect" if st_now["connected"] else "connect"
            if arg == "connect":
                subprocess.run(["bluetoothctl", "connect", mac], capture_output=True, timeout=8.0)
                time.sleep(1.0)
                sinks = subprocess.run(["pactl", "list", "sinks", "short"], capture_output=True, text=True, timeout=2.0).stdout
                if sink_name in sinks:
                    subprocess.run(["pactl", "set-default-sink", sink_name], capture_output=True, timeout=2.0)
            elif arg == "disconnect":
                subprocess.run(["bluetoothctl", "disconnect", mac], capture_output=True, timeout=5.0)
            elif arg == "set_output":
                subprocess.run(["pactl", "set-default-sink", sink_name], capture_output=True, timeout=2.0)
            elif arg == "vol_up":
                subprocess.run(["wpctl", "set-volume", "-l", "1.0", "@DEFAULT_AUDIO_SINK@", "5%+"], capture_output=True, timeout=1.5)
            elif arg == "vol_down":
                subprocess.run(["wpctl", "set-volume", "@DEFAULT_AUDIO_SINK@", "5%-"], capture_output=True, timeout=1.5)
            elif arg == "mute":
                subprocess.run(["wpctl", "set-mute", "@DEFAULT_AUDIO_SINK@", "toggle"], capture_output=True, timeout=1.5)
        except Exception:
            pass

    bluetooth = _bt_speaker_status(mac, bt_name)

    # Quick reachability check
    reachable = False
    try:
        with urllib.request.urlopen(urllib.request.Request(f"{base}/", method="HEAD"), timeout=2.0) as r:
            reachable = r.status < 500
    except Exception:
        try:
            with urllib.request.urlopen(urllib.request.Request(f"{base}/"), timeout=2.0) as r:
                reachable = r.status < 500
        except Exception:
            reachable = False

    if not reachable:
        return {"reachable": False, "reason": "Home Assistant not reachable on :8123", "router": router, "bluetooth": bluetooth, "tv": None, "has_alexa": False, "entities": []}
    if not token:
        return {"reachable": True, "auth": False, "reason": "Set ha_token in ~/.config/forest-mint/config.json", "router": router, "bluetooth": bluetooth, "tv": None, "has_alexa": False, "entities": []}

    hdrs = {"Authorization": f"Bearer {token}", "Content-Type": "application/json", "User-Agent": "ForestMint/1.0"}
    if action == "bt_cmd" and arg in ("connect", "disconnect", "toggle"):
        try:
            _ha_post(base, hdrs, "/api/services/homeassistant/update_entity", {"entity_id": "switch.aavante_bar_1190"}, timeout=3.0)
        except Exception:
            pass
    elif action == "tv_cmd" and arg:
        cmd_map = {
            "up": "DPAD_UP", "down": "DPAD_DOWN", "left": "DPAD_LEFT", "right": "DPAD_RIGHT",
            "ok": "DPAD_CENTER", "back": "BACK", "home": "HOME", "menu": "MENU",
            "vol_up": "VOLUME_UP", "vol_down": "VOLUME_DOWN", "mute": "MUTE",
            "play_pause": "MEDIA_PLAY_PAUSE", "power": "POWER",
        }
        try:
            if arg == "power":
                _ha_post(base, hdrs, "/api/services/media_player/toggle", {"entity_id": "media_player.living_room_family_room_tv"})
            elif arg in cmd_map:
                _ha_post(base, hdrs, "/api/services/remote/send_command", {
                    "entity_id": "remote.living_room_family_room_tv",
                    "command": cmd_map[arg],
                })
        except Exception:
            pass
    elif action == "alexa_tts" and arg:
        try:
            with urllib.request.urlopen(urllib.request.Request(f"{base}/api/states", headers=hdrs), timeout=4.0) as r:
                st_list = json.loads(r.read().decode("utf-8"))
            targets = [
                s["entity_id"] for s in st_list
                if s["entity_id"].startswith("media_player.") and (
                    "echo" in s["entity_id"].lower() or "alexa" in s["entity_id"].lower()
                    or "echo" in (s.get("attributes", {}).get("friendly_name", "").lower())
                )
            ]
            _ha_post(base, hdrs, "/api/services/notify/alexa_media", {"message": arg, "target": targets or ["media_player.echo_dot"], "data": {"type": "tts"}})
        except Exception:
            pass
    elif action == "toggle" and arg:
        domain = arg.split(".", 1)[0]
        svc = "toggle" if domain in ("light", "switch", "fan", "media_player", "remote", "climate") else "turn_on"
        if domain == "scene":
            svc = "turn_on"
        try:
            _ha_post(base, hdrs, f"/api/services/{domain}/{svc}", {"entity_id": arg})
        except Exception:
            pass

    try:
        req = urllib.request.Request(f"{base}/api/states", headers=hdrs)
        with urllib.request.urlopen(req, timeout=4.0) as r:
            states = json.loads(r.read().decode("utf-8"))

        tv_remote = next((s for s in states if s.get("entity_id") == "remote.living_room_family_room_tv"), None)
        tv_player = next((s for s in states if s.get("entity_id") == "media_player.living_room_family_room_tv"), None)
        tv_cast = next((s for s in states if s.get("entity_id") == "media_player.family_room_tv"), None)
        tv = None
        if tv_remote or tv_player or tv_cast:
            ref = tv_player or tv_cast or tv_remote
            attrs = ref.get("attributes", {})
            cast_attrs = (tv_cast or {}).get("attributes", {})
            app = cast_attrs.get("app_name") or attrs.get("app_name") or ""
            if app.startswith("com.google.android."):
                app = app.split(".")[-1].capitalize()
            vol_lvl = attrs.get("volume_level") if attrs.get("volume_level") is not None else cast_attrs.get("volume_level")
            tv = {
                "name": attrs.get("friendly_name") or "Family Room TV",
                "state": (tv_cast or ref).get("state") if (tv_cast and tv_cast.get("state") == "playing") else ref.get("state", "unknown"),
                "app": app,
                "volume": round(float(vol_lvl) * 100) if vol_lvl is not None else None,
                "muted": bool(attrs.get("is_volume_muted", False)),
            }

        has_alexa = any(
            s.get("entity_id", "").startswith("media_player.") and (
                "echo" in s.get("entity_id", "").lower() or "alexa" in s.get("entity_id", "").lower()
            )
            for s in states
        )

        skip_ids = {
            "remote.living_room_family_room_tv",
            "media_player.living_room_family_room_tv",
            "media_player.family_room_tv",
            "switch.aavante_bar_1190",
        }
        allowed = ("light", "switch", "media_player", "remote", "climate", "fan", "scene")
        entities = []
        for s in states:
            eid = s.get("entity_id", "")
            if eid in skip_ids:
                continue
            dom = eid.split(".", 1)[0]
            if dom in allowed:
                entities.append({
                    "id": eid,
                    "name": s.get("attributes", {}).get("friendly_name") or eid,
                    "state": s.get("state", "unknown"),
                    "domain": dom,
                })
        return {
            "reachable": True,
            "auth": True,
            "router": router,
            "bluetooth": bluetooth,
            "tv": tv,
            "matter": matter,
            "has_alexa": has_alexa,
            "entities": entities[:6],
        }
    except Exception as e:
        return {"reachable": True, "auth": False, "reason": f"API error: {e}", "router": router, "bluetooth": bluetooth, "tv": None, "has_alexa": False, "entities": []}


def handle_docker(action="list", name=""):
    try:
        if action in ("start", "stop", "restart") and name:
            subprocess.run(["docker", action, name], capture_output=True, timeout=15)
        res = subprocess.run(
            ["docker", "ps", "-a", "--format", "{{.Names}}|{{.State}}|{{.Status}}"],
            capture_output=True,
            text=True,
            timeout=3,
        )
        if res.returncode != 0:
            return {"available": False, "reason": "Docker daemon unavailable"}
        containers = []
        running = 0
        for line in res.stdout.strip().splitlines():
            parts = line.split("|", 2)
            if len(parts) == 3:
                cname, state, status = parts
                if state == "running":
                    running += 1
                containers.append({"name": cname, "state": state, "status": status})
        containers.sort(key=lambda c: (0 if c["state"] == "running" else 1, c["name"]))
        return {
            "available": True,
            "running": running,
            "total": len(containers),
            "containers": containers,
        }
    except Exception:
        return {"available": False, "reason": "Docker not installed or inaccessible"}


def _read_brightness() -> int:
    try:
        for d in Path("/sys/class/backlight").iterdir():
            cur = int((d / "brightness").read_text().strip())
            mx = int((d / "max_brightness").read_text().strip())
            return max(1, min(100, round(100 * cur / max(1, mx))))
    except Exception:
        pass
    return 70


def handle_control(action: str, arg: str = ""):
    if action == "vol-up":
        subprocess.run(["wpctl", "set-volume", "-l", "1.0", "@DEFAULT_AUDIO_SINK@", "5%+"], timeout=1.5)
    elif action == "vol-down":
        subprocess.run(["wpctl", "set-volume", "@DEFAULT_AUDIO_SINK@", "5%-"], timeout=1.5)
    elif action == "vol-mute":
        subprocess.run(["wpctl", "set-mute", "@DEFAULT_AUDIO_SINK@", "toggle"], timeout=1.5)
    elif action == "wifi-toggle":
        cur = subprocess.run(["nmcli", "radio", "wifi"], capture_output=True, text=True, timeout=1.5).stdout.strip()
        subprocess.run(["nmcli", "radio", "wifi", "off" if cur == "enabled" else "on"], timeout=2.0)
    elif action == "wifi-connect" and arg:
        subprocess.run(["nmcli", "dev", "wifi", "connect", arg], capture_output=True, timeout=10.0)
    elif action == "wifi-list":
        wifi_on = subprocess.run(["nmcli", "radio", "wifi"], capture_output=True, text=True, timeout=1.5).stdout.strip() == "enabled"
        nets = []
        if wifi_on:
            out = subprocess.run(
                ["nmcli", "-t", "-f", "IN-USE,SSID,SIGNAL", "dev", "wifi", "list"],
                capture_output=True, text=True, timeout=4.0,
            ).stdout
            seen = set()
            for ln in out.splitlines():
                parts = ln.split(":")
                if len(parts) >= 3 and parts[1] and parts[1] not in seen:
                    seen.add(parts[1])
                    nets.append({"in_use": parts[0] == "*", "ssid": parts[1], "signal": parts[2]})
        return {"wifi": wifi_on, "networks": nets[:6]}
    elif action == "bt-toggle":
        cur = subprocess.run(["bluetoothctl", "show"], capture_output=True, text=True, timeout=1.5).stdout
        powered = "Powered: yes" in cur
        subprocess.run(["bluetoothctl", "power", "off" if powered else "on"], timeout=2.0)
    elif action in ("bright-up", "bright-down"):
        try:
            for d in Path("/sys/class/backlight").iterdir():
                cur = int((d / "brightness").read_text().strip())
                mx = int((d / "max_brightness").read_text().strip())
                step = max(1000, round(mx * 0.05))
                target = max(1000, min(mx, cur + step if action == "bright-up" else cur - step))
                subprocess.run(
                    [
                        "gdbus", "call", "--system",
                        "--dest", "org.freedesktop.login1",
                        "--object-path", "/org/freedesktop/login1/session/auto",
                        "--method", "org.freedesktop.login1.Session.SetBrightness",
                        "backlight", d.name, str(target),
                    ],
                    capture_output=True, timeout=1.5,
                )
                break
        except Exception:
            pass

    # Read current status
    vol, muted = 50, False
    try:
        v_out = subprocess.run(["wpctl", "get-volume", "@DEFAULT_AUDIO_SINK@"], capture_output=True, text=True, timeout=1.5).stdout
        m = re.search(r"Volume:\s*([\d.]+)", v_out)
        if m:
            vol = round(float(m.group(1)) * 100)
        muted = "[MUTED]" in v_out
    except Exception:
        pass

    wifi = subprocess.run(["nmcli", "radio", "wifi"], capture_output=True, text=True, timeout=1.5).stdout.strip() == "enabled"
    bt = "Powered: yes" in subprocess.run(["bluetoothctl", "show"], capture_output=True, text=True, timeout=1.5).stdout
    return {"volume": vol, "muted": muted, "wifi": wifi, "bt": bt, "brightness": _read_brightness()}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("cmd", choices=["weather", "system", "agenda", "github", "rss", "mpris", "mpris-action", "todos", "control", "docker", "smarthome", "ai", "config", "live", "all"])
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
        else:
            _gdbus_mpris(args.action, is_method=True)
        print(json.dumps({"ok": True}))
    elif args.cmd == "todos":
        print(json.dumps(handle_todos(cfg, args.action, args.arg), ensure_ascii=False))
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
