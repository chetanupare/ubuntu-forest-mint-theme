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
from .system import handle_control

def _check_router(cfg=None):
    gw = (cfg or {}).get("router_ip") or "192.168.31.1"
    if not (cfg or {}).get("router_ip"):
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
    router = _check_router(cfg)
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


