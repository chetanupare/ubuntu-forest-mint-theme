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
            "clock", "weather", "todos", "music", "lyrics",
            "notifications", "agenda", "system", "github", "rss",
            "docker", "smarthome", "ai", "moss",
        }
        self.assertTrue(expected_widgets.issubset(set(cfg["widgets"].keys())))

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


if __name__ == "__main__":
    unittest.main()
