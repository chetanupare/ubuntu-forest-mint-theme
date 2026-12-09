#!/usr/bin/env python3
"""Generate tuned local contrast scrim, square fallback album art, and condition-accurate weather SVGs."""

from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter

ASSETS = Path(__file__).resolve().parent.parent / "assets"
ASSETS.mkdir(parents=True, exist_ok=True)


def make_scrim():
    W, H = 1920, 1080
    img = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)

    # Upper-left soft feathered forest-green shadow behind WEATHER + TO DO (over orange branches)
    d.ellipse([-80, -90, 520, 590], fill=(3, 15, 11, 175))
    # Lower-left soft shadow behind lyrics + NOW PLAYING
    d.ellipse([-80, H - 400, 480, H + 90], fill=(3, 15, 11, 135))
    # Right column soft feathered forest-green shadow behind AGENDA + SYSTEM + GITHUB + NEWS (over sunbeam)
    d.ellipse([W - 530, -90, W + 110, H + 90], fill=(3, 15, 11, 175))
    # Subtle top-center darkening behind date/clock
    d.ellipse([540, -60, 1380, 340], fill=(3, 15, 11, 80))

    img = img.filter(ImageFilter.GaussianBlur(95))
    img.save(ASSETS / "scrim-overlay.png")


def make_album_fallback():
    S = 128
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle([2, 2, S - 3, S - 3], radius=18, fill=(10, 26, 22, 245), outline=(163, 240, 199, 185), width=4)
    d.ellipse([26, 26, S - 27, S - 27], outline=(163, 240, 199, 100), width=3)
    d.ellipse([48, 48, S - 49, S - 49], fill=(163, 240, 199, 225))
    d.ellipse([58, 58, S - 59, S - 59], fill=(10, 26, 22, 255))
    img.save(ASSETS / "album-fallback.png")


def make_weather_svgs():
    svgs = {
        "weather-clear-day.svg": """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64">
  <circle cx="32" cy="32" r="14" fill="#FDE68A"/>
  <g stroke="#FBBF24" stroke-width="3.2" stroke-linecap="round">
    <line x1="32" y1="7" x2="32" y2="13"/><line x1="32" y1="51" x2="32" y2="57"/>
    <line x1="7" y1="32" x2="13" y2="32"/><line x1="51" y1="32" x2="57" y2="32"/>
    <line x1="14.3" y1="14.3" x2="18.6" y2="18.6"/><line x1="45.4" y1="45.4" x2="49.7" y2="49.7"/>
    <line x1="49.7" y1="14.3" x2="45.4" y2="18.6"/><line x1="18.6" y1="45.4" x2="14.3" y2="49.7"/>
  </g>
</svg>""",
        "weather-clear-night.svg": """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64">
  <path d="M40 14a18 18 0 1 0 10 33 14 14 0 1 1-10-33z" fill="#A7F3CE"/>
  <circle cx="46" cy="18" r="2.2" fill="#FDE68A"/>
  <circle cx="51" cy="28" r="1.6" fill="#FDE68A"/>
</svg>""",
        "weather-partly-cloudy.svg": """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64">
  <circle cx="42" cy="22" r="10" fill="#FDE68A"/>
  <path d="M18 46h26a9 9 0 0 0 1.2-17.9A13 13 0 0 0 20.5 25 10.5 10.5 0 0 0 18 46z" fill="#E6F4EA"/>
</svg>""",
        "weather-cloudy.svg": """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64">
  <path d="M18 46h28a9 9 0 0 0 1.2-17.9A13 13 0 0 0 22.5 24 10.5 10.5 0 0 0 18 46z" fill="#CBD5E1"/>
</svg>""",
        "weather-rain.svg": """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64">
  <path d="M18 42h28a9 9 0 0 0 1.2-17.9A13 13 0 0 0 22.5 20 10.5 10.5 0 0 0 18 42z" fill="#9CF6C8"/>
  <g stroke="#6EE7B7" stroke-width="2.8" stroke-linecap="round">
    <line x1="22" y1="47" x2="19" y2="54"/><line x1="32" y1="47" x2="29" y2="54"/><line x1="42" y1="47" x2="39" y2="54"/>
  </g>
</svg>""",
    }
    for name, content in svgs.items():
        (ASSETS / name).write_text(content, encoding="utf-8")


if __name__ == "__main__":
    make_scrim()
    make_album_fallback()
    make_weather_svgs()
    print("Generated scrim, square album fallback, and weather SVGs")
