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


def seek_to(seconds: float) -> bool:
    try:
        sec = max(0, int(float(seconds)))
        res = subprocess.run(["playerctl", "position", str(sec)], capture_output=True, timeout=1.5)
        return res.returncode == 0
    except Exception:
        return False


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


