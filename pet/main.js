// Desktop-pet shell: a transparent, frameless, always-on-top window showing the avatar.
//
// Snapping rules (by request):
//   - only the BOTTOM of the pet snaps; horizontal movement stays free
//   - it can land on the taskbar edge, on another window's TOP edge, or on another window's
//     BOTTOM edge (nothing else)
//   - magnetic with hysteresis: it holds the edge until the cursor pulls away by RELEASE px
//   - after snapping to a window, releasing the mouse makes the pet follow that window
const { app, BrowserWindow, Menu, Tray, ipcMain, screen, session, dialog } = require('electron');
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const path = require('path');

// Settings: pet/settings.json first, then environment overrides, then defaults.
// The file is written by scripts/start-pet.ps1, by the sidebar panel, or by hand.
const SETTINGS_FILE = path.join(__dirname, 'settings.json');
let fileSettings = {};
try { fileSettings = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')) || {}; } catch { /* first run */ }

const REPO = process.env.PET_REPO || fileSettings.repo || path.resolve(__dirname, '..', 'mesh-avatar-studio');
const PROJECT = process.env.PET_PROJECT || fileSettings.project || 'sakura';
// The page and the avatar package are served from this process, so the pet needs no dev server
// and no repository at run time: only page/pet.html + page/pet.js + <project>.mavatar.
const PAGE_FILE = path.join(__dirname, 'page', 'pet.html');
const PAGE_SCRIPT = path.join(__dirname, 'page', 'pet.js');
const AVATAR_FILE = process.env.PET_AVATAR
  || path.join(REPO, 'projects', `${PROJECT}.mavatar`);
let pageBase = '';
const HELPER = path.join(__dirname, 'windows.ps1');

// One version for the whole bundle: the plugin passes its package.json version in PET_VERSION,
// so the panel, the menu and this log never drift apart.
const PET_VERSION = process.env.PET_VERSION || 'dev';
const ASPECT = 1.2;
let DEFAULT_HEIGHT = Math.round(Number(fileSettings.height) || 200);
const MIN_HEIGHT = 80;   // 96 x 80: small enough to sit in a corner, still clickable
const MAX_HEIGHT = 1200;
// Level used only when the pet is NOT snapped: free-floating, it must stay findable.
const TOP_LEVEL = 'floating';
const SNAP = 26;        // px: start snapping
const RELEASE = 80;     // px: pull away to let go
const STATE_VERSION = 2;

// Data lives next to the app so the log is always discoverable and always writable.
// Runtime data lives beside the log the plugin panel points at, independent of the Electron
// app name, so `%APPDATA%\dsh-2d-desktop-pet\pet.log` is always the right file.
const DATA_DIR = path.join(process.env.APPDATA || app.getPath('userData'), 'dsh-2d-desktop-pet');
const LOG_FILE = path.join(DATA_DIR, 'pet.log');
const PW_TMP = path.join(DATA_DIR, 'tmp');
for (const dir of [DATA_DIR, PW_TMP]) {
  try { fs.mkdirSync(dir, { recursive: true }); } catch { /* keep inherited paths */ }
}
const PW_ENV = { ...process.env, TEMP: PW_TMP, TMP: PW_TMP };

function log(message) {
  try { fs.appendFileSync(LOG_FILE, `${new Date().toISOString()} ${message}\n`); } catch { /* ignore */ }
}
log(`pet v${PET_VERSION} boot app=${__dirname} data=${DATA_DIR} exists=${fs.existsSync(DATA_DIR)} localappdata=${process.env.LOCALAPPDATA ? 'yes' : 'no'}`);

let win = null;
let control = null;
let tray = null;
let dragTimer = null;
let dragOffset = null;
let follow = null;            // { child } of the tracking helper
// Every helper this process started and has not reaped yet. `follow` alone is not enough: a
// killed helper's `exit` event arrives after the next helper was spawned, and clearing `follow`
// from that stale handler used to forget the live child, so the next kill missed it. Two helpers
// then fought over the same pet — one inserting it below the window (top snap), one above it
// (bottom snap) — and the overlap flickered at the tick rate.
const followChildren = new Set();
let followTarget = null;      // window being followed
let followOffset = null;      // pet x offset relative to that window
let followAnchor = 'bottom';  // which edge the pet hangs on: 'top' | 'bottom'
let lockedHeight = DEFAULT_HEIGHT;
let enforcing = false;
let micEnabled = fileSettings.mic === true;
// When a window is followed, become an owned window of it so both share one z-order layer:
// raising the window raises the pet, covering the window covers the pet. Default on.
let sameLayer = fileSettings.sameLayer !== false;
let petHwndHex = null;

// Magnetic state: value = window y that satisfies the snap, target = the window it belongs to.
const snap = { value: null, target: null, kind: null };

const stateFile = () => path.join(DATA_DIR, 'pet-bounds.json');
function loadState() {
  try {
    const value = JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
    if (value.version === STATE_VERSION && Number.isFinite(value.height)) return value;
  } catch { /* first run */ }
  return {};
}
function saveState() {
  if (!win || win.isDestroyed()) return;
  try {
    const [x, y] = win.getPosition();
    const [width, height] = win.getSize();
    fs.writeFileSync(stateFile(), JSON.stringify({ version: STATE_VERSION, x, y, width, height, sameLayer, mic: micEnabled }));
  } catch { /* non fatal */ }
}
let saveTimer = null;
function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => { saveTimer = null; saveState(); }, 400);
}
function flushSave() {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  saveState();
}

const clamp = (value, low, high) => Math.min(Math.max(value, low), Math.max(low, high));

// Win32 reports window rects in PHYSICAL pixels; Electron positions windows in DIP.
// On a 150% display the two differ by 1.5x, which put every snap in the wrong place.
const SCALE = () => {
  try { return screen.getPrimaryDisplay().scaleFactor || 1; } catch { return 1; }
};
function rectToDip(rect) {
  try {
    if (typeof screen.screenToDipRect === 'function') {
      const r = screen.screenToDipRect(null, { x: rect.x, y: rect.y, width: rect.w, height: rect.h });
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
    }
  } catch { /* fall through */ }
  const s = SCALE();
  return { x: Math.round(rect.x / s), y: Math.round(rect.y / s), w: Math.round(rect.w / s), h: Math.round(rect.h / s) };
}
// Other windows, refreshed in the background; enumerating costs a PowerShell start, so it
// must never run inside the drag loop.
let windowCache = [];
let refreshing = false;
let usedFallbackEnv = false;
function refreshWindows(useSystemEnv = false) {
  if (refreshing) return;
  refreshing = true;
  const child = spawn(
    'powershell',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', HELPER, '-Mode', 'list', '-ExcludePid', String(process.pid)],
    { windowsHide: true, env: useSystemEnv ? process.env : PW_ENV },
  );
  let out = '';
  let err = '';
  child.stdout.on('data', (chunk) => { out += chunk.toString('utf8'); });
  child.stderr.on('data', (chunk) => { err += chunk.toString('utf8'); });
  const settle = () => {
    refreshing = false;
    if (err.trim()) log(`helper stderr (${useSystemEnv ? 'system env' : 'custom temp'}): ${err.trim().slice(0, 200)}`);
    // The helper prints base64 JSON so the pipe stays ASCII whatever the code page is.
    let parsedRows = [];
    try {
      const raw = out.replace(/[^A-Za-z0-9+/=]/g, '');
      if (!raw) throw new Error('empty output');
      const json = Buffer.from(raw, 'base64').toString('utf8');
      const parsed = JSON.parse(json);
      const rows = Array.isArray(parsed) ? parsed : [parsed];
      parsedRows = rows
        .filter((row) => row && Number.isFinite(row.x) && Number.isFinite(row.y) && row.w > 0 && row.h > 0)
        .map((row) => ({ ...row, ...rectToDip(row) }));
    } catch (error) {
      log(`helper parse failed: ${error.message}`);
    }
    if (parsedRows.length) {
      windowCache = parsedRows;
      log(`windows cached: ${windowCache.length} scale=${SCALE()} sample=${JSON.stringify(windowCache[0])}`);
      return;
    }
    // The custom TEMP can be unwritable in some setups; retry once with the inherited one.
    if (!useSystemEnv && !usedFallbackEnv) {
      usedFallbackEnv = true;
      log('no windows from custom temp; retrying with system env');
      setTimeout(() => refreshWindows(true), 50);
    }
  };
  child.stdout.on('error', settle);
  child.on('close', settle);
  child.on('error', (error) => { refreshing = false; log(`helper spawn failed: ${error.message}`); });
}

/** Work area of the display the cursor is on. */
function cursorWorkArea() {
  return screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
}

/**
 * Vertical snapping: the pet's bottom edge can rest on the taskbar, on another window's
 * top edge, or on its bottom edge. Nothing else snaps.
 */
function bottomSnapCandidates(work, height) {
  const list = [{ edge: work.y + work.height, value: work.y + work.height - height, target: null, kind: 'taskbar' }];
  for (const target of windowCache) {
    list.push({ edge: target.y, value: target.y - height, target, kind: 'top' });
    list.push({ edge: target.y + target.h, value: target.y + target.h - height, target, kind: 'bottom' });
  }
  return list;
}

/** Magnetic drag placement: grab a bottom edge within SNAP, hold it until RELEASE. */
function dragPlace(x, y, width, height) {
  const work = cursorWorkArea();
  const maxX = work.x + work.width - width;
  const maxY = work.y + work.height - height;
  const nx = clamp(x, work.x, maxX);
  let ny = clamp(y, work.y, maxY);
  const bottom = ny + height;

  if (snap.value !== null && Math.abs(bottom - snap.value) > RELEASE) {
    log(`release bottom (was ${snap.value})`);
    snap.value = null;
    snap.target = null;
  }

  if (snap.value === null) {
    let best = null;
    for (const candidate of bottomSnapCandidates(work, height)) {
      // A snap that would push the pet off the work area is not usable (e.g. a window whose
      // top edge is closer to the screen top than the pet is tall).
      if (candidate.value < work.y || candidate.value > maxY) continue;
      const distance = Math.abs(bottom - candidate.edge);
      if (distance <= SNAP && (!best || distance < best.distance)) best = { ...candidate, distance };
    }
    if (best) {
      snap.value = best.edge;
      snap.target = best.target;
      snap.kind = best.kind;
      log(`grab bottom -> ${best.edge} (${best.target ? best.target.title : 'taskbar'})`);
    }
  }

  if (snap.value !== null) ny = clamp(snap.value - height, work.y, maxY);
  else ny = clamp(ny, work.y, maxY);
  return { x: Math.round(nx), y: Math.round(ny), target: snap.target };
}

/** Plain placement (no snapping) used for resizing, startup and following. */
function placeInArea(x, y, width, height) {
  const work = screen.getDisplayNearestPoint({ x: x + width / 2, y: y + height / 2 }).workArea;
  return {
    x: Math.round(clamp(x, work.x, work.x + work.width - width)),
    y: Math.round(clamp(y, work.y, work.y + work.height - height)),
    target: null,
  };
}

function petHwnd() {
  if (!win || win.isDestroyed()) return null;
  if (!petHwndHex) {
    try {
      const buffer = win.getNativeWindowHandle();
      const value = buffer.length >= 8 ? buffer.readBigUInt64LE(0) : BigInt(buffer.readUInt32LE(0));
      petHwndHex = value.toString(16);
    } catch (error) {
      log(`hwnd read failed: ${error.message}`);
      return null;
    }
  }
  return petHwndHex;
}

// "Same layer": Windows refuses cross-process ownership (SetWindowLongPtr returns 0), so the
// pet is instead parked directly below the followed window in the z order and that placement
// is re-asserted while following. Whoever covers the window then covers the pet as well.
/**
 * The panel and the tray both own settings.json; this process must follow edits made while it
 * runs, otherwise a switch flipped in the panel would only apply after a restart.
 */
let lastSettingsRaw = null;
function writeSettingsFile(patch) {
  try {
    const current = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')) || {};
    const next = { ...current, ...patch };
    fs.writeFileSync(SETTINGS_FILE, JSON.stringify(next, null, 2) + '\n', 'utf8');
    lastSettingsRaw = JSON.stringify(next, null, 2) + '\n';
  } catch (error) {
    log('settings write failed ' + (error?.message || error));
  }
}

function watchSettings() {
  try {
    lastSettingsRaw = fs.readFileSync(SETTINGS_FILE, 'utf8');
  } catch {
    lastSettingsRaw = null;
  }
  setInterval(() => {
    let raw = null;
    try {
      raw = fs.readFileSync(SETTINGS_FILE, 'utf8');
    } catch {
      return;
    }
    if (raw === lastSettingsRaw) return;
    lastSettingsRaw = raw;
    let next = null;
    try {
      next = JSON.parse(raw);
    } catch {
      return; // half-written file, try again on the next tick
    }
    if (!next || typeof next !== 'object') return;
    if (typeof next.sameLayer === 'boolean' && next.sameLayer !== sameLayer) {
      sameLayer = next.sameLayer;
      applyLayerOrder();
      if (followTarget) spawnFollow();
      log(`settings: sameLayer=${sameLayer}`);
    }
    if (typeof next.mic === 'boolean' && next.mic !== micEnabled) {
      setMic(next.mic);
      log(`settings: mic=${next.mic}`);
    }
    const height = Number(next.height);
    if (Number.isFinite(height) && Math.round(height) !== lockedHeight) {
      // A default-size change from the panel: it becomes the reset target as well.
      DEFAULT_HEIGHT = Math.round(height);
      applyHeight(height);
      log(`settings: height=${Math.round(height)}`);
    }
  }, 1500);
}

function applyLayerOrder() {
  // `closed` fires after the window object is already destroyed: calling setAlwaysOnTop then
  // throws "Object has been destroyed", which aborted the quit sequence.
  if (!win || win.isDestroyed()) return;
  // The cached state is invalid after any forced change (restore from minimise, toggling the
  // setting): mark it unknown so the next follow tick re-asserts the order.
  layerTopmost = null;
  if (followTarget && sameLayer) {
    // Snapped: the pet joins the window's band, so anything above that window covers both.
    win.setAlwaysOnTop(false);
    return;
  }
  // Free-floating: keep it findable instead of losing it behind other windows.
  win.setAlwaysOnTop(true, TOP_LEVEL);
  layerTopmost = true;
}

function killFollowChild() {
  for (const child of followChildren) {
    try { child.kill(); } catch { /* already gone */ }
  }
  followChildren.clear();
  follow = null;
}

function spawnFollow() {
  killFollowChild();
  if (!win || win.isDestroyed() || !followTarget || !followTarget.id) return;
  const args = [
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', HELPER,
    '-Mode', 'track', '-Target', followTarget.id, '-ParentPid', String(process.pid),
  ];
  const pet = sameLayer ? petHwnd() : null;
  if (pet) {
    args.push('-KeepAbove', pet);
    // Top-edge snapping keeps the pet one layer below the window; the bottom edge is handled
    // by the topmost band instead (see keepLayerAboveWindow).
    if (followAnchor === 'top') args.push('-Below', '1');
  }
  log(`follow ${followTarget.title} offset ${followOffset.x},${followOffset.y} sameLayer=${sameLayer}`);

  const child = spawn('powershell', args, { windowsHide: true, env: PW_ENV });
  followChildren.add(child);
  follow = { child };
  const release = () => {
    followChildren.delete(child);
    // Only the helper that is still current may clear the handle: a stale exit must not
    // forget the helper that replaced it.
    if (follow && follow.child === child) follow = null;
  };
  let lastZLog = 0;
  let buffer = '';
  child.stdout.on('data', (chunk) => {
    buffer += chunk.toString('utf8');
    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (!line) continue;
      if (line === 'GONE') { log('follow target gone'); stopFollow(); return; }
      if (line.charAt(0) === 'Z') {
        // Rate-limited: a window that keeps re-raising itself would otherwise write one line
        // every tick and bury the rest of the log.
        const now = Date.now();
        if (now - lastZLog > 2000) {
          lastZLog = now;
          log('z-order fallback: ' + line.slice(1));
        }
        continue;
      }
      if (line === 'MIN') {
        // Follow the window into the taskbar: minimise the pet with it, and only on the
        // transition, so a manual restore by the user is not fought over every tick.
        if (win && !win.isMinimized()) {
          win.minimize();
          log('target minimised -> pet minimised');
        }
        continue;
      }
      const parts = line.split(',').map(Number);
      if (parts.length < 4 || !parts.every(Number.isFinite) || !win || !follow || !followOffset) continue;
      // A minimised window reports around -32000; never position from that.
      if (parts[0] < -10000 || parts[1] < -10000) continue;
      if (win.isMinimized()) {
        win.restore();
        applyLayerOrder();
        log('target restored -> pet restored');
      }
      const dip = rectToDipPoint(parts);
      const { x: tx, y: ty } = dip;

      const prev = follow.prev;
      follow.prev = { x: tx, y: ty, w: dip.w, h: dip.h };
      if (!prev) {
        keepLayerAboveWindow(dip);
        continue;
      }

      const sizeChanged = prev.w !== dip.w || prev.h !== dip.h;
      const dx = tx - prev.x;
      const dy = ty - prev.y;

      if (sizeChanged) {
        // Maximise / fullscreen / resize: keep the horizontal position, but re-anchor Y to the
        // snapped edge so the pet still hangs on the window's bottom (or top) edge.
        const [px] = win.getPosition();
        const { width, height } = win.getBounds();
        const wantY = followAnchor === 'top' ? ty - height : ty + dip.h - height;
        const placed = placeInArea(px, wantY, width, height);
        win.setPosition(placed.x, placed.y);
        log(`target resized ${Math.round(dip.w)}x${Math.round(dip.h)} -> y=${placed.y} (x kept ${px})`);
      } else if (dx || dy) {
        // Pure move: shift by the same delta, which keeps the snapped edge exactly.
        const [px, py] = win.getPosition();
        const { width, height } = win.getBounds();
        const placed = placeInArea(px + dx, py + dy, width, height);
        win.setPosition(placed.x, placed.y);
      }
      keepLayerAboveWindow(dip);
    }
  });
  child.on('exit', release);
  child.on('error', (error) => {
    log(`follow spawn failed: ${error.message}`);
    release();
  });
}

/** Convert one helper line [x, y, w, h] from physical pixels to DIP. */
function rectToDipPoint(parts) {
  try {
    if (typeof screen.screenToDipRect === 'function') {
      const r = screen.screenToDipRect(null, { x: parts[0], y: parts[1], width: parts[2], height: parts[3] });
      return { x: r.x, y: r.y, w: r.width, h: r.height };
    }
  } catch { /* fall through */ }
  const s = SCALE();
  return { x: parts[0] / s, y: parts[1] / s, w: parts[2] / s, h: parts[3] / s };
}

// Whether the pet is currently pushed to TOPMOST because it overlaps its window.
let layerTopmost = null;

/**
 * Layer rule: the pet shares the window's band — never topmost.
 *
 * The pet is inserted directly above the followed window (below it for a top-edge snap), so it
 * is drawn over that window while any window opened later still covers both. A topmost pet
 * would escape that hierarchy; a pet left in the normal stack would be covered by the window it
 * belongs to. This function only guarantees the pet is out of the topmost band.
 */
function keepLayerAboveWindow(targetRect) {
  if (!win || win.isDestroyed() || !sameLayer) return;
  if (layerTopmost !== false) {
    layerTopmost = false;
    win.setAlwaysOnTop(false);
    log(followAnchor === 'top' ? 'layer below-window (top snap)' : 'layer same-band, above window');
  }
}

function startFollow(target, offset, kind) {
  followAnchor = kind || 'bottom';
  layerTopmost = null;
  followTarget = target;
  followOffset = offset;
  applyLayerOrder();
  spawnFollow();
}

function stopFollow() {
  layerTopmost = null;
  killFollowChild();
  followTarget = null;
  followOffset = null;
  applyLayerOrder();
  if (win && !win.isDestroyed() && win.isMinimized()) {
    win.restore();
    log('pet restored after follow ended');
  }
}

function applyHeight(height) {
  if (!win || win.isDestroyed()) return;
  const work = cursorWorkArea();
  const maxFit = Math.min(MAX_HEIGHT, Math.floor(work.height), Math.floor(work.width / ASPECT));
  const h = Math.round(clamp(height, MIN_HEIGHT, Math.max(MIN_HEIGHT, maxFit)));
  const w = Math.round(h * ASPECT);
  const bounds = win.getBounds();
  const placed = placeInArea(
    Math.round(bounds.x + bounds.width / 2 - w / 2),
    Math.round(bounds.y + bounds.height / 2 - h / 2),
    w, h,
  );
  lockedHeight = h;
  enforcing = true;
  win.setBounds({ x: placed.x, y: placed.y, width: w, height: h });
  enforcing = false;
  saveState();
  if (control && !control.isDestroyed()) control.webContents.send('size:changed', { height: h, width: w });
}

/**
 * Serves the bundled page and the packed avatar on 127.0.0.1.
 *
 * The renderer only needs three files, so a 40-line static server replaces the repository's
 * Vite dev server. Same-origin also keeps loadMeshAvatar() happy, which refuses cross-origin
 * sources.
 */
function startPageServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const send = (status, type, body) => {
        res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
        res.end(body);
      };
      try {
        if (url.pathname === '/' || url.pathname === '/pet.html') {
          send(200, 'text/html; charset=utf-8', fs.readFileSync(PAGE_FILE));
          return;
        }
        if (url.pathname === '/pet.js') {
          send(200, 'text/javascript; charset=utf-8', fs.readFileSync(PAGE_SCRIPT));
          return;
        }
        if (url.pathname === '/avatar.mavatar') {
          if (!fs.existsSync(AVATAR_FILE)) {
            send(404, 'text/plain; charset=utf-8', 'avatar package missing: ' + AVATAR_FILE);
            return;
          }
          send(200, 'application/octet-stream', fs.readFileSync(AVATAR_FILE));
          return;
        }
        send(404, 'text/plain; charset=utf-8', 'not found');
      } catch (error) {
        send(500, 'text/plain; charset=utf-8', String(error.message || error));
      }
    });
    server.on('error', (error) => {
      log('page server failed ' + error.message);
      resolve('');
    });
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      log(`page server on 127.0.0.1:${port} avatar=${AVATAR_FILE}`);
      resolve(`http://127.0.0.1:${port}`);
    });
  });
}

function setMic(enabled) {
  micEnabled = enabled;
  if (win && !win.isDestroyed()) win.webContents.send('pet:mic', enabled);
  writeSettingsFile({ mic: enabled });
}

function openControl() {
  if (control && !control.isDestroyed()) { control.show(); control.focus(); return; }
  const [x, y] = win ? win.getPosition() : [240, 240];
  const work = screen.getDisplayNearestPoint({ x, y }).workArea;
  control = new BrowserWindow({
    width: 340, height: 132,
    x: clamp(x, work.x, work.x + work.width - 340),
    y: clamp(y - 148, work.y, work.y + work.height - 132),
    frame: false, resizable: false, minimizable: false, maximizable: false,
    alwaysOnTop: true, skipTaskbar: true, backgroundColor: '#1b1e26', show: false,
    webPreferences: {
      preload: path.join(__dirname, 'control-preload.js'),
      contextIsolation: true, nodeIntegration: false,
    },
  });
  control.setAlwaysOnTop(true, 'screen-saver');
  control.loadFile(path.join(__dirname, 'control.html'));
  control.once('ready-to-show', () => control.show());
  control.on('closed', () => { control = null; });
}

/** Tray icon: a rescue hatch only — bring the pet to the front, or quit. */
function createTray() {
  if (tray) return;
  const iconPath = path.join(__dirname, 'assets', 'tray.png');
  if (!fs.existsSync(iconPath)) {
    log('tray icon missing ' + iconPath);
    return;
  }
  try {
    tray = new Tray(iconPath);
  } catch (error) {
    log('tray failed ' + (error?.message || error));
    return;
  }
  tray.setToolTip(`2D 窗口桌宠 v${PET_VERSION}`);
  refreshTray();
  tray.on('click', () => {
    if (win && !win.isDestroyed()) {
      win.show();
      win.moveTop();
    }
  });
  log('tray ready');
}

/**
 * One menu, built on demand.
 *
 * The same-layer switch appears here with the SAME name and polarity as in the panel, so the
 * tick can never disagree with the setting. Rebuilding on every change (and before each popup)
 * is what keeps the tick current: a template built once would keep its original `checked`.
 */
function trayMenu() {
  return Menu.buildFromTemplate([
    { label: `桌宠 v${PET_VERSION}`, enabled: false },
    { type: 'separator' },
    // One setting, two states: radio items cannot both be ticked, so the two names can never
    // disagree. "置顶" is simply the off state of "吸附后与窗口同层".
    { label: '吸附后与窗口同层', type: 'radio', checked: sameLayer, click: () => setSameLayer(true, 'tray') },
    { label: '置顶（不与窗口同层）', type: 'radio', checked: !sameLayer, click: () => setSameLayer(false, 'tray') },
    { type: 'separator' },
    { label: '退出桌宠', click: () => app.quit() },
  ]);
}

function refreshTray() {
  if (!tray) return;
  tray.setContextMenu(trayMenu());
  tray.setToolTip(`2D 窗口桌宠 v${PET_VERSION} · ${sameLayer ? '同层' : '置顶'}`);
}

/** The single place that changes the layer setting, whichever surface asked for it. */
function setSameLayer(value, source) {
  if (value === sameLayer) return;
  sameLayer = value;
  applyLayerOrder();
  if (followTarget) spawnFollow();
  saveState();
  writeSettingsFile({ sameLayer });
  refreshTray();
  log(`${source}: sameLayer=${sameLayer}`);
}

function buildMenu() {
  return Menu.buildFromTemplate([
    { label: `桌宠 v${PET_VERSION}`, enabled: false },
    { type: 'separator' },
    { label: '跟随麦克风', type: 'checkbox', checked: micEnabled, click: (item) => setMic(item.checked) },
    { type: 'separator' },
    // Same two-state setting as the tray, so the pet's own menu cannot contradict it either.
    { label: '吸附后与窗口同层', type: 'radio', checked: sameLayer, click: () => setSameLayer(true, 'menu') },
    { label: '置顶（不与窗口同层）', type: 'radio', checked: !sameLayer, click: () => setSameLayer(false, 'menu') },
    { type: 'separator' },
    { label: '调整大小…', click: openControl },
    { label: '还原大小', click: () => applyHeight(DEFAULT_HEIGHT) },
    { type: 'separator' },
    {
      label: follow ? '停止跟随窗口' : `可吸附窗口：${windowCache.length}`,
      enabled: Boolean(follow),
      click: () => stopFollow(),
    },
    { label: '重新加载', click: () => win && win.reload() },
    { type: 'separator' },
    { label: '退出桌宠', click: () => app.quit() },
  ]);
}

async function createWindow() {
  pageBase = await startPageServer();
  const state = loadState();
  if (typeof state.sameLayer === 'boolean') sameLayer = state.sameLayer;
  // The panel's "默认大小" is the size to start with; the remembered size is only a fallback for
  // installs that never set one.
  lockedHeight = Math.round(clamp(DEFAULT_HEIGHT || state.height, MIN_HEIGHT, MAX_HEIGHT));
  const width = Math.round(lockedHeight * ASPECT);
  const placed = placeInArea(state.x ?? 240, state.y ?? 240, width, lockedHeight);

  win = new BrowserWindow({
    x: placed.x, y: placed.y, width, height: lockedHeight,
    transparent: true, frame: false, hasShadow: false,
    resizable: false, maximizable: false, minimizable: false, fullscreenable: false,
    alwaysOnTop: false, skipTaskbar: true, backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false, backgroundThrottling: false,
    },
  });
  win.setResizable(false);
  win.setMenuBarVisibility(false);

  win.on('resize', () => {
    if (enforcing || !win) return;
    const [w, h] = win.getSize();
    if (w === Math.round(lockedHeight * ASPECT) && h === lockedHeight) return;
    const [px, py] = win.getPosition();
    enforcing = true;
    win.setBounds({ x: px, y: py, width: Math.round(lockedHeight * ASPECT), height: lockedHeight });
    enforcing = false;
  });

  if (!pageBase) {
    await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(
      '<body style="margin:0;font:14px sans-serif;background:#111;color:#eee;display:grid;place-items:center;height:100vh;text-align:center">' +
      '<div>页面服务启动失败<br><small>查看 ' + LOG_FILE + '</small></div></body>'));
  } else {
    const pageUrl = `${pageBase}/pet.html?avatar=/avatar.mavatar&bg=transparent&fit=contain&idle=1`;
    const loaded = await win.loadURL(pageUrl).then(() => true).catch((error) => {
      log('page load failed ' + (error?.message || error));
      return false;
    });
    if (!loaded) {
      const hint = fs.existsSync(AVATAR_FILE) ? '形象包解析失败' : '缺少形象包：' + AVATAR_FILE;
      await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(
        '<body style="margin:0;font:13px sans-serif;background:#111;color:#eee;display:grid;place-items:center;height:100vh;text-align:center">' +
        '<div>' + hint + '<br><small>在插件面板里点「启动桌宠」会重新打包</small></div></body>'));
    }
    win.webContents.insertCSS('html,body{background:transparent !important;overflow:hidden} canvas{display:block}');
    // A free-floating pet stays topmost and findable; snapping changes this to the window's band.
    applyLayerOrder();
    win.moveTop();
    if (micEnabled) win.webContents.send('pet:mic', true);
  }

  win.webContents.on('render-process-gone', (_event, details) => {
    log('renderer gone ' + JSON.stringify(details || {}));
  });
  win.webContents.on('did-fail-load', (_event, code, description) => {
    log(`did-fail-load ${code} ${description}`);
  });
  win.on('unresponsive', () => log('window unresponsive'));
  win.on('moved', scheduleSave);
  // `close` still has a live window: persist the final position before the object is destroyed.
  win.on('close', () => { flushSave(); });
  win.on('closed', () => {
    log('window closed');
    // Drop the handle first: every cleanup below then sees "no window" instead of a destroyed
    // one, which used to throw from applyLayerOrder and abort the rest of the shutdown.
    win = null;
    stopDrag();
    stopFollow();
    if (control && !control.isDestroyed()) control.close();
  });
}

function stopDrag() {
  if (dragTimer) clearInterval(dragTimer);
  dragTimer = null;
  dragOffset = null;
  flushSave();
}

ipcMain.on('pet:drag-start', () => {
  if (!win || dragTimer) return;
  stopFollow();
  refreshWindows();
  snap.value = null;
  snap.target = null;
  const cursor = screen.getCursorScreenPoint();
  const [wx, wy] = win.getPosition();
  dragOffset = { x: cursor.x - wx, y: cursor.y - wy };
  dragTimer = setInterval(() => {
    if (!win || !dragOffset) return;
    const point = screen.getCursorScreenPoint();
    const { width, height } = win.getBounds();
    const placed = dragPlace(point.x - dragOffset.x, point.y - dragOffset.y, width, height);
    win.setPosition(placed.x, placed.y);
  }, 16);
});

ipcMain.on('pet:drag-end', () => {
  stopDrag();
  if (!snap.target || !win) return;
  const [px, py] = win.getPosition();
  startFollow(snap.target, { x: px - snap.target.x }, snap.kind);
});

ipcMain.on('pet:menu', () => { refreshWindows(); if (win) buildMenu().popup({ window: win }); });

ipcMain.on('pet:state', (_event, state) => {
  const mic = state && state.mic;
  if (mic === 'on') { micEnabled = true; return; }
  if (mic === 'blocked' || mic === 'unavailable') {
    micEnabled = false;
    dialog.showMessageBox(win, {
      type: 'warning',
      title: '麦克风',
      message: mic === 'blocked' ? '麦克风访问被拒绝' : '麦克风不可用',
      detail: '请在 Windows 设置 → 隐私 → 麦克风 里允许本应用使用麦克风，然后重新勾选「跟随麦克风」。',
      buttons: ['好'],
    }).catch(() => undefined);
  }
});

ipcMain.handle('size:get', () => ({ height: lockedHeight, width: Math.round(lockedHeight * ASPECT), min: MIN_HEIGHT, max: MAX_HEIGHT, def: DEFAULT_HEIGHT }));
ipcMain.on('size:set', (_e, height) => { if (Number.isFinite(Number(height))) applyHeight(Number(height)); });
ipcMain.on('size:reset', () => applyHeight(DEFAULT_HEIGHT));
ipcMain.on('control:close', () => { if (control && !control.isDestroyed()) control.close(); });

app.whenReady().then(() => {
  refreshWindows();
  setInterval(refreshWindows, 4000);
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => callback(permission === 'media'));
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => permission === 'media');
  log('pet started');
  watchSettings();
  return createWindow().then(() => {
    createTray();
  });
});
app.on('window-all-closed', () => app.quit());
// Never leave a tracking helper behind: it would keep re-ordering windows after the pet is gone.
app.on('before-quit', () => {
  killFollowChild();
});
