const THEME_PRESETS = {
  'forest-mint': { label: 'Forest Mint', accent: '#9cf6c8', accent_soft: '#bbf7d0', accent_fg: '#061412', muted: '#9cc4b0', text: '#e6f4ea', surface_rgb: '9, 26, 22' },
  'midnight-cyan': { label: 'Midnight Cyan', accent: '#67e8f9', accent_soft: '#a5f3fc', accent_fg: '#06131a', muted: '#8ecae6', text: '#e0f2fe', surface_rgb: '8, 20, 34' },
  'amber-moss': { label: 'Amber Moss', accent: '#fcd34d', accent_soft: '#fde68a', accent_fg: '#1c1406', muted: '#d6b88d', text: '#fef3c7', surface_rgb: '28, 21, 10' },
  'sakura-dusk': { label: 'Sakura Dusk', accent: '#f9a8d4', accent_soft: '#fbcfe8', accent_fg: '#1f0a16', muted: '#d8a3bf', text: '#fdf2f8', surface_rgb: '28, 12, 22' },
  'monochrome-slate': { label: 'Monochrome Slate', accent: '#e2e8f0', accent_soft: '#f8fafc', accent_fg: '#0f172a', muted: '#94a3b8', text: '#f1f5f9', surface_rgb: '15, 23, 42' },
  'auto': { label: 'Auto (Wallpaper)', accent: '#9cf6c8', accent_soft: '#bbf7d0', accent_fg: '#061412', muted: '#9cc4b0', text: '#e6f4ea', surface_rgb: '9, 26, 22' },
};

const MOSS_SKINS = {
  terracotta: { label: 'Terracotta', body: '#d97756', highlight: '#ec9677', shadow: '#b5593b', leaf: '#7ad18a', stem: '#4d9b5c' },
  'forest-moss': { label: 'Forest Moss', body: '#58a878', highlight: '#7cc89a', shadow: '#3c7d55', leaf: '#a7f3ce', stem: '#2d6a4f' },
  'ocean-slime': { label: 'Ocean Slime', body: '#4ea8de', highlight: '#72c2f0', shadow: '#2c7da0', leaf: '#80ffdb', stem: '#2a9d8f' },
  'sakura-puff': { label: 'Sakura Puff', body: '#e88ca5', highlight: '#f4b0c3', shadow: '#b85c77', leaf: '#a7f3ce', stem: '#4d9b5c' },
  'midnight-ink': { label: 'Midnight Ink', body: '#4b5563', highlight: '#6b7280', shadow: '#374151', leaf: '#9cf6c8', stem: '#34d399' },
};

const LAYOUT_PRESETS = {
  full: ['clock', 'weather', 'todos', 'music', 'lyrics', 'focus', 'notifications', 'agenda', 'system', 'notes', 'github', 'rss', 'docker', 'smarthome', 'ai', 'moss'],
  minimal: ['clock', 'weather', 'music', 'moss'],
  'focus-only': ['clock', 'focus', 'todos', 'notes', 'music'],
};

const WIDGET_DEFS = [
  ['clock', 'Clock', 'Center clock & date'],
  ['weather', 'Weather', 'Conditions & 3-day forecast'],
  ['todos', 'Checklist', 'Pinned & daily tasks'],
  ['music', 'Media Player', 'Now playing & seek bar'],
  ['lyrics', 'Lyrics', 'Synced lyrics line'],
  ['focus', 'Focus Timer', 'Pomodoro work/break'],
  ['notifications', 'Notifications', 'Live tray & DND'],
  ['agenda', 'Agenda', 'ICS events & countdown'],
  ['system', 'System Meters', 'CPU, RAM, GPU, disk, net'],
  ['notes', 'Quick Notes', 'Persistent desktop notes'],
  ['github', 'GitHub Grid', 'Contribution heatmap'],
  ['rss', 'RSS Feed', 'Multi-feed headlines'],
  ['docker', 'Docker', 'Container controls'],
  ['smarthome', 'Smart Home', 'HA & Matter devices'],
  ['ai', 'AI Assistant', 'FreeLLM voice & chat'],
  ['moss', 'Moss Companion', 'Interactive desktop pet'],
];

let cfg = {};
let saveTimer = null;
let mossAnim = { bounceUntil: 0, happyUntil: 0, hearts: [] };
let autoColors = null;

const $ = (id) => document.getElementById(id);

function setStatus(text) {
  $('save-pill').textContent = text;
}

function scheduleSave(immediate = false) {
  updateLivePreview();
  if (!$('autosave-chk').checked && !immediate) {
    setStatus('Unsaved changes');
    return;
  }
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveConfig, immediate ? 0 : 280);
}

async function saveConfig() {
  setStatus('Saving...');
  try {
    const res = await fetch('/api/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(cfg),
    });
    if (!res.ok) throw new Error('Save failed');
    setStatus('Synced to desktop');
  } catch (_e) {
    setStatus('Save error');
  }
}

function applyCssTokens() {
  const base = (cfg.theme === 'auto' && autoColors) ? autoColors : (THEME_PRESETS[cfg.theme] || THEME_PRESETS['forest-mint']);
  const custom = cfg.theme_colors || {};
  const root = document.documentElement.style;
  root.setProperty('--accent', custom.accent || base.accent);
  root.setProperty('--accent-soft', custom.accent_soft || custom.accent || base.accent_soft);
  root.setProperty('--accent-fg', custom.accent_fg || base.accent_fg || '#061412');
  root.setProperty('--muted', custom.muted || base.muted);
  root.setProperty('--text', custom.text || base.text);
  root.setProperty('--surface-rgb', custom.surface_rgb || base.surface_rgb);
  root.setProperty('--surface-alpha', String(cfg.surface_opacity ?? 0.65));
}

function updateLivePreview() {
  applyCssTokens();
  const preset = THEME_PRESETS[cfg.theme] || THEME_PRESETS['forest-mint'];
  $('preview-theme-name').textContent = preset.label;

  const mockup = $('hud-mockup');
  mockup.classList.toggle('rail-right', cfg.rail_position === 'right');
  $('mock-rail-label').textContent = (cfg.rail_label || 'UBUNTU 26.04 LTS').slice(0, 20);

  const now = new Date();
  let h = now.getHours();
  const m = String(now.getMinutes()).padStart(2, '0');
  const clockStr = cfg.clock_24h === false ? `${(h % 12) || 12}:${m} ${h < 12 ? 'AM' : 'PM'}` : `${String(h).padStart(2, '0')}:${m}`;
  $('mock-clock').textContent = clockStr;

  const w = cfg.widgets || {};
  const leftKeys = ['weather', 'todos', 'music', 'focus'].filter((k) => w[k] !== false);
  const rightKeys = ['agenda', 'system', 'notes', 'rss'].filter((k) => w[k] !== false);
  $('mock-col-left').innerHTML = leftKeys.map((k) => `<span class="mock-chip">${k.toUpperCase()}</span>`).join('');
  $('mock-col-right').innerHTML = rightKeys.map((k) => `<span class="mock-chip">${k.toUpperCase()}</span>`).join('');

  const mc = cfg.moss || {};
  const skin = MOSS_SKINS[mc.skin] || MOSS_SKINS.terracotta;
  const mossOn = cfg.moss_enabled !== false && w.moss !== false;
  $('mock-moss-badge').style.display = mossOn ? 'inline-flex' : 'none';
  $('mock-moss-blob').style.background = skin.body;
  $('mock-moss-lbl').textContent = mc.name || 'Moss';
  $('moss-preview-title').textContent = mc.name || 'Moss';
}

function renderThemeCards() {
  const grid = $('theme-grid');
  grid.innerHTML = '';
  for (const [key, t] of Object.entries(THEME_PRESETS)) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `theme-card${(cfg.theme || 'forest-mint') === key ? ' active' : ''}`;
    btn.innerHTML = `
      <div class="swatches">
        <span class="swatch" style="background:${t.accent}"></span>
        <span class="swatch" style="background:${t.accent_soft}"></span>
        <span class="swatch" style="background:rgb(${t.surface_rgb})"></span>
      </div>
      <strong>${t.label}</strong>
    `;
    btn.addEventListener('click', async () => {
      cfg.theme = key;
      if (key === 'auto') await sampleWallpaper(false);
      renderThemeCards();
      scheduleSave();
    });
    grid.appendChild(btn);
  }
}

function renderWidgetsGrid() {
  const grid = $('widgets-grid');
  grid.innerHTML = '';
  cfg.widgets = cfg.widgets || {};
  for (const [key, title, desc] of WIDGET_DEFS) {
    const lbl = document.createElement('label');
    lbl.className = 'widget-tile';
    const chk = document.createElement('input');
    chk.type = 'checkbox';
    chk.checked = key === 'moss' ? (cfg.moss_enabled !== false && cfg.widgets.moss !== false) : (cfg.widgets[key] !== false);
    chk.addEventListener('change', () => {
      cfg.widgets[key] = chk.checked;
      if (key === 'moss') {
        cfg.moss_enabled = chk.checked;
        $('chk-moss-enabled').checked = chk.checked;
      }
      scheduleSave();
    });
    const txt = document.createElement('div');
    txt.innerHTML = `<strong>${title}</strong><small>${desc}</small>`;
    lbl.appendChild(chk);
    lbl.appendChild(txt);
    grid.appendChild(lbl);
  }
}

function renderMossSkins() {
  const grid = $('moss-skins-grid');
  grid.innerHTML = '';
  const curSkin = cfg.moss?.skin || 'terracotta';
  for (const [key, sk] of Object.entries(MOSS_SKINS)) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `skin-btn${curSkin === key ? ' active' : ''}`;
    btn.innerHTML = `<span class="swatch" style="background:${sk.body}"></span><span>${sk.label}</span>`;
    btn.addEventListener('click', () => {
      cfg.moss = cfg.moss || {};
      cfg.moss.skin = key;
      renderMossSkins();
      scheduleSave();
    });
    grid.appendChild(btn);
  }
}

function renderRssFeeds() {
  const box = $('rss-extra-list');
  box.innerHTML = '';
  const feeds = Array.isArray(cfg.rss_feeds) ? cfg.rss_feeds : [];
  feeds.forEach((f, idx) => {
    const row = document.createElement('div');
    row.className = 'rss-row';
    const lblInp = document.createElement('input');
    lblInp.type = 'text';
    lblInp.placeholder = 'Label';
    lblInp.value = f.label || '';
    lblInp.addEventListener('input', () => {
      cfg.rss_feeds[idx].label = lblInp.value;
      scheduleSave();
    });
    const urlInp = document.createElement('input');
    urlInp.type = 'url';
    urlInp.placeholder = 'https://...';
    urlInp.value = f.url || '';
    urlInp.addEventListener('input', () => {
      cfg.rss_feeds[idx].url = urlInp.value.trim();
      scheduleSave();
    });
    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn btn-sm btn-danger-ghost';
    delBtn.textContent = 'Remove';
    delBtn.addEventListener('click', () => {
      cfg.rss_feeds.splice(idx, 1);
      renderRssFeeds();
      scheduleSave();
    });
    row.appendChild(lblInp);
    row.appendChild(urlInp);
    row.appendChild(delBtn);
    box.appendChild(row);
  });
}

function bindColorPair(pickerId, textId, tokenKey) {
  const picker = $(pickerId);
  const txt = $(textId);
  const cur = cfg.theme_colors?.[tokenKey] || '';
  if (/^#[0-9a-fA-F]{6}$/.test(cur)) picker.value = cur;
  txt.value = cur;

  picker.addEventListener('input', () => {
    txt.value = picker.value;
    cfg.theme_colors = cfg.theme_colors || {};
    cfg.theme_colors[tokenKey] = picker.value;
    scheduleSave();
  });
  txt.addEventListener('input', () => {
    const v = txt.value.trim();
    cfg.theme_colors = cfg.theme_colors || {};
    if (!v) {
      delete cfg.theme_colors[tokenKey];
      scheduleSave();
    } else if (/^#[0-9a-fA-F]{6}$/.test(v)) {
      picker.value = v;
      cfg.theme_colors[tokenKey] = v;
      scheduleSave();
    }
  });
}

function hydrateForm() {
  renderThemeCards();
  renderWidgetsGrid();
  renderMossSkins();
  renderRssFeeds();

  bindColorPair('clr-accent', 'txt-accent', 'accent');
  bindColorPair('clr-accent-soft', 'txt-accent-soft', 'accent_soft');
  bindColorPair('clr-muted', 'txt-muted', 'muted');
  bindColorPair('clr-text', 'txt-text', 'text');

  const op = Number(cfg.surface_opacity ?? 0.65);
  $('rng-opacity').value = op;
  $('val-opacity').textContent = op.toFixed(2);
  $('sel-rail-pos').value = cfg.rail_position === 'right' ? 'right' : 'left';
  $('inp-rail-label').value = cfg.rail_label || '';
  $('inp-monitor').value = cfg.preferred_monitor ?? 'primary';
  $('chk-24h').checked = cfg.clock_24h !== false;

  const mc = cfg.moss || {};
  $('inp-moss-name').value = mc.name || 'Moss';
  const sc = Number(mc.scale ?? 1.0);
  $('rng-moss-scale').value = sc;
  $('val-moss-scale').textContent = `${sc.toFixed(1)}x`;
  $('inp-moss-sleep').value = mc.sleep_timeout_sec ?? 25;
  $('chk-moss-enabled').checked = cfg.moss_enabled !== false;
  $('chk-moss-roam').checked = mc.roam_enabled !== false;
  $('chk-moss-bubbles').checked = mc.show_thought_bubbles !== false;
  $('chk-moss-fireflies').checked = mc.show_fireflies !== false;
  $('chk-moss-lock-run').checked = cfg.moss_keep_running_on_lock === true;
  $('chk-moss-lock-show').checked = mc.show_on_lock_screen === true;
  $('chk-moss-greet').checked = mc.greeting_on_unlock !== false;

  $('inp-focus-min').value = cfg.focus_min ?? 25;
  $('inp-break-min').value = cfg.break_min ?? 5;
  $('chk-focus-autobreak').checked = cfg.focus_auto_break === true;
  $('chk-focus-sound').checked = cfg.focus_sound !== false;
  $('inp-city').value = cfg.city || '';
  $('sel-weather-unit').value = cfg.weather_unit === 'fahrenheit' ? 'fahrenheit' : 'celsius';
  $('inp-github').value = cfg.github_username || '';
  $('inp-agenda-days').value = cfg.agenda_days ?? 1;
  $('inp-rss-label').value = cfg.rss_source_label || '';
  $('inp-rss-url').value = cfg.rss_url || '';

  $('inp-freellm-url').value = cfg.freellm_url || '';
  $('inp-freellm-key').value = cfg.freellm_api_key || '';
  $('inp-freellm-model').value = cfg.freellm_model || 'auto';
  $('inp-freellm-voice').value = cfg.freellm_voice || 'alloy';
  $('inp-ha-url').value = cfg.ha_url || '';
  $('inp-ha-token').value = cfg.ha_token || '';
  $('inp-matter-url').value = cfg.matter_hub_url || '';
  $('inp-router-ip').value = cfg.router_ip || '';
  $('inp-bt-mac').value = cfg.bt_speaker_mac || '';
  $('inp-bt-name').value = cfg.bt_speaker_name || '';

  updateLivePreview();
}

function wireEvents() {
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.nav-item').forEach((b) => b.classList.remove('active'));
      document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
      btn.classList.add('active');
      document.querySelector(`.tab-panel[data-panel="${btn.dataset.tab}"]`).classList.add('active');
    });
  });

  $('rng-opacity').addEventListener('input', (e) => {
    const v = Number(e.target.value);
    $('val-opacity').textContent = v.toFixed(2);
    cfg.surface_opacity = v;
    scheduleSave();
  });
  $('sel-rail-pos').addEventListener('change', (e) => { cfg.rail_position = e.target.value; scheduleSave(); });
  $('inp-rail-label').addEventListener('input', (e) => { cfg.rail_label = e.target.value; scheduleSave(); });
  $('inp-monitor').addEventListener('input', (e) => {
    const v = e.target.value.trim();
    cfg.preferred_monitor = /^\d+$/.test(v) ? Number(v) : (v || 'primary');
    scheduleSave();
  });
  $('chk-24h').addEventListener('change', (e) => { cfg.clock_24h = e.target.checked; scheduleSave(); });

  document.querySelectorAll('#layout-presets .pill-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const list = LAYOUT_PRESETS[btn.dataset.preset] || [];
      cfg.widgets = cfg.widgets || {};
      for (const [k] of WIDGET_DEFS) cfg.widgets[k] = list.includes(k);
      cfg.moss_enabled = cfg.widgets.moss !== false;
      $('chk-moss-enabled').checked = cfg.moss_enabled;
      renderWidgetsGrid();
      scheduleSave();
    });
  });

  const setMoss = (key, val) => { cfg.moss = cfg.moss || {}; cfg.moss[key] = val; scheduleSave(); };
  $('inp-moss-name').addEventListener('input', (e) => setMoss('name', e.target.value.trim() || 'Moss'));
  $('rng-moss-scale').addEventListener('input', (e) => {
    const v = Number(e.target.value);
    $('val-moss-scale').textContent = `${v.toFixed(1)}x`;
    setMoss('scale', v);
  });
  $('inp-moss-sleep').addEventListener('input', (e) => setMoss('sleep_timeout_sec', Math.max(10, Number(e.target.value) || 25)));
  $('chk-moss-enabled').addEventListener('change', (e) => {
    cfg.moss_enabled = e.target.checked;
    cfg.widgets = cfg.widgets || {};
    cfg.widgets.moss = e.target.checked;
    renderWidgetsGrid();
    scheduleSave();
  });
  $('chk-moss-roam').addEventListener('change', (e) => setMoss('roam_enabled', e.target.checked));
  $('chk-moss-bubbles').addEventListener('change', (e) => setMoss('show_thought_bubbles', e.target.checked));
  $('chk-moss-fireflies').addEventListener('change', (e) => setMoss('show_fireflies', e.target.checked));
  $('chk-moss-lock-run').addEventListener('change', (e) => { cfg.moss_keep_running_on_lock = e.target.checked; scheduleSave(); });
  $('chk-moss-lock-show').addEventListener('change', (e) => setMoss('show_on_lock_screen', e.target.checked));
  $('chk-moss-greet').addEventListener('change', (e) => setMoss('greeting_on_unlock', e.target.checked));

  const patMoss = () => {
    const now = performance.now();
    mossAnim.bounceUntil = now + 700;
    mossAnim.happyUntil = now + 1500;
    mossAnim.hearts.push({ born: now, dx: (Math.random() - 0.5) * 26 });
  };
  $('moss-preview-canvas').addEventListener('click', patMoss);
  $('btn-moss-pat').addEventListener('click', patMoss);
  $('btn-moss-berry').addEventListener('click', () => {
    const now = performance.now();
    mossAnim.bounceUntil = now + 950;
    mossAnim.happyUntil = now + 2200;
    mossAnim.hearts.push({ born: now, dx: -10 }, { born: now + 100, dx: 10 });
  });

  $('inp-focus-min').addEventListener('input', (e) => { cfg.focus_min = Math.max(5, Number(e.target.value) || 25); scheduleSave(); });
  $('inp-break-min').addEventListener('input', (e) => { cfg.break_min = Math.max(1, Number(e.target.value) || 5); scheduleSave(); });
  $('chk-focus-autobreak').addEventListener('change', (e) => { cfg.focus_auto_break = e.target.checked; scheduleSave(); });
  $('chk-focus-sound').addEventListener('change', (e) => { cfg.focus_sound = e.target.checked; scheduleSave(); });
  $('inp-city').addEventListener('input', (e) => { cfg.city = e.target.value.trim(); scheduleSave(); });
  $('sel-weather-unit').addEventListener('change', (e) => { cfg.weather_unit = e.target.value; scheduleSave(); });
  $('inp-github').addEventListener('input', (e) => { cfg.github_username = e.target.value.trim(); scheduleSave(); });
  $('inp-agenda-days').addEventListener('input', (e) => { cfg.agenda_days = Math.max(1, Math.min(7, Number(e.target.value) || 1)); scheduleSave(); });
  $('inp-rss-label').addEventListener('input', (e) => { cfg.rss_source_label = e.target.value; scheduleSave(); });
  $('inp-rss-url').addEventListener('input', (e) => { cfg.rss_url = e.target.value.trim(); scheduleSave(); });
  $('btn-add-rss').addEventListener('click', () => {
    cfg.rss_feeds = Array.isArray(cfg.rss_feeds) ? cfg.rss_feeds : [];
    cfg.rss_feeds.push({ label: 'Feed', url: '' });
    renderRssFeeds();
  });

  const bindStr = (id, key) => $(id).addEventListener('input', (e) => { cfg[key] = e.target.value.trim(); scheduleSave(); });
  bindStr('inp-freellm-url', 'freellm_url');
  bindStr('inp-freellm-key', 'freellm_api_key');
  bindStr('inp-freellm-model', 'freellm_model');
  bindStr('inp-freellm-voice', 'freellm_voice');
  bindStr('inp-ha-url', 'ha_url');
  bindStr('inp-ha-token', 'ha_token');
  bindStr('inp-matter-url', 'matter_hub_url');
  bindStr('inp-router-ip', 'router_ip');
  bindStr('inp-bt-mac', 'bt_speaker_mac');
  bindStr('inp-bt-name', 'bt_speaker_name');

  $('btn-sample-wall').addEventListener('click', () => sampleWallpaper(true));
  $('btn-save').addEventListener('click', () => saveConfig());
  $('btn-export').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(cfg, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'forest-mint-config.json';
    a.click();
    URL.revokeObjectURL(a.href);
  });

  const dlg = $('reset-dialog');
  $('btn-reset').addEventListener('click', () => dlg.showModal());
  dlg.addEventListener('close', async () => {
    const rv = dlg.returnValue;
    dlg.returnValue = '';
    if (rv === 'confirm') {
      const res = await fetch('/api/reset', { method: 'POST' });
      if (res.ok) {
        cfg = await res.json();
        hydrateForm();
        setStatus('Reset to defaults');
      }
    }
  });
}

async function sampleWallpaper(applyAuto) {
  try {
    const res = await fetch('/api/wallpaper-colors', { method: 'POST' });
    if (res.ok) {
      autoColors = await res.json();
      if (applyAuto) {
        cfg.theme = 'auto';
        renderThemeCards();
        scheduleSave();
      } else {
        updateLivePreview();
      }
    }
  } catch (_e) { }
}

function drawMossCanvas(now) {
  const cvs = $('moss-preview-canvas');
  const ctx = cvs.getContext('2d');
  ctx.clearRect(0, 0, cvs.width, cvs.height);

  const mc = cfg.moss || {};
  const sk = MOSS_SKINS[mc.skin] || MOSS_SKINS.terracotta;
  const sc = Number(mc.scale ?? 1.0);
  const hop = now < mossAnim.bounceUntil ? -Math.abs(Math.sin((mossAnim.bounceUntil - now) / 140)) * 14 : Math.sin(now / 450) * 2;

  ctx.save();
  ctx.translate(cvs.width / 2, cvs.height / 2 + 12);
  ctx.scale(sc, sc);

  // Ground shadow
  ctx.fillStyle = 'rgba(0, 0, 0, 0.32)';
  ctx.beginPath();
  ctx.ellipse(0, 26, 24, 5, 0, 0, Math.PI * 2);
  ctx.fill();

  ctx.translate(0, hop);

  // Sprout
  ctx.strokeStyle = sk.stem;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(0, -18);
  ctx.lineTo(0, -28);
  ctx.stroke();
  ctx.fillStyle = sk.leaf;
  ctx.beginPath();
  ctx.ellipse(-7, -30, 8, 4.5, -0.35, 0, Math.PI * 2);
  ctx.ellipse(7, -30, 8, 4.5, 0.35, 0, Math.PI * 2);
  ctx.fill();

  // Body
  ctx.fillStyle = sk.body;
  ctx.beginPath();
  ctx.roundRect(-24, -18, 48, 36, 12);
  ctx.fill();
  ctx.fillStyle = sk.highlight;
  ctx.beginPath();
  ctx.roundRect(-18, -16, 32, 6, 4);
  ctx.fill();

  // Eyes
  const isHappy = now < mossAnim.happyUntil;
  ctx.fillStyle = '#241916';
  if (isHappy) {
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = '#241916';
    for (const ex of [-9, 9]) {
      ctx.beginPath();
      ctx.arc(ex, -2, 4, Math.PI, 0);
      ctx.stroke();
    }
  } else {
    ctx.fillRect(-11, -5, 4.5, 6.5);
    ctx.fillRect(6.5, -5, 4.5, 6.5);
    ctx.fillStyle = '#fff';
    ctx.fillRect(-10, -4, 2, 2);
    ctx.fillRect(7.5, -4, 2, 2);
  }

  // Hearts
  mossAnim.hearts = mossAnim.hearts.filter((h) => now - h.born < 1200);
  for (const h of mossAnim.hearts) {
    const p = (now - h.born) / 1200;
    ctx.globalAlpha = 1 - p;
    ctx.fillStyle = '#ff8fa3';
    ctx.font = '14px sans-serif';
    ctx.fillText('♥', h.dx - 4, -34 - p * 22);
    ctx.globalAlpha = 1;
  }

  ctx.restore();
  requestAnimationFrame(drawMossCanvas);
}

async function init() {
  try {
    const res = await fetch('/api/config');
    cfg = await res.json();
    hydrateForm();
    wireEvents();
    requestAnimationFrame(drawMossCanvas);
    setStatus('Ready');
  } catch (_e) {
    setStatus('Disconnected');
  }
}

init();
