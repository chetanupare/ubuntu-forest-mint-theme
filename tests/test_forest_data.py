import importlib.util
import json
import os
import tempfile
import unittest
import unittest.mock
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SCRIPT_PATH = ROOT / "scripts" / "forest_data.py"

spec = importlib.util.spec_from_file_location("forest_data", SCRIPT_PATH)
forest_data = importlib.util.module_from_spec(spec)
spec.loader.exec_module(forest_data)


class TestForestDataConfig(unittest.TestCase):
    def test_parse_value(self):
        self.assertIs(forest_data._parse_value("true"), True)
        self.assertIs(forest_data._parse_value("ON"), True)
        self.assertIs(forest_data._parse_value("false"), False)
        self.assertIs(forest_data._parse_value("off"), False)
        self.assertEqual(forest_data._parse_value("42"), 42)
        self.assertEqual(forest_data._parse_value("Pune"), "Pune")

    def test_config_schema_has_moss_and_widgets(self):
        self.assertIn("moss_enabled", forest_data.CONFIG_DOCS)
        self.assertIn("moss_keep_running_on_lock", forest_data.CONFIG_DOCS)
        self.assertIn("widgets", forest_data.CONFIG_DOCS)

    def test_repo_config_json_widgets_complete(self):
        cfg = json.loads((ROOT / "config.json").read_text(encoding="utf-8"))
        self.assertIn("moss_keep_running_on_lock", cfg)
        expected_widgets = {
            "clock", "weather", "todos", "music", "lyrics", "focus",
            "notifications", "agenda", "system", "notes", "github", "rss",
            "docker", "smarthome", "ai", "moss",
        }
        self.assertTrue(expected_widgets.issubset(set(cfg["widgets"].keys())))
        self.assertIn("theme", cfg)
        self.assertIn("moss", cfg)

    def test_set_and_get_config_roundtrip(self):
        with tempfile.TemporaryDirectory() as tmp:
            old_cfg_paths = forest_data.config_mod.CONFIG_PATHS
            try:
                cfg_file = Path(tmp) / "config.json"
                cfg_file.write_text('{"city": "Pune"}', encoding="utf-8")
                forest_data.config_mod.CONFIG_PATHS = [cfg_file]
                res = forest_data.handle_config({"city": "Pune"}, "set", "moss_keep_running_on_lock=true")
                self.assertTrue(res["ok"])
                self.assertIs(res["value"], True)
                saved = json.loads(cfg_file.read_text(encoding="utf-8"))
                self.assertIs(saved["moss_keep_running_on_lock"], True)
            finally:
                forest_data.config_mod.CONFIG_PATHS = old_cfg_paths

    def test_safe_calc_and_todos(self):
        from forest_mint import ai as ai_mod
        from forest_mint import system as sys_mod

        self.assertEqual(ai_mod._safe_calc("(2 + 3) * 4"), 20)
        self.assertIn("could not evaluate", ai_mod._safe_calc("__import__('os').system('id')"))

        with tempfile.TemporaryDirectory() as tmp:
            tfile = Path(tmp) / "todos.json"
            tfile.write_text("[]", encoding="utf-8")
            cfg = {"todos_file": str(tfile)}
            added = sys_mod.handle_todos(cfg, "add", "Test task")
            self.assertEqual(len(added), 1)
            self.assertEqual(added[0]["text"], "Test task")
            self.assertFalse(added[0]["done"])

            toggled = sys_mod.handle_todos(cfg, "toggle", added[0]["id"])
            self.assertTrue(toggled[0]["done"])

            deleted = sys_mod.handle_todos(cfg, "delete", added[0]["id"])
            self.assertEqual(deleted, [])

    def test_github_unconfigured_fallback(self):
        from forest_mint import system as sys_mod
        res = sys_mod.get_github({"github_username": ""})
        self.assertFalse(res["available"])

    def test_notes_crud(self):
        from forest_mint import system as sys_mod
        with tempfile.TemporaryDirectory() as tmp:
            nfile = Path(tmp) / "notes.json"
            cfg = {"notes_file": str(nfile)}
            added = sys_mod.handle_notes(cfg, "add", "Remember berries")
            self.assertEqual(len(added), 1)
            self.assertEqual(added[0]["text"], "Remember berries")
            listed = sys_mod.handle_notes(cfg, "list")
            self.assertEqual(len(listed), 1)
            deleted = sys_mod.handle_notes(cfg, "delete", added[0]["id"])
            self.assertEqual(deleted, [])

    def test_wallpaper_colors_fallback(self):
        from forest_mint import system as sys_mod
        with unittest.mock.patch("subprocess.run", side_effect=OSError("no gsettings")):
            cols = sys_mod.get_wallpaper_colors()
        for key in ("accent", "accent_soft", "accent_fg", "muted", "text", "surface_rgb"):
            self.assertIn(key, cols)
        self.assertRegex(cols["accent"], r"^#[0-9a-fA-F]{6}$")

    def test_wallpaper_colors_from_image(self):
        from forest_mint import system as sys_mod
        from PIL import Image
        with tempfile.TemporaryDirectory() as tmp:
            img_path = Path(tmp) / "wall.png"
            Image.new("RGB", (32, 32), (32, 180, 140)).save(img_path)
            fake_proc = unittest.mock.Mock(stdout=f"'file://{img_path}'\n")
            with unittest.mock.patch("subprocess.run", return_value=fake_proc):
                cols = sys_mod.get_wallpaper_colors()
        self.assertRegex(cols["accent"], r"^#[0-9a-fA-F]{6}$")
        self.assertRegex(cols["accent_soft"], r"^#[0-9a-fA-F]{6}$")
        self.assertRegex(cols["surface_rgb"], r"^\d+, \d+, \d+$")

    def test_weather_empty_city_fallback(self):
        from forest_mint import system as sys_mod
        with tempfile.TemporaryDirectory() as tmp:
            with unittest.mock.patch.object(sys_mod, "CACHE_DIR", Path(tmp)), \
                 unittest.mock.patch("urllib.request.urlopen", side_effect=OSError("offline")) as m_get:
                res = sys_mod.get_weather({"city": ""}, force=True)
            self.assertTrue(m_get.called)
            self.assertEqual(res.get("city"), "Pune")

    def test_multi_rss_feeds_merge(self):
        from forest_mint import system as sys_mod
        xml_a = b"<rss><channel><item><title>Alpha</title><link>https://a.example</link><pubDate>10:00</pubDate></item></channel></rss>"
        xml_b = b"<rss><channel><item><title>Beta</title><link>https://b.example</link><pubDate>11:00</pubDate></item></channel></rss>"

        class FakeResp:
            def __init__(self, data):
                self._data = data
            def read(self):
                return self._data
            def __enter__(self):
                return self
            def __exit__(self, *args):
                return False

        def fake_open(req, timeout=6):
            return FakeResp(xml_a if "feed-a" in req.full_url else xml_b)

        with tempfile.TemporaryDirectory() as tmp:
            with unittest.mock.patch.object(sys_mod, "CACHE_DIR", Path(tmp)), \
                 unittest.mock.patch("urllib.request.urlopen", side_effect=fake_open):
                res = sys_mod.get_rss({
                    "rss_feeds": [
                        {"label": "A", "url": "https://feed-a.example/rss"},
                        {"label": "B", "url": "https://feed-b.example/rss"},
                    ]
                })
        self.assertTrue(res["available"])
        self.assertEqual(res["source"], "A • B")
        self.assertEqual(len(res["items"]), 2)
        self.assertEqual(res["items"][0]["title"], "[A] Alpha")
        self.assertEqual(res["items"][1]["title"], "[B] Beta")

    def test_gpu_telemetry_fallback_and_sys_keys(self):
        from forest_mint import system as sys_mod
        with unittest.mock.patch("subprocess.run", side_effect=FileNotFoundError("no nvidia-smi")):
            val = sys_mod._read_gpu_pct()
        self.assertTrue(val is None or (0 <= val <= 100))

    def test_mpris_cache_art_file_uri(self):
        from forest_mint import media as media_mod
        self.assertEqual(media_mod._cache_art("file:///tmp/cover.png"), "/tmp/cover.png")
        self.assertEqual(media_mod._cache_art(""), "")

    def test_mpris_seek_to_invokes_playerctl(self):
        from forest_mint import media as media_mod
        fake_proc = unittest.mock.Mock(returncode=0)
        with unittest.mock.patch("subprocess.run", return_value=fake_proc) as m_run:
            ok = media_mod.seek_to("42.7")
        self.assertTrue(ok)
        m_run.assert_called_once()
        self.assertEqual(m_run.call_args[0][0], ["playerctl", "position", "42"])

    def test_agenda_lookahead_days(self):
        from datetime import datetime, timedelta
        from forest_mint import system as sys_mod
        tomorrow = (datetime.now() + timedelta(days=1)).strftime("%Y%m%d")
        far_future = (datetime.now() + timedelta(days=10)).strftime("%Y%m%d")
        ics = (
            "BEGIN:VCALENDAR\nVERSION:2.0\n"
            f"BEGIN:VEVENT\nUID:t1\nDTSTART:{tomorrow}T103000\nSUMMARY:Tomorrow Sync\nEND:VEVENT\n"
            f"BEGIN:VEVENT\nUID:t2\nDTSTART:{far_future}T110000\nSUMMARY:Far Future\nEND:VEVENT\n"
            "END:VCALENDAR\n"
        )
        with tempfile.TemporaryDirectory() as tmp:
            ics_path = Path(tmp) / "agenda.ics"
            ics_path.write_text(ics, encoding="utf-8")
            res = sys_mod.handle_agenda({"calendar_ics": str(ics_path), "agenda_days": 3})
        self.assertTrue(res["available"])
        summaries = [e["summary"] for e in res["events"]]
        self.assertIn("Tomorrow Sync", summaries)
        self.assertNotIn("Far Future", summaries)

    def test_read_uptime_format(self):
        from forest_mint import system as sys_mod
        up = sys_mod._read_uptime()
        self.assertIsInstance(up, str)
        self.assertTrue(len(up) > 0)

    def test_todos_pin_and_clear_done(self):
        from forest_mint import system as sys_mod
        with tempfile.TemporaryDirectory() as tmp:
            tfile = Path(tmp) / "todos.json"
            tfile.write_text(json.dumps([
                {"id": "1", "text": "Normal", "done": False},
                {"id": "2", "text": "Done", "done": True},
                {"id": "3", "text": "Urgent", "done": False},
            ]), encoding="utf-8")
            cfg = {"todos_file": str(tfile)}
            pinned = sys_mod.handle_todos(cfg, "pin", "3")
            self.assertEqual(pinned[0]["id"], "3")
            self.assertTrue(pinned[0]["pinned"])
            cleared = sys_mod.handle_todos(cfg, "clear_done")
            self.assertEqual([t["id"] for t in cleared], ["3", "1"])

    def test_studio_reset_preserves_secrets(self):
        import forest_studio
        out = forest_studio._reset_ui_defaults({
            "theme": "sakura-dusk",
            "freellm_api_key": "secret-123",
            "ha_token": "ha-456",
            "city": "Tokyo",
        })
        self.assertEqual(out.get("freellm_api_key"), "secret-123")
        self.assertEqual(out.get("ha_token"), "ha-456")
        self.assertEqual(out.get("city"), "Tokyo")
        self.assertEqual(out.get("theme"), "forest-mint")


if __name__ == "__main__":
    unittest.main()
