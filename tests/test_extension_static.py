import re
import shutil
import subprocess
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
EXT_DIR = ROOT / "extension" / "forest-mint@shalina.local"

GI_AND_SHELL_SYMBOLS = [
    "Cairo", "Clutter", "Gio", "GLib", "Meta", "Pango", "Shell", "St",
    "Main", "SystemActions", "Adw", "Gtk",
]

SHARED_SYMBOLS = [
    "MONTHS_EN", "MONTHS_SHORT_EN", "DAYS_EN",
    "THEME_PRESETS", "MOSS_SKINS", "COMPANION_SPECIES", "LAYOUT_PRESETS",
    "resolveMossConfig", "buildThemeCss",
]


class TestExtensionStatic(unittest.TestCase):
    def test_no_missing_gi_or_shared_imports(self):
        for p in sorted(EXT_DIR.glob("*.js")):
            txt = p.read_text(encoding="utf-8")
            cleaned = re.sub(r"//.*", "", txt)
            cleaned = re.sub(r"/\*.*?\*/", "", cleaned, flags=re.S)
            cleaned = re.sub(r"'[^']*'|\"[^\"]*\"|`[^`]*`", '""', cleaned)

            imports = set(re.findall(r"^import\s+(?:\*\s+as\s+)?(\w+)", txt, re.M))
            for grp in re.findall(r"^import\s+\{([^}]+)\}", txt, re.M):
                for item in grp.split(","):
                    imports.add(item.strip().split()[-1])
            defs = set(re.findall(r"(?:export\s+)?(?:const|let|var|function|class)\s+(\w+)", txt))
            declared = imports | defs

            for sym in GI_AND_SHELL_SYMBOLS:
                if re.search(rf"(?<!\.)\b{sym}\.", cleaned):
                    self.assertIn(sym, imports, f"{p.name} uses {sym}.* without importing {sym}")

            for sym in SHARED_SYMBOLS:
                if re.search(rf"(?<!\.)\b{sym}\b", cleaned):
                    self.assertIn(sym, declared, f"{p.name} references {sym} without importing/defining it")

    def test_themes_js_st_css_safe(self):
        themes_txt = (EXT_DIR / "themes.js").read_text(encoding="utf-8")
        self.assertNotIn("var(--", themes_txt)

    def test_gjs_themes_module_smoke(self):
        gjs = shutil.which("gjs")
        if not gjs:
            self.skipTest("gjs not installed")
        themes_uri = (EXT_DIR / "themes.js").as_uri()
        code = (
            f"import {{buildThemeCss, resolveMossConfig, THEME_PRESETS, MOSS_SKINS, LAYOUT_PRESETS}} from '{themes_uri}';"
            "const css = buildThemeCss({theme: 'midnight-cyan', theme_colors: {accent: '#67e8f9'}});"
            "if (!css.includes('.fm-rail') || !css.includes('#67e8f9')) throw new Error('bad css');"
            "const mc = resolveMossConfig({moss: {skin: 'ocean-slime', scale: 1.2}});"
            "if (mc.skin_key !== 'ocean-slime' || mc.scale !== 1.2) throw new Error('bad moss');"
            "if (Object.keys(THEME_PRESETS).length < 5 || Object.keys(MOSS_SKINS).length < 5 || Object.keys(LAYOUT_PRESETS).length < 3) throw new Error('missing presets');"
        )
        res = subprocess.run([gjs, "-m", "/dev/stdin"], input=code, text=True, capture_output=True)
        self.assertEqual(res.returncode, 0, msg=res.stderr)


if __name__ == "__main__":
    unittest.main()
