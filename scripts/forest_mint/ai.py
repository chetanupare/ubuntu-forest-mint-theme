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

from .config import CACHE_DIR, SECRET_KEYS, handle_config, read_json, write_json
from .media import get_mpris, play_song
from .smarthome import handle_smarthome
from .system import get_agenda, get_github, get_rss, get_system, get_weather, handle_agenda, handle_control, handle_docker, handle_todos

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


