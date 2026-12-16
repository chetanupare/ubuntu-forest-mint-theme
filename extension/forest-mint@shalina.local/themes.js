export const THEME_PRESETS = {
    'forest-mint': {
        label: 'Forest Mint',
        accent: '#9cf6c8',
        accent_soft: '#bbf7d0',
        accent_fg: '#061412',
        muted: '#9cc4b0',
        text: '#e6f4ea',
        surface_rgb: '9, 26, 22',
    },
    'midnight-cyan': {
        label: 'Midnight Cyan',
        accent: '#67e8f9',
        accent_soft: '#a5f3fc',
        accent_fg: '#06131a',
        muted: '#8ecae6',
        text: '#e0f2fe',
        surface_rgb: '8, 20, 34',
    },
    'amber-moss': {
        label: 'Amber Moss',
        accent: '#fcd34d',
        accent_soft: '#fde68a',
        accent_fg: '#1c1406',
        muted: '#d6b88d',
        text: '#fef3c7',
        surface_rgb: '28, 21, 10',
    },
    'sakura-dusk': {
        label: 'Sakura Dusk',
        accent: '#f9a8d4',
        accent_soft: '#fbcfe8',
        accent_fg: '#1f0a16',
        muted: '#d8a3bf',
        text: '#fdf2f8',
        surface_rgb: '28, 12, 22',
    },
    'monochrome-slate': {
        label: 'Monochrome Slate',
        accent: '#e2e8f0',
        accent_soft: '#f8fafc',
        accent_fg: '#0f172a',
        muted: '#94a3b8',
        text: '#f1f5f9',
        surface_rgb: '15, 23, 42',
    },
    'auto': {
        label: 'Auto (Wallpaper)',
        accent: '#9cf6c8',
        accent_soft: '#bbf7d0',
        accent_fg: '#061412',
        muted: '#9cc4b0',
        text: '#e6f4ea',
        surface_rgb: '9, 26, 22',
    },
};

export const MOSS_SKINS = {
    terracotta: {
        label: 'Terracotta (Default)',
        body: '#d97756',
        highlight: '#ec9677',
        belly: '#e68a6a',
        shadow: '#b5593b',
        leaf: '#7ad18a',
        leaf_hi: '#b5f0c0',
        stem: '#4d9b5c',
    },
    'forest-moss': {
        label: 'Forest Moss',
        body: '#58a878',
        highlight: '#7cc89a',
        belly: '#6bbd8b',
        shadow: '#3c7d55',
        leaf: '#a7f3ce',
        leaf_hi: '#d1fae5',
        stem: '#2d6a4f',
    },
    'ocean-slime': {
        label: 'Ocean Slime',
        body: '#4ea8de',
        highlight: '#72c2f0',
        belly: '#5fb4e6',
        shadow: '#2c7da0',
        leaf: '#80ffdb',
        leaf_hi: '#b8ffec',
        stem: '#2a9d8f',
    },
    'sakura-puff': {
        label: 'Sakura Puff',
        body: '#e88ca5',
        highlight: '#f4b0c3',
        belly: '#ef9eb4',
        shadow: '#b85c77',
        leaf: '#a7f3ce',
        leaf_hi: '#d1fae5',
        stem: '#4d9b5c',
    },
    'midnight-ink': {
        label: 'Midnight Ink',
        body: '#4b5563',
        highlight: '#6b7280',
        belly: '#5a6575',
        shadow: '#374151',
        leaf: '#9cf6c8',
        leaf_hi: '#d1fae5',
        stem: '#34d399',
    },
};

export const COMPANION_SPECIES = {
    moss: { label: 'Moss (Sproutling)', default_name: 'Moss', default_skin: 'terracotta' },
    pebble: { label: 'Pebble (Forest Frog)', default_name: 'Pebble', default_skin: 'forest-moss' },
    bramble: { label: 'Bramble (Pine Buddy)', default_name: 'Bramble', default_skin: 'terracotta' },
    lumi: { label: 'Lumi (Forest Wisp)', default_name: 'Lumi', default_skin: 'ocean-slime' },
    pip: { label: 'Pip (Fox Spirit)', default_name: 'Pip', default_skin: 'sakura-puff' },
};

export const LAYOUT_PRESETS = {
    full: {
        label: 'Full HUD',
        widgets: ['clock', 'weather', 'todos', 'music', 'lyrics', 'focus', 'notifications', 'agenda', 'system', 'notes', 'github', 'rss', 'docker', 'smarthome', 'ai', 'moss'],
    },
    minimal: {
        label: 'Minimal',
        widgets: ['clock', 'weather', 'music', 'moss'],
    },
    'focus-only': {
        label: 'Focus Mode',
        widgets: ['clock', 'focus', 'todos', 'notes', 'music'],
    },
};

export function resolveMossConfig(cfg = {}) {
    const mc = (cfg.moss && typeof cfg.moss === 'object') ? cfg.moss : {};
    const skin = MOSS_SKINS[mc.skin] || MOSS_SKINS.terracotta;
    const scaleRaw = Number(mc.scale);
    const scale = Number.isFinite(scaleRaw) ? Math.min(1.5, Math.max(0.7, scaleRaw)) : 1.0;
    const sleepRaw = Number(mc.sleep_timeout_sec);
    const sleepTimeout = Number.isFinite(sleepRaw) ? Math.max(10, sleepRaw) : 25;
    return {
        name: typeof mc.name === 'string' && mc.name.trim() ? mc.name.trim() : 'Moss',
        species: COMPANION_SPECIES[mc.species] ? mc.species : 'moss',
        skin,
        skin_key: MOSS_SKINS[mc.skin] ? mc.skin : 'terracotta',
        scale,
        roam_enabled: mc.roam_enabled !== false,
        sleep_timeout_sec: sleepTimeout,
        show_thought_bubbles: mc.show_thought_bubbles !== false,
        show_fireflies: mc.show_fireflies !== false,
        show_on_lock_screen: mc.show_on_lock_screen === true,
        greeting_on_unlock: mc.greeting_on_unlock !== false,
        greeting_text: typeof mc.greeting_text === 'string' ? mc.greeting_text.trim() : '',
    };
}

function hexToRgbTuple(hex, fallback = '156, 246, 200') {
    if (typeof hex !== 'string') return fallback;
    const h = hex.trim().replace('#', '');
    if (!/^[0-9a-fA-F]{6}$/.test(h)) return fallback;
    const r = parseInt(h.slice(0, 2), 16);
    const g = parseInt(h.slice(2, 4), 16);
    const b = parseInt(h.slice(4, 6), 16);
    return `${r}, ${g}, ${b}`;
}

export function resolveThemeTokens(cfg = {}) {
    const basePreset = THEME_PRESETS[cfg.theme] || THEME_PRESETS['forest-mint'];
    const autoColors = (cfg.theme === 'auto' && cfg._auto_theme_colors && typeof cfg._auto_theme_colors === 'object')
        ? cfg._auto_theme_colors
        : null;
    const preset = autoColors ? { ...basePreset, ...autoColors } : basePreset;
    const custom = (cfg.theme_colors && typeof cfg.theme_colors === 'object') ? cfg.theme_colors : {};
    const accent = /^#[0-9a-fA-F]{6}$/.test(custom.accent || '') ? custom.accent : preset.accent;
    const accentSoft = /^#[0-9a-fA-F]{6}$/.test(custom.accent_soft || '') ? custom.accent_soft : (custom.accent ? accent : preset.accent_soft);
    const accentFg = /^#[0-9a-fA-F]{6}$/.test(custom.accent_fg || '') ? custom.accent_fg : preset.accent_fg;
    const muted = /^#[0-9a-fA-F]{6}$/.test(custom.muted || '') ? custom.muted : preset.muted;
    const text = /^#[0-9a-fA-F]{6}$/.test(custom.text || '') ? custom.text : preset.text;
    const surfaceRgb = /^\d+\s*,\s*\d+\s*,\s*\d+$/.test(custom.surface_rgb || '') ? custom.surface_rgb : preset.surface_rgb;
    const opRaw = Number(cfg.surface_opacity);
    const surfaceAlpha = Number.isFinite(opRaw) ? Math.min(0.95, Math.max(0.45, opRaw)) : 0.65;
    const popoverAlpha = Math.min(0.96, surfaceAlpha + 0.27);
    return {
        accent,
        accent_rgb: hexToRgbTuple(accent),
        accent_soft: accentSoft,
        accent_fg: accentFg,
        muted,
        text,
        surface_rgb: surfaceRgb,
        surface_alpha: Number(surfaceAlpha.toFixed(2)),
        popover_alpha: Number(popoverAlpha.toFixed(2)),
    };
}

export function buildThemeCss(cfg = {}) {
    const t = resolveThemeTokens(cfg);
    return `/* Generated dynamically by Forest Mint */
.fm-rail {
    background-color: rgba(${t.surface_rgb}, ${t.surface_alpha});
    border-right: 1px solid rgba(${t.accent_rgb}, 0.16);
}
.fm-rail .fm-rail-launcher { background-color: ${t.accent}; color: ${t.accent_fg}; }
.fm-rail .fm-rail-launcher:hover { background-color: ${t.accent_soft}; }
.fm-rail .fm-rail-apps {
    background-color: rgba(${t.accent_rgb}, 0.14);
    border: 1px solid rgba(${t.accent_rgb}, 0.30);
    color: ${t.accent};
}
.fm-rail .fm-rail-apps:hover { background-color: rgba(${t.accent_rgb}, 0.28); }
.fm-rail .fm-ws-dot-active { background-color: ${t.accent}; }
.fm-rail .fm-rail-app-btn-active {
    background-color: rgba(${t.accent_rgb}, 0.16);
    border-left: 2px solid ${t.accent};
}
.fm-rail .fm-rail-date, .fm-power-menu .fm-power-item, .fm-desktop-layer .fm-weather-desc, .fm-desktop-layer .fm-todo-entry, .fm-desktop-layer .fm-media-btn, .fm-desktop-layer .fm-sys-val, .fm-desktop-layer .fm-todo-text, .fm-desktop-layer .fm-agenda-title, .fm-desktop-layer .fm-news-title, .fm-desktop-layer .fm-track-title { color: ${t.text}; }
.fm-rail .fm-rail-time, .fm-rail .fm-rail-btn:hover, .fm-power-menu .fm-power-item:hover, .fm-desktop-layer .fm-sec-action:hover, .fm-desktop-layer .fm-weather-temp, .fm-power-menu .fm-vol-btn:hover, .fm-desktop-layer .fm-agenda-time, .fm-rail .fm-rail-bat-lbl { color: ${t.accent}; }
.fm-rail .fm-rail-btn, .fm-desktop-layer .fm-date-label, .fm-desktop-layer .fm-track-artist { color: ${t.muted}; }
.fm-power-menu .fm-docker-dot-on { background-color: ${t.accent}; }
.fm-rail .fm-rail-ai {
    background-color: rgba(${t.accent_rgb}, 0.18);
    border: 1px solid rgba(${t.accent_rgb}, 0.40);
    color: ${t.accent};
}
.fm-rail .fm-rail-ai:hover { background-color: rgba(${t.accent_rgb}, 0.34); }
.fm-power-menu, .fm-desktop-layer .fm-ai-box {
    background-color: rgba(${t.surface_rgb}, ${t.popover_alpha});
    border: 1px solid rgba(${t.accent_rgb}, 0.24);
}
.fm-desktop-layer .fm-clock-label { color: ${t.accent_soft}; }
.fm-desktop-layer .fm-sec-header, .fm-power-menu .fm-sec-title, .fm-desktop-layer .fm-sec-action, .fm-desktop-layer .fm-forecast-day, .fm-desktop-layer .fm-lyric-sub { color: ${t.muted}; }
.fm-desktop-layer .fm-divider { background-color: rgba(${t.accent_rgb}, 0.18); }
.fm-desktop-layer .fm-todo-check { border: 1.5px solid rgba(${t.accent_rgb}, 0.55); }
.fm-desktop-layer .fm-todo-check-done {
    background-color: ${t.accent};
    border: 1.5px solid ${t.accent};
    color: ${t.accent_fg};
}
.fm-desktop-layer .fm-lyric-trans { color: ${t.accent_soft}; }
.fm-desktop-layer .fm-meter-fill, .fm-power-menu .fm-meter-fill { background-color: ${t.accent}; }
.fm-desktop-layer .fm-gh-1 { background-color: rgba(${t.accent_rgb}, 0.25); }
.fm-desktop-layer .fm-gh-2 { background-color: rgba(${t.accent_rgb}, 0.50); }
.fm-desktop-layer .fm-gh-3 { background-color: rgba(${t.accent_rgb}, 0.78); }
.fm-desktop-layer .fm-gh-4 { background-color: ${t.accent}; }
`;
}
