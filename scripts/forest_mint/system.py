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

from .config import CACHE_DIR, is_fresh, read_json, write_json

def _conv_temp(celsius, imperial):
    """Convert a Celsius value to the configured display unit (rounded)."""
    if celsius is None:
        return None
    return round(celsius * 9 / 5 + 32) if imperial else round(celsius)


def get_weather(cfg, force=False):
    city = (cfg.get("city") or "").strip()
    if not city:
        try:
            req = urllib.request.Request("https://ipapi.co/json/", headers={"User-Agent": "forest-mint-theme"})
            with urllib.request.urlopen(req, timeout=1.5) as resp:
                geo = json.loads(resp.read().decode("utf-8"))
            city = (geo.get("city") or "").strip() if isinstance(geo, dict) else ""
        except Exception:
            city = ""
        if not city:
            city = "Pune"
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
            "&current=temperature_2m,relative_humidity_2m,apparent_temperature,wind_speed_10m,weather_code,is_day"
            f"&daily=temperature_2m_max,temperature_2m_min,weather_code&timezone=auto&forecast_days=3"
            f"{'&wind_speed_unit=mph' if imperial else ''}"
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
        mins = daily.get("temperature_2m_min") or []
        for idx, d_str in enumerate(daily["time"][:3]):
            dt = datetime.strptime(d_str, "%Y-%m-%d")
            lbl = "TODAY" if idx == 0 else DAYS_EN[dt.weekday()]
            entry = {"day": lbl, "temp": _conv_temp(daily["temperature_2m_max"][idx], imperial)}
            if idx < len(mins) and mins[idx] is not None:
                entry["min"] = _conv_temp(mins[idx], imperial)
            forecast.append(entry)
        out = {
            "available": True,
            "city": results[0].get("name", city),
            "unit": "F" if imperial else "C",
            "temp": _conv_temp(cur["temperature_2m"], imperial),
            "apparent": _conv_temp(cur["apparent_temperature"], imperial),
            "humidity": round(cur["relative_humidity_2m"]),
            "wind": round(cur.get("wind_speed_10m") or 0),
            "wind_unit": "mph" if imperial else "km/h",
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

    gpu_pct = _read_gpu_pct()
    temp_c = _read_cpu_temp()
    uptime_str = _read_uptime()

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
        "gpu": gpu_pct,
        "temp_c": temp_c,
        "uptime": uptime_str,
    }


def _read_cpu_temp():
    """Return CPU package temperature in Celsius from sysfs thermal zones, or None."""
    zones = sorted(Path("/sys/class/thermal").glob("thermal_zone*"))
    preferred = ("x86_pkg_temp", "k10temp", "Tctl", "acpitz")
    fallback = None
    for z in zones:
        try:
            t_file = z / "temp"
            if not t_file.exists():
                continue
            val = int(t_file.read_text(encoding="utf-8").strip())
            c = round(val / 1000.0) if val > 200 else round(val)
            if not (10 <= c <= 115):
                continue
            ztype = (z / "type").read_text(encoding="utf-8").strip() if (z / "type").exists() else ""
            if any(p in ztype for p in preferred):
                return c
            if fallback is None:
                fallback = c
        except Exception:
            pass
    return fallback


def _read_uptime():
    """Return human-readable system uptime from /proc/uptime."""
    try:
        secs = int(float(Path("/proc/uptime").read_text(encoding="utf-8").split()[0]))
        mins = secs // 60
        hrs, rem_m = divmod(mins, 60)
        days, rem_h = divmod(hrs, 24)
        if days > 0:
            return f"{days}d {rem_h}h"
        if hrs > 0:
            return f"{hrs}h {rem_m}m"
        return f"{rem_m}m"
    except Exception:
        return ""


def _read_gpu_pct():
    """Return GPU utilization % (0-100) from sysfs or nvidia-smi, or None."""
    for p in sorted(Path("/sys/class/drm").glob("card*/device/gpu_busy_percent")):
        try:
            return max(0, min(100, int(p.read_text(encoding="utf-8").strip())))
        except Exception:
            pass
    try:
        res = subprocess.run(
            ["nvidia-smi", "--query-gpu=utilization.gpu", "--format=csv,noheader,nounits"],
            capture_output=True, text=True, timeout=0.8,
        )
        if res.returncode == 0 and res.stdout.strip():
            return max(0, min(100, int(float(res.stdout.strip().splitlines()[0]))))
    except Exception:
        pass
    return None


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

    from datetime import timedelta
    today_dt = datetime.now().date()
    try:
        lookahead_days = max(1, min(7, int(cfg.get("agenda_days") or 1)))
    except Exception:
        lookahead_days = 1
    end_dt = today_dt + timedelta(days=lookahead_days - 1)

    now_str = datetime.now().strftime("%Y%m%dT%H%M%S")
    events = []
    cur = {}
    for raw in raw_text.splitlines():
        line = raw.strip()
        if line == "BEGIN:VEVENT":
            cur = {}
        elif line == "END:VEVENT":
            if cur.get("summary") and cur.get("time"):
                ev_dt = cur.pop("_date", None)
                if lookahead_days > 1 and ev_dt is not None and not (today_dt <= ev_dt <= end_dt):
                    continue
                cur["past"] = cur.get("sort", "") < now_str
                events.append(cur)
        elif line.startswith("UID:"):
            cur["id"] = line.split(":", 1)[1].strip()
        elif line.startswith("DTSTART"):
            val = line.split(":", 1)[-1]
            m = re.search(r"T(\d{2})(\d{2})", val)
            t_disp = f"{m.group(1)}:{m.group(2)}" if m else "All day"
            dm = re.match(r"^(\d{4})(\d{2})(\d{2})", val)
            if dm:
                try:
                    ev_d = datetime(int(dm.group(1)), int(dm.group(2)), int(dm.group(3))).date()
                    cur["_date"] = ev_d
                    if lookahead_days > 1 and ev_d > today_dt:
                        t_disp = f"{ev_d.strftime('%a')} {t_disp}"
                except Exception:
                    pass
            cur["time"] = t_disp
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


def _fetch_single_rss(url, source, ttl):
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
                items.append({"time": t_str, "title": title, "url": link, "feed": source})
        out = {"available": True, "source": source, "items": items[:4], "more": max(0, len(items) - 4)}
        write_json(cache_file, out)
        return out
    except Exception:
        cached = read_json(cache_file)
        if cached:
            cached["stale"] = True
            return cached
        return {"available": False, "source": source, "items": []}


def get_rss(cfg):
    ttl = cfg.get("refresh_intervals", {}).get("rss_sec", 1800)
    feeds = cfg.get("rss_feeds") if isinstance(cfg.get("rss_feeds"), list) else []
    valid_feeds = [
        {"url": str(f.get("url") or "").strip(), "label": str(f.get("label") or "RSS").strip()}
        for f in feeds if isinstance(f, dict) and str(f.get("url") or "").strip()
    ]
    if not valid_feeds:
        url = (cfg.get("rss_url") or "").strip()
        source = cfg.get("rss_source_label") or "RSS"
        if not url:
            return {"available": False, "source": source, "items": []}
        return _fetch_single_rss(url, source, ttl)

    if len(valid_feeds) == 1:
        return _fetch_single_rss(valid_feeds[0]["url"], valid_feeds[0]["label"], ttl)

    merged = []
    sources = []
    any_ok = False
    for f in valid_feeds[:4]:
        res = _fetch_single_rss(f["url"], f["label"], ttl)
        if res.get("available"):
            any_ok = True
            sources.append(f["label"])
            for it in res.get("items", []):
                merged.append({**it, "title": f"[{f['label']}] {it.get('title', '')}"})
    label = " • ".join(sources) if sources else "RSS"
    return {"available": any_ok, "source": label, "items": merged[:4], "more": max(0, len(merged) - 4)}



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
    elif action == "pin" and arg:
        for t in todos:
            if t["id"] == arg:
                t["pinned"] = not t.get("pinned", False)
        todos.sort(key=lambda t: (1 if t.get("done") else 0, 0 if t.get("pinned") else 1))
        write_json(t_path, todos)
    elif action == "clear_done":
        todos = [t for t in todos if not t.get("done", False)]
        write_json(t_path, todos)
    return todos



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


def handle_notes(cfg, action="list", arg=""):
    p = Path(os.path.expanduser(cfg.get("notes_file", "~/.config/forest-mint/notes.json")))
    items = read_json(p) or []
    if action == "add" and arg and arg.strip():
        text = arg.strip()
        items.insert(0, {"id": str(int(time.time() * 1000)), "text": text, "at": datetime.now().strftime("%b %d %H:%M")})
        items = items[:20]
        write_json(p, items)
    elif action == "delete" and arg:
        items = [it for it in items if str(it.get("id")) != str(arg)]
        write_json(p, items)
    return items


def get_wallpaper_colors():
    """Extract an accent & surface palette from the active GNOME wallpaper."""
    default = {
        "accent": "#9cf6c8",
        "accent_soft": "#bbf7d0",
        "accent_fg": "#061412",
        "muted": "#9cc4b0",
        "text": "#e6f4ea",
        "surface_rgb": "9, 26, 22",
    }
    try:
        from urllib.parse import unquote, urlparse
        import colorsys
        from PIL import Image

        uri = ""
        for key in ("picture-uri-dark", "picture-uri"):
            out = subprocess.run(
                ["gsettings", "get", "org.gnome.desktop.background", key],
                capture_output=True, text=True, timeout=1.5,
            ).stdout.strip().strip("'\"")
            if out and out != "none":
                uri = out
                break
        if not uri:
            return default
        path = unquote(urlparse(uri).path) if uri.startswith("file://") else os.path.expanduser(uri)
        if not path or not os.path.isfile(path):
            return default

        with Image.open(path) as img:
            small = img.convert("RGB").resize((48, 48))
            pixels = list(small.get_flattened_data() if hasattr(small, "get_flattened_data") else small.getdata())

        best_rgb = (93, 228, 168)
        best_score = -1.0
        sum_r = sum_g = sum_b = 0
        for r, g, b in pixels:
            sum_r += r
            sum_g += g
            sum_b += b
            h, s, v = colorsys.rgb_to_hsv(r / 255.0, g / 255.0, b / 255.0)
            if v < 0.22 or v > 0.96 or s < 0.18:
                continue
            score = s * 1.6 + (1.0 - abs(v - 0.65)) * 0.6
            if score > best_score:
                best_score = score
                best_rgb = (r, g, b)

        # Ensure readable brightness for dark HUD backdrop
        h, s, v = colorsys.rgb_to_hsv(best_rgb[0] / 255.0, best_rgb[1] / 255.0, best_rgb[2] / 255.0)
        v = max(v, 0.68)
        s = min(max(s, 0.42), 0.85)
        ar, ag, ab = [round(c * 255) for c in colorsys.hsv_to_rgb(h, s, v)]
        sr_soft, sg_soft, sb_soft = [round(c * 255) for c in colorsys.hsv_to_rgb(h, max(0.25, s * 0.65), min(0.98, v + 0.14))]
        accent = f"#{ar:02x}{ag:02x}{ab:02x}"
        accent_soft = f"#{sr_soft:02x}{sg_soft:02x}{sb_soft:02x}"
        lum = (0.299 * ar + 0.587 * ag + 0.114 * ab) / 255.0

        n = max(len(pixels), 1)
        avg_r, avg_g, avg_b = sum_r / n, sum_g / n, sum_b / n
        sr = max(8, min(32, round(avg_r * 0.16 + 8)))
        sg = max(10, min(36, round(avg_g * 0.16 + 10)))
        sb = max(10, min(34, round(avg_b * 0.16 + 9)))

        return {
            "accent": accent,
            "accent_soft": accent_soft,
            "accent_fg": "#0d1812" if lum > 0.5 else "#f2faf5",
            "muted": "#a3c7b6",
            "text": "#eef8f2",
            "surface_rgb": f"{sr}, {sg}, {sb}",
        }
    except Exception:
        return default


def get_doctor(cfg):
    """Check runtime dependencies and configuration health."""
    import shutil
    tools = {}
    for cmd in ("playerctl", "wpctl", "nmcli", "bluetoothctl", "canberra-gtk-play", "glib-compile-schemas", "gjs"):
        tools[cmd] = bool(shutil.which(cmd))
    try:
        import PIL  # noqa: F401
        pil_ok = True
    except Exception:
        pil_ok = False
    user_cfg = Path.home() / ".config" / "forest-mint" / "config.json"
    return {
        "ok": True,
        "python": f"{os.sys.version_info.major}.{os.sys.version_info.minor}",
        "pillow": pil_ok,
        "config_exists": user_cfg.exists(),
        "theme": cfg.get("theme", "forest-mint"),
        "tools": tools,
    }



