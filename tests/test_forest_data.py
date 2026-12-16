import importlib.util
import json
import os
import tempfile
import unittest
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


if __name__ == "__main__":
    unittest.main()
