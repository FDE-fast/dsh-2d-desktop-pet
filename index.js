// Host half: an HTTP service the panel talks to, plus the Electron shell it launches.
//
// Routes (all under /dsh-2d-desktop-pet):
//   GET  status    -> { running, pid, settings, detected, electron, version, logPath }
//   GET  settings  -> the merged settings
//   POST settings  -> merge a JSON patch and persist it
//   POST start     -> launch the Electron shell (detached) and return status
//   POST stop      -> terminate it
//   POST electron  -> download the Electron runtime in the background
//   GET  log       -> the last lines of the shell log
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, copyFileSync, statSync, unlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const name = 'dsh-2d-desktop-pet';
export const inject = ['webServer'];

const ROUTE = '/dsh-2d-desktop-pet';
const here = dirname(fileURLToPath(import.meta.url));

// Reported through `GET status` so a running instance can prove which implementation it loaded:
// a host that still answers with the previous marker is serving stale code.
const EXPORT_FLOW = 'single-dialog+name+no-second-window';

// One version for the whole bundle: the plugin, the panel and the Electron shell all report
// the version declared in package.json.
function readVersion() {
  try {
    return JSON.parse(readFileSync(join(here, 'package.json'), 'utf8')).version || '0.0.0';
  } catch {
    return '0.0.0';
  }
}
const VERSION = readVersion();
const PET_DIR = join(here, 'pet');
const PAGE_DIR = join(PET_DIR, 'page');
const SETTINGS_FILE = join(PET_DIR, 'settings.json');
const ELECTRON_DEFAULT = join(here, 'electron', 'runtime', 'electron.exe');
const APPDATA = process.env.APPDATA || here;
const LOG_FILE = join(APPDATA, 'dsh-2d-desktop-pet', 'pet.log');
const PID_FILE = join(APPDATA, 'dsh-2d-desktop-pet', 'pet.pid');

const DEFAULTS = {
  repo: '',
  project: '',
  electron: '',
  node: '',
  height: 200,
  sameLayer: true,
  mic: false,
};

let child = null;

function readSettings() {
  let stored = {};
  try {
    stored = JSON.parse(readFileSync(SETTINGS_FILE, 'utf8')) || {};
  } catch {
    /* first run */
  }
  return { ...DEFAULTS, ...stored };
}

function writeSettings(patch) {
  const next = { ...readSettings(), ...(patch || {}) };
  for (const key of ['height']) {
    const value = Number(next[key]);
    next[key] = Number.isFinite(value) ? value : DEFAULTS[key];
  }
  for (const key of ['sameLayer', 'mic']) next[key] = next[key] !== false;
  try {
    writeFileSync(SETTINGS_FILE, JSON.stringify(next, null, 2) + '\n', 'utf8');
  } catch (error) {
    throw new Error(`cannot write settings: ${error.message}`);
  }
  return next;
}

function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

/** Host-side log line: the plugin has no pet logger, only the Cordis context logger. */
function note(ctx, message) {
  try {
    ctx?.logger?.info?.(`[2D窗口桌宠] ${message}`);
  } catch {
    /* logging is optional */
  }
}

/**
 * A failure carries two strings: what to show the user, and a prompt the user can hand to an
 * assistant so it fixes the actual problem instead of guessing.
 */
function fail(message, prompt) {
  const error = new Error(message);
  error.prompt = prompt;
  return error;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 64 * 1024) reject(new Error('body too large'));
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (error) {
        reject(new Error(`bad json: ${error.message}`));
      }
    });
    req.on('error', reject);
  });
}

/** The avatar page must live inside the checkout so the dev server can serve it. */
function syncPage(repo) {
  const target = join(repo, 'work', 'pet');
  mkdirSync(target, { recursive: true });
  for (const file of readdirSync(PAGE_DIR)) {
    copyFileSync(join(PAGE_DIR, file), join(target, file));
  }
  return target;
}

/** Finds an Electron runtime without asking the user to download one.
 *
 * DSH ships a plain Electron distribution in `<home>/.dsh/electron`; the copy this plugin may
 * have downloaded once also works, as does an electron.exe that hosts the current process.
 */
function electronCandidates(settings) {
  const home = process.env.USERPROFILE || process.env.HOME || '';
  const dshHome = process.env.DSH_HOME || join(home, '.dsh');
  const list = [
    settings.electron,
    join(dshHome, 'electron', 'electron.exe'),
    ELECTRON_DEFAULT,
    join(process.env.LOCALAPPDATA || '', 'Programs', 'electron', 'electron.exe'),
  ];
  const execPath = process.execPath || '';
  if (/electron(\.exe)?$/i.test(execPath)) list.push(execPath);
  return list.filter((item) => typeof item === 'string' && item.length > 0);
}

function electronPath(settings) {
  for (const candidate of electronCandidates(settings)) {
    try {
      if (existsSync(candidate)) return candidate;
    } catch {
      /* unreadable path, try the next */
    }
  }
  return '';
}

/** Finds a Node executable for the dev server the shell starts on demand. */
function nodePath(settings) {
  const home = process.env.USERPROFILE || process.env.HOME || '';
  const dshHome = process.env.DSH_HOME || join(home, '.dsh');
  const candidates = [
    settings.node,
    join(process.env.ProgramFiles || 'C:\\Program Files', 'nodejs', 'node.exe'),
    join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'nodejs', 'node.exe'),
    join(process.env.LOCALAPPDATA || '', 'Programs', 'nodejs', 'node.exe'),
  ];
  // DSH ships Node inside its runtime folder: <home>/.dsh/dsh-runtimes/*/dependencies/node/bin
  try {
    for (const runtime of readdirSync(join(dshHome, 'dsh-runtimes'), { withFileTypes: true })) {
      if (!runtime.isDirectory()) continue;
      candidates.push(join(dshHome, 'dsh-runtimes', runtime.name, 'dependencies', 'node', 'bin', 'node.exe'));
    }
  } catch {
    /* no bundled runtimes */
  }
  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      if (existsSync(candidate)) return candidate;
    } catch {
      /* try the next */
    }
  }
  return '';
}

// --- auto discovery ------------------------------------------------------------------
// A mesh-avatar-studio checkout is recognised by package.json + projects/. The search is
// bounded: a few well-known folders, two levels deep, cached for ten seconds.
let detectedCache = { at: 0, value: null };

function looksLikeRepo(dir) {
  try {
    if (!existsSync(join(dir, 'package.json'))) return false;
    return existsSync(join(dir, 'projects'));
  } catch {
    return false;
  }
}

function scanForRepo() {
  const home = process.env.USERPROFILE || process.env.HOME || '';
  const roots = [
    process.cwd(),
    join(here, '..'),
    join(here, '..', '..'),
    join(home, 'Desktop'),
    join(home, 'Documents'),
    join(home, 'Downloads'),
    home,
  ].filter(Boolean);

  const found = [];
  const consider = (dir) => {
    if (dir && !found.includes(dir) && looksLikeRepo(dir)) found.push(dir);
  };

  for (const root of roots) {
    consider(root);
    let entries = [];
    try {
      entries = readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      const path = join(root, entry.name);
      consider(path);
      let sub = [];
      try {
        sub = readdirSync(path, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const inner of sub) {
        if (!inner.isDirectory() || inner.name.startsWith('.') || inner.name === 'node_modules') continue;
        if (inner.name.toLowerCase().includes('mesh-avatar')) consider(join(path, inner.name));
      }
    }
  }

  // A directory actually named mesh-avatar-studio wins over an incidental match.
  found.sort((a, b) => {
    const score = (dir) => (dir.toLowerCase().includes('mesh-avatar-studio') ? 0 : 1);
    return score(a) - score(b);
  });
  return found;
}

function listProjects(repo) {
  if (!repo) return [];
  let entries = [];
  try {
    entries = readdirSync(join(repo, 'projects'), { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => {
      const path = join(repo, 'projects', entry.name);
      const ready = existsSync(join(path, 'rig.json')) && existsSync(join(path, 'built'));
      let at = 0;
      try {
        at = statSync(path).mtimeMs;
      } catch {
        /* ignore */
      }
      return { name: entry.name, ready, at };
    })
    .filter((project) => project.ready)
    .sort((a, b) => b.at - a.at);
}

function detect() {
  const now = Date.now();
  if (detectedCache.value && now - detectedCache.at < 10_000) return detectedCache.value;
  const settings = readSettings();
  const repos = [];
  if (settings.repo && looksLikeRepo(settings.repo)) repos.push(settings.repo);
  for (const repo of scanForRepo()) if (!repos.includes(repo)) repos.push(repo);
  const repo = repos[0] || '';
  const projects = listProjects(repo).map((project) => project.name);
  const saved = settings.project && projects.includes(settings.project) ? settings.project : '';
  const project = saved || projects[0] || '';
  const value = { repos, repo, projects, project };
  detectedCache = { at: now, value };
  return value;
}

/** The tracked child, or the pid file left by an earlier plugin generation. */
function currentPid() {
  if (child && child.exitCode === null) return child.pid ?? null;
  try {
    const pid = Number(readFileSync(PID_FILE, 'utf8'));
    if (Number.isFinite(pid) && pid > 0) {
      process.kill(pid, 0); // throws when the process is gone
      return pid;
    }
  } catch {
    /* not running */
  }
  return null;
}

function running() {
  return currentPid() !== null;
}

/** Finds a Python executable for tools/new-project.py. */
function pythonPath(settings) {
  const home = process.env.USERPROFILE || process.env.HOME || '';
  const dshHome = process.env.DSH_HOME || join(home, '.dsh');
  const bundled = [];
  try {
    for (const runtime of readdirSync(join(dshHome, 'dsh-runtimes'), { withFileTypes: true })) {
      if (!runtime.isDirectory()) continue;
      bundled.push(join(dshHome, 'dsh-runtimes', runtime.name, 'dependencies', 'python', 'python.exe'));
    }
  } catch {
    /* no bundled runtimes */
  }
  // A real executable before a bare command name: on Windows a bare `python` may be the
  // Microsoft Store alias, which exits non-zero without running anything.
  const absolute = [settings.python, ...bundled, 'C:\\Python312\\python.exe'].filter(Boolean);
  for (const candidate of absolute) {
    if (!candidate.includes('\\')) continue;
    try {
      if (existsSync(candidate)) return candidate;
    } catch {
      /* try the next */
    }
  }
  return 'python';
}

/** Width, height and alpha presence from a PNG header, without an image library. */
function pngInfo(buffer) {
  if (!buffer || buffer.length < 33) return null;
  if (buffer.readUInt32BE(0) !== 0x89504e47 || buffer.readUInt32BE(4) !== 0x0d0a1a0a) return null;
  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  const colorType = buffer[25];
  return { width, height, alpha: colorType === 4 || colorType === 6 };
}

/** Python environment for the repository's tools: its own deps first, then ours. */
function pythonEnv(repo) {
  const parts = [join(here, 'pet')];
  for (const deps of [join(here, 'pydeps'), join(repo, '.pydeps'), join(repo, '..', '.pydeps')]) {
    if (existsSync(deps)) parts.push(deps);
  }
  if (process.env.PYTHONPATH) parts.push(process.env.PYTHONPATH);
  return { ...process.env, PYTHONPATH: parts.join(';') };
}

/** build-layers.py needs OpenCV. Report a clear instruction when it is missing. */
let depsReady = null;
function ensurePythonDeps(repo, python) {
  if (depsReady !== null) return depsReady;
  const check = spawnSync(python, ['-c', 'import cv2, numpy'], {
    env: pythonEnv(repo), encoding: 'utf8', timeout: 120_000, windowsHide: true,
  });
  depsReady = check.status === 0
    ? { ok: true }
    : {
        ok: false,
        detail: '仓库的 tools/build-layers.py 需要 OpenCV。请在仓库里执行 pip install opencv-python numpy，'
          + '或把已安装的目录放到插件旁的 pydeps/ 下。',
      };
  return depsReady;
}

function readBinary(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('图片太大（上限 32 MB）'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/** Cards the user removed from the panel. Deleting the folder itself is blocked by the sandbox. */
const HIDDEN_FILE = join(PET_DIR, 'hidden.json');

function readHidden() {
  try {
    const list = JSON.parse(readFileSync(HIDDEN_FILE, 'utf8'));
    return Array.isArray(list) ? list.filter((item) => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

function writeHidden(list) {
  mkdirSync(PET_DIR, { recursive: true });
  writeFileSync(HIDDEN_FILE, JSON.stringify([...new Set(list)], null, 2) + '\n', 'utf8');
}

/** The avatar that ships with the plugin: it cannot be deleted. */
const DEFAULT_PROJECT = 'sakura';
const NAMES_FILE = join(PET_DIR, 'names.json');

/** Display names live beside the plugin so renaming never touches the avatar data. */
function readNames() {
  try {
    return JSON.parse(readFileSync(NAMES_FILE, 'utf8')) || {};
  } catch {
    return DEFAULT_PROJECT ? { [DEFAULT_PROJECT]: '2D鲸鱼娘' } : {};
  }
}

function writeNames(next) {
  mkdirSync(dirname(NAMES_FILE), { recursive: true });
  writeFileSync(NAMES_FILE, JSON.stringify(next, null, 2) + '\n', 'utf8');
}

function labelOf(project) {
  const names = readNames();
  const label = names[project];
  return typeof label === 'string' && label.trim() ? label.trim() : project;
}

/** Every project under <repo>/projects, with the state the panel shows. */
function listProjectStates(repo) {
  if (!repo) return [];
  let entries = [];
  try {
    entries = readdirSync(join(repo, 'projects'), { withFileTypes: true });
  } catch {
    return [];
  }
  const hidden = readHidden();
  const projects = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => {
      const dir = join(repo, 'projects', entry.name);
      const source = existsSync(join(dir, 'source.png'));
      const rig = existsSync(join(dir, 'rig.json'));
      const built = existsSync(join(dir, 'built'));
      const packed = existsSync(join(repo, 'projects', `${entry.name}.mavatar`));
      let at = 0;
      try {
        at = statSync(dir).mtimeMs;
      } catch {
        /* ignore */
      }
      const status = packed || (source && rig && built) ? 'ready' : source ? 'pending' : 'empty';
      return {
        name: entry.name,
        label: labelOf(entry.name),
        status,
        at,
        preview: source ? `/preview?project=${encodeURIComponent(entry.name)}` : '',
        fixed: entry.name === DEFAULT_PROJECT,
      };
    })
    .filter((project) => project.status !== 'empty')
    .filter((project) => !hidden.includes(project.name))
    .sort((a, b) => {
      if (a.fixed !== b.fixed) return a.fixed ? -1 : 1; // the shipped avatar leads the row
      return b.at - a.at;
    });

  // A packed avatar without a project folder still counts as a usable avatar.
  const folder = join(repo, 'projects');
  for (const file of existsSync(folder) ? readdirSync(folder) : []) {
    if (!file.endsWith('.mavatar')) continue;
    const name = file.slice(0, -'.mavatar'.length);
    if (hidden.includes(name)) continue;
    if (projects.some((project) => project.name === name)) continue;
    projects.push({
      name,
      label: labelOf(name),
      status: 'ready',
      at: 0,
      preview: existsSync(join(folder, name, 'source.png')) ? `/preview?project=${encodeURIComponent(name)}` : '',
      fixed: name === DEFAULT_PROJECT,
    });
  }
  return projects;
}

/** Repairs a PNG that is not really transparent: estimates the flat background and removes it. */
function prepareImage(bytes, repo, python) {
  if (!python) return { bytes, note: '' };
  const dir = tmpdir();
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  const source = join(dir, `pet-src-${stamp}.png`);
  const target = join(dir, `pet-out-${stamp}.png`);
  writeFileSync(source, bytes);
  try {
    const result = spawnSync(python, [join(here, 'pet', 'prepare_source.py'), source, target], {
      env: pythonEnv(repo), encoding: 'utf8', timeout: 180_000, windowsHide: true,
    });
    if (result.status === 0 && existsSync(target)) {
      const prepared = readFileSync(target);
      const output = String(result.stdout || '').trim();
      const note = /background-removed/i.test(output) ? output : '';
      return { bytes: prepared, note };
    }
    return { bytes, note: '', error: String(result.stderr || '').trim().slice(0, 160) };
  } finally {
    try {
      unlinkSync(source);
    } catch {
      /* temp cleanup is best effort */
    }
    try {
      if (existsSync(target)) unlinkSync(target);
    } catch {
      /* ignore */
    }
  }
}

/** Serves a project's source image as the card thumbnail. */
function sendPreview(res, repo, project) {
  const safe = String(project || '').replace(/[^A-Za-z0-9_-]/g, '');
  const file = join(repo, 'projects', safe, 'source.png');
  if (!safe || !existsSync(file)) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('no preview');
    return;
  }
  const bytes = readFileSync(file);
  res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store', 'content-length': bytes.length });
  res.end(bytes);
}

/** Re-packs a project into a fresh .mavatar so the user can share the file. */
function packProject(repo, project) {
  const projectDir = join(repo, 'projects', project);
  const out = join(repo, 'projects', `${project}.mavatar`);
  if (!existsSync(join(projectDir, 'built'))) {
    throw fail(`形象 ${project} 还没有生成图层`, '请在面板里重新上传这张图生成形象，或让助手重建图层后再导出。');
  }
  if (existsSync(out)) {
    try {
      unlinkSync(out);
    } catch (error) {
      throw fail('形象包正被占用，无法覆盖', [
        `路径：${out}`,
        '桌宠可能正在使用它。先停掉桌宠再导出，或手动删除该文件后重试。',
        String(error?.message || error),
      ].join('\n'));
    }
  }
  const settings = readSettings();
  const node = nodePath(settings) || 'node';
  const packer = join(repo, 'tools', 'pack-avatar.mjs');
  if (!existsSync(packer)) throw fail('仓库里缺少 tools/pack-avatar.mjs', '请确认 mesh-avatar-studio 仓库完整。');
  const result = spawnSync(node, [packer, projectDir, '-o', out], {
    cwd: repo, encoding: 'utf8', timeout: 180_000, windowsHide: true,
  });
  if (result.status !== 0 || !existsSync(out)) {
    throw fail('打包失败', `tools/pack-avatar.mjs 报错：${String(result.stderr || result.stdout || '').trim().slice(0, 200)}`);
  }
  return out;
}

/**
 * Runs `pet/save-as.ps1`. Asynchronous on purpose: `spawnSync` would freeze the whole host
 * (HTTP routes, agent loop, pet polling) for as long as a modal dialog stays on screen.
 */
function saveDialogFallback(packed, fileName) {
  return new Promise((resolve) => {
    const proc = spawn('powershell', [
      '-STA', '-NoProfile', '-ExecutionPolicy', 'Bypass',
      '-File', join(here, 'pet', 'save-as.ps1'),
      '-Source', packed,
      '-FileName', fileName,
    ], { windowsHide: false, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    proc.stdout?.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
    proc.stderr?.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
    const timer = setTimeout(() => {
      try {
        proc.kill();
      } catch {
        /* already gone */
      }
    }, 300_000);
    const finish = (status, extra) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr: stderr || extra || '' });
    };
    proc.on('error', (error) => finish(-1, String(error?.message || error)));
    proc.on('close', (status) => finish(status ?? -1));
  });
}

/**
 * The `<name>.mavatar` the user asked for, or a name derived from the project label.
 * Windows refuses a handful of device names as file names, so those fall back too.
 */
function saveAsName(requested, fallback) {
  const clean = String(requested || '')
    .replace(/\.mavatar$/i, '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '')
    .trim()
    .slice(0, 60);
  const reserved = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
  const base = clean && !reserved.test(clean) ? clean : String(fallback || '').trim();
  return `${base || 'avatar'}.mavatar`;
}

/** Never clobber an existing export: `name.mavatar`, then `name (2).mavatar`, … */
function freeTarget(directory, fileName) {
  const stem = fileName.replace(/\.mavatar$/i, '');
  let target = join(directory, `${stem}.mavatar`);
  for (let index = 2; existsSync(target) && index <= 99; index += 1) {
    target = join(directory, `${stem} (${index}).mavatar`);
  }
  return target;
}

/**
 * Picks the destination of an exported avatar: one dialog, never two.
 *
 * DSH's own directory picker renders at the right DPI, so it is the only dialog the user sees
 * while it is available. A cancel is an answer, not a failure — chaining another dialog after it
 * is what asked the user twice (and the PowerShell one is the blurry one at 150% scaling). The
 * PowerShell fallback therefore only runs when the host has no native picker at all; a picker
 * that exists and fails reports the failure instead of opening a second window.
 */
async function askWhereToSave(ctx, packed, fileName) {
  let capability = null;
  try {
    const service = ctx?.get?.('directoryPicker');
    capability = service ? service.capability() : null;
  } catch (error) {
    note(ctx, 'directory picker unavailable: ' + (error?.message || error));
  }

  if (capability && capability.kind === 'native') {
    let directory = null;
    try {
      directory = await capability.pick(new AbortController().signal);
    } catch (error) {
      note(ctx, 'native picker failed: ' + (error?.message || error));
      throw fail('选择文件夹的对话框没能打开', [
        'DSH 的目录选择器报错了，所以这次没有导出成功（也不会再弹第二个对话框）。',
        '形象包已经打好，可以直接复制它：',
        `  ${packed}`,
        String(error?.message || error).slice(0, 200),
      ].join('\n'));
    }
    if (!directory) {
      note(ctx, 'export cancelled in DSH picker');
      return '';
    }
    const target = freeTarget(directory, fileName);
    copyFileSync(packed, target);
    note(ctx, 'export via DSH picker -> ' + target);
    return target;
  }

  note(ctx, 'using PowerShell save dialog');
  const result = await saveDialogFallback(packed, fileName);
  const chosen = String(result.stdout || '').trim().split(/\r?\n/).pop() || '';
  if (result.status !== 0 && !chosen) {
    throw fail('另存为对话框没能打开', [
      '可以直接用仓库里已导出的文件：',
      `  ${packed}`,
      String(result.stderr || '').trim().slice(0, 160),
    ].join('\n'));
  }
  return chosen;
}

/**
 * Packs a built project into one .mavatar file so the shell needs no repository at run time.
 * Repacks only when built/ is newer than the package.
 */
function ensureAvatarPackage(repo, project) {
  const projectDir = join(repo, 'projects', project);
  const built = join(projectDir, 'built');
  const out = join(repo, 'projects', `${project}.mavatar`);
  if (!existsSync(built)) return '';
  try {
    if (existsSync(out) && statSync(out).mtimeMs >= statSync(built).mtimeMs) return out;
    if (existsSync(out)) unlinkSync(out); // pack-avatar refuses to overwrite
  } catch {
    /* fall through and try packing anyway */
  }
  const settings = readSettings();
  const node = nodePath(settings) || 'node';
  const packer = join(repo, 'tools', 'pack-avatar.mjs');
  if (!existsSync(packer)) return '';
  const result = spawnSync(node, [packer, projectDir, '-o', out], {
    cwd: repo, encoding: 'utf8', timeout: 180_000, windowsHide: true,
  });
  if (result.status !== 0 || !existsSync(out)) {
    throw new Error(`打包形象失败：${String(result.stderr || result.stdout || '').trim().slice(0, 200)}`);
  }
  return out;
}

function start() {
  const settings = readSettings();
  if (running()) return { started: false, reason: 'already running', settings };
  const info = detect();
  const repo = settings.repo || info.repo;
  const project = settings.project || info.project;
  if (!repo) throw new Error('没找到 mesh-avatar-studio：把它放到桌面/文档/当前工作区，或在高级里手动指定');
  if (!existsSync(repo)) throw new Error(`仓库不存在：${repo}`);
  const electron = electronPath(settings);
  if (!electron) throw new Error('找不到 electron.exe：先点「下载 Electron」或手动指定');

  syncPage(repo);
  const avatarPackage = ensureAvatarPackage(repo, project || 'sakura');

  const env = {
    ...process.env,
    PET_REPO: repo,
    PET_PROJECT: project || 'sakura',
  };
  if (avatarPackage) env.PET_AVATAR = avatarPackage;
  env.PET_VERSION = readVersion();
  delete env.ELECTRON_RUN_AS_NODE;

  child = spawn(electron, [PET_DIR, '--no-sandbox'], {
    env,
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
  });
  child.unref();
  try {
    mkdirSync(dirname(PID_FILE), { recursive: true });
    writeFileSync(PID_FILE, String(child.pid ?? ''), 'utf8');
  } catch {
    /* pid file is best effort */
  }
  return { started: true, pid: child.pid ?? null, settings, repo, project };
}

function stop() {
  let stopped = false;
  if (child && child.exitCode === null) {
    try {
      child.kill();
      stopped = true;
    } catch {
      /* already gone */
    }
  }
  try {
    const pid = Number(readFileSync(PID_FILE, 'utf8'));
    if (Number.isFinite(pid) && pid > 0) {
      process.kill(pid);
      stopped = true;
    }
  } catch {
    /* no pid file */
  }
  child = null;
  return { stopped };
}

export function apply(ctx) {
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: ROUTE,
    handler: async (req, res) => {
      const url = new URL(req.url || '/', 'http://localhost');
      const rest = url.pathname.slice(ROUTE.length).replace(/^\/+/, '');
      try {
        if (req.method === 'GET' && rest === 'status') {
          const settings = readSettings();
          sendJson(res, 200, {
            running: running(), pid: currentPid(),
            settings,
            detected: detect(),
            electron: electronPath(settings),
            version: readVersion(),
            exportFlow: EXPORT_FLOW,
            logPath: LOG_FILE,
          });
          return;
        }
        if (req.method === 'POST' && rest === 'settings') {
          const patch = await readBody(req);
          detectedCache = { at: 0, value: null };
          sendJson(res, 200, { settings: writeSettings(patch) });
          return;
        }
        if (req.method === 'POST' && rest === 'start') {
          const body = await readBody(req);
          if (body && typeof body.project === 'string' && body.project) {
            writeSettings({ project: body.project });
            detectedCache = { at: 0, value: null };
          }
          const result = start();
          sendJson(res, 200, { ...result, running: running(), pid: currentPid() });
          return;
        }
        if (req.method === 'GET' && rest === 'projects') {
          const settings = readSettings();
          const info = detect();
          sendJson(res, 200, { repo: settings.repo || info.repo, projects: listProjectStates(settings.repo || info.repo) });
          return;
        }
        if (req.method === 'POST' && rest === 'ai-fix') {
          const body = await readBody(req);
          const settings = readSettings();
          const info = detect();
          const repo = settings.repo || info.repo;
          if (!repo) throw fail('没找到形象仓库', '请把 mesh-avatar-studio 的路径写进 pet/settings.json 的 repo 字段。');
          const source = String(body.project || info.project || '').replace(/[^A-Za-z0-9_-]/g, '');
          if (!source) throw fail('没有可修改的形象', '请先在面板里选中一张形象卡片，再点「AI 修改」。');
          const sourceDir = join(repo, 'projects', source);
          if (!existsSync(sourceDir)) throw fail(`形象 ${source} 不存在`, '请重新上传这张图。');

          // A copy gets its own scaffold, so the assistant can experiment without touching the
          // avatar the user is currently wearing. new-project.py refuses an input that already is
          // the project's source.png, so the copy goes through a temp file.
          const name = `${source}-fix-${Date.now().toString(36).slice(-4)}`;
          const targetDir = join(repo, 'projects', name);
          const tempCopy = join(tmpdir(), `${name}.png`);
          copyFileSync(join(sourceDir, 'source.png'), tempCopy);

          const python = pythonPath(settings);
          let scaffolded = false;
          if (python) {
            const result = spawnSync(python, [join(repo, 'tools', 'new-project.py'), tempCopy, name, '--force'], {
              cwd: repo, env: pythonEnv(repo), encoding: 'utf8', timeout: 120_000, windowsHide: true,
            });
            scaffolded = result.status === 0 && existsSync(join(targetDir, 'rig.draft.json'));
          }
          try {
            unlinkSync(tempCopy);
          } catch {
            /* cleanup is best effort */
          }
          if (!existsSync(join(targetDir, 'source.png'))) {
            mkdirSync(targetDir, { recursive: true });
            copyFileSync(join(sourceDir, 'source.png'), join(targetDir, 'source.png'));
          }

          const skillPath = join(here, 'pet', 'auto_rig.py');
          const prompt = [
            `请帮我修一个 2D 桌宠形象，只改这一个项目，不要动 projects/ 下的其他项目。`,
            '',
            `目标项目：${join(repo, 'projects', name)}`,
            `对照：原形象 projects/${source}（当前正在使用，不要修改它）。`,
            '',
            '【第一步：先判断问题，再决定动作】',
            `1. 看 projects/${name}/source.png：如果背景不是纯色/透明（截图残留、框线、文字），`,
            '   **先向我要一张新图**，并明确说明要求：PNG、纯绿 #00FF00 背景（或透明）、正面头肩出镜、',
            '   脸无遮挡、高 ≥800px 宽 ≥400px、闭嘴微笑最好。我明确表示给不了，你才自己处理。',
            '2. 五官错位（嘴在项链上、眼睛圈歪）：用两眼间距 span 作尺度重新测量——',
            '   嘴的 x = 眼睛中轴，y 在 眼中线 +0.25…0.85·span，宽度 0.12…0.85·span，取最近的红色团块；',
            '   直接编辑 rig.draft.json 或 rig.json 的 eyes[].opening / mouth.cx,cy,area。',
            '3. 建图层报错（opening has no source pixels 等）：对照仓库 docs/rig-fields.md 修正 rig.draft.json。',
            '',
            '【第二步：重建与打包】（在仓库根目录执行）',
            `  python ${skillPath} projects/${name}/source.png projects/${name}/rig.draft.json`,
            `  python tools/build-layers.py projects/${name} --rig rig.draft.json`,
            `  node tools/pack-avatar.mjs projects/${name}`,
            '',
            '【验收】',
            `  node tools/validate-rig.mjs projects/${name}/rig.json   期望 "Valid complete rig"`,
            `  node tools/render-poses.mjs projects/${name}            然后看 review/ 里的正面图，`,
            '  确认眼睛椭圆与嘴部框落在五官上。',
            '',
            '【交付】说明改了哪个文件、依据是什么、校验结果；不要只说"已修复"。',
            '如果需要我补图，请写清楚要什么样的图，而不是"换一张更好的"。',
          ].join('\n');

          detectedCache = { at: 0, value: null };
          sendJson(res, 200, { project: name, scaffolded, prompt, projects: listProjectStates(repo) });
          return;
        }
        if (req.method === 'POST' && rest === 'projects/export') {
          const body = await readBody(req);
          const project = String(body.project || '').replace(/[^A-Za-z0-9_-]/g, '');
          if (!project) throw new Error('缺少形象名');
          const settings = readSettings();
          const info = detect();
          const repo = settings.repo || info.repo;
          if (!repo) throw fail('没找到形象仓库', '请把 mesh-avatar-studio 的路径写进 pet/settings.json 的 repo 字段。');
          const packed = packProject(repo, project);

          // `saveAs` asks where the file goes. `askWhereToSave` owns the "one dialog only" rule:
          // a cancelled picker must not be followed by the PowerShell fallback.
          if (body.saveAs) {
            const fallback = String(labelOf(project)).replace(/[\\/:*?"<>|]/g, '').slice(0, 40) || project;
            const fileName = saveAsName(body.fileName, fallback);
            const chosen = await askWhereToSave(ctx, packed, fileName);
            sendJson(res, 200, { project, file: packed, fileName, savedTo: chosen });
            return;
          }

          sendJson(res, 200, { project, file: packed });
          return;
        }
        if (req.method === 'POST' && rest === 'projects/hide') {
          const body = await readBody(req);
          const project = String(body.project || '').replace(/[^A-Za-z0-9_-]/g, '');
          if (!project) throw new Error('缺少形象名');
          if (project === DEFAULT_PROJECT) throw new Error('默认形象不能移除');
          const settings = readSettings();
          const info = detect();
          const repo = settings.repo || info.repo;
          // The workspace is protected by a delete-deny for this process, so removal is a panel
          // decision stored in hidden.json; the files stay until the user deletes them by hand.
          writeHidden([...readHidden(), project]);

          // Hiding the avatar in use would leave the pet window blank: fall back to the default.
          let switchedTo = '';
          if (settings.project === project) {
            const fallback = listProjectStates(repo).find((item) => item.name !== project) || null;
            switchedTo = DEFAULT_PROJECT;
            writeSettings({ project: switchedTo });
            if (running()) {
              stop();
              start();
            }
            note(ctx, 'hide ' + project + ': switched to ' + (fallback ? switchedTo : 'none'));
          }

          detectedCache = { at: 0, value: null };
          sendJson(res, 200, {
            project,
            switchedTo,
            folder: join(repo || '', 'projects', project),
            projects: listProjectStates(repo),
          });
          return;
        }
        if (req.method === 'POST' && rest === 'projects/rename') {
          const body = await readBody(req);
          const project = String(body.project || '').replace(/[^A-Za-z0-9_-]/g, '');
          const label = String(body.label || '').trim().slice(0, 24);
          if (!project) throw new Error('缺少形象名');
          if (!label) throw new Error('名字不能为空');
          // The shipped avatar keeps its name: its card has no rename button either.
          if (project === DEFAULT_PROJECT) throw fail('默认形象不能改名', '默认附带的名字是固定的，改名请换一个自己上传的形象。');
          const names = readNames();
          names[project] = label;
          writeNames(names);
          const settings = readSettings();
          const info = detect();
          sendJson(res, 200, { project, label, projects: listProjectStates(settings.repo || info.repo) });
          return;
        }
        if (req.method === 'GET' && rest === 'preview') {
          const settings = readSettings();
          const info = detect();
          sendPreview(res, settings.repo || info.repo, url.searchParams.get('project'));
          return;
        }
        if (req.method === 'POST' && rest === 'upload') {
          const raw = await readBinary(req, 64 * 1024 * 1024);
          const requested = String(url.searchParams.get('name') || '').replace(/[^A-Za-z0-9_-]/g, '');
          const name = requested || 'pet-' + Date.now().toString(36);
          const settings = readSettings();
          const detectedInfo = detect();
          const repo = settings.repo || detectedInfo.repo;
          if (!repo) throw new Error('没找到 mesh-avatar-studio，无法保存形象');

          // A packed .mavatar needs no rigging: drop it next to the projects and it is usable.
          if (url.searchParams.get('kind') === 'mavatar') {
            if (raw.length < 1024) throw new Error('这个文件太小，不像是 .mavatar');
            const target = join(repo, 'projects', `${name}.mavatar`);
            mkdirSync(dirname(target), { recursive: true });
            writeFileSync(target, raw);
            detectedCache = { at: 0, value: null };
            sendJson(res, 200, { project: name, packed: true, warnings: [], projects: listProjectStates(repo) });
            return;
          }

          const python = pythonPath(settings);
          const original = pngInfo(raw);
          if (!original) throw new Error('只接受 PNG 图片或 .mavatar 文件（其它格式请先另存为 PNG）');

          // The uploader cannot know whether their file is really transparent, so the plugin
          // repairs it: a flat background is estimated and removed. Files that are already
          // transparent pass through untouched (`already-transparent`).
          const prepared = prepareImage(raw, repo, python);
          const info = pngInfo(prepared.bytes) || original;
          const warnings = [];
          if (prepared.note) warnings.push('已自动去掉背景（' + prepared.note.replace('background-removed', '').trim() + '）');
          if (prepared.error && /background-not-clean/i.test(prepared.error)) {
            throw fail('这张图看起来是截图，背景不是纯色或绿幕', [
              '请直接上传「角色原图」，不要上传桌宠/页面的截图。',
              '最简单可靠的做法：把角色放到纯绿幕上导出 PNG——',
              '  · 背景 #00FF00，不要渐变、阴影或半透明',
              '  · 角色完整不裁切，正面、头肩出镜，高 ≥ 800px',
              '上传后插件会自动抠掉绿幕（实测 83% 的绿底能干净去除，包括漂浮的爱心装饰）。',
            ].join('\n'));
          }
          if (prepared.error && /background-only/i.test(prepared.error)) {
            throw fail('这张图的主体和背景颜色太接近，没法可靠地自动抠图', [
              '请把这张形象图的背景换成纯绿幕再上传：',
              '  · 背景填纯绿色 #00FF00（不要渐变、不要阴影、不要半透明）',
              '  · 主体完整不裁切，正面、头肩出镜，高度 ≥ 800px',
              '插件对绿幕会按颜色精确抠除，比自动判断背景色可靠得多。',
              '如果不想用绿幕，也可以直接提供透明 PNG（RGBA），要求同上。',
            ].join('\n'));
          }
          if (prepared.error) warnings.push('自动去背跳过：' + prepared.error);

          if (!info.alpha) {
            throw fail('这张图既没有透明通道，也找不到可去掉的纯色背景', [
              '请把这张形象图的背景换成纯绿幕再上传：',
              '  · 背景填纯绿色 #00FF00（不要渐变、阴影或半透明）',
              '  · 主体完整不裁切，正面、头肩出镜，高度 ≥ 800px、宽度 ≥ 400px',
              '插件会自动按颜色抠掉绿幕，不需要你自己抠图。',
            ].join('\n'));
          }
          if (info.height < 800) {
            throw new Error(`图片只有 ${info.height}px 高，低于 800px。请换更大的图，否则眼部细节会糊`);
          }
          if (info.width < 400) {
            throw new Error(`图片只有 ${info.width}px 宽，低于 400px`);
          }

          const projectDir = join(repo, 'projects', name);

          // Scaffold the draft rig with the repo's own tool. It refuses an input that already
          // is the project's source.png, so the upload goes to a temp file first and the tool
          // creates projects/<name> and copies it into place.
          let scaffolded = false;
          const tempFile = join(tmpdir(), `dsh-pet-${name}.png`);
          writeFileSync(tempFile, prepared.bytes);
          try {
            const result = spawnSync(python, [join(repo, 'tools', 'new-project.py'), tempFile, name, '--force'], {
              cwd: repo,
              encoding: 'utf8',
              timeout: 60_000,
              windowsHide: true,
            });
            scaffolded = result.status === 0 && existsSync(join(projectDir, 'rig.draft.json'));
            if (!scaffolded) {
              const detail = String(result.stderr || result.stdout || '').trim().slice(0, 160);
              warnings.push(`骨架没生成（退出码 ${result.status}）${detail ? '：' + detail : ''}`);
            }
          } catch (error) {
            warnings.push('骨架生成失败：' + error.message);
          } finally {
            try {
              unlinkSync(tempFile);
            } catch {
              /* temp cleanup is best effort */
            }
          }

          // No scaffold: still keep the picture so the project shows up and can be finished later.
          if (!existsSync(join(projectDir, 'source.png'))) {
            mkdirSync(projectDir, { recursive: true });
            writeFileSync(join(projectDir, 'source.png'), prepared.bytes);
          }

          // Fully automatic rigging: measure the eyes and mouth with our own analyser, then
          // let the repository build the animation layers. No agent step is needed.
          let rigged = false;
          let built = false;
          const step = (args, timeout = 180_000) => {
            const result = spawnSync(python, args, {
              cwd: repo,
              encoding: 'utf8',
              timeout,
              windowsHide: true,
              env: pythonEnv(repo),
            });
            return {
              ok: result.status === 0,
              status: result.status,
              detail: String(result.stderr || result.stdout || '').trim().slice(0, 300),
            };
          };

          try {
            const rigResult = step([join(here, 'pet', 'auto_rig.py'), join(projectDir, 'source.png'), join(projectDir, 'rig.draft.json')]);
            rigged = rigResult.ok && existsSync(join(projectDir, 'rig.draft.json'));
            if (!rigged) {
              if (/eyes-not-found/i.test(rigResult.detail || '')) {
                throw fail('没能在图里定位到眼睛', [
                  `自动测量在 projects/${name}/source.png 上找不到眼睛（眼框透明度覆盖率 < 25%）。`,
                  '请按 mesh-avatar-studio/docs/agent-guide.zh.md 流程处理：',
                  `1) 用 tools/grid.py 放大取点，手工写 projects/${name}/rig.draft.json 的 eyes[0].opening 与 eyes[1].opening；`,
                  '2) 或者调整 pet/auto_rig.py 的眼部检测参数（脸框上扩比例、深色阈值 lum<110、配对打分）；',
                  `3) 然后运行 python tools/build-layers.py projects/${name} --rig rig.draft.json，再 node tools/pack-avatar.mjs projects/${name}。`,
                ].join('\n'));
              }
              throw fail(`自动测量失败：${rigResult.detail || '退出码 ' + rigResult.status}`, [
                `pet/auto_rig.py 在 projects/${name}/source.png 上报错：${rigResult.detail || '未知错误'}`,
                '请定位原因（PIL / numpy 是否可用、图片能否解码、rig 字段是否完整），',
                '修好后重新生成 rig.draft.json 并运行 tools/build-layers.py 与 tools/pack-avatar.mjs。',
              ].join('\n'));
            }

            const deps = ensurePythonDeps(repo, python);
            if (!deps.ok) warnings.push('OpenCV 依赖安装失败' + (deps.detail ? '：' + deps.detail : ''));
            const buildResult = step([join(repo, 'tools', 'build-layers.py'), join('projects', name), '--rig', 'rig.draft.json']);
            built = buildResult.ok && existsSync(join(projectDir, 'built'));
            if (!built) {
              const detail = buildResult.detail || `退出码 ${buildResult.status}`;
              throw fail(`生成图层失败：${detail}`, [
                `tools/build-layers.py 在 projects/${name} 上失败：${detail}`,
                '请对照 mesh-avatar-studio/docs/rig-fields.md 检查 rig.draft.json，常见原因：',
                '  · eyes[].opening 为空，或落在透明像素上；',
                '  · mouth.area / mouth.line 越界；',
                '  · mesh.fine 超出图片范围。',
                `修好后运行 python tools/build-layers.py projects/${name} --rig rig.draft.json，再 node tools/pack-avatar.mjs projects/${name}。`,
              ].join('\n'));
            }
          } catch (failure) {
            // Do not leave a half-built card behind: the user only sees avatars that work.
            try {
              rmSync(projectDir, { recursive: true, force: true });
            } catch {
              /* best effort */
            }
            throw failure;
          }

          detectedCache = { at: 0, value: null };
          sendJson(res, 200, {
            project: name,
            image: info,
            scaffolded,
            rigged,
            built,
            warnings,
            projects: listProjectStates(repo),
          });
          return;
        }
        if (req.method === 'POST' && rest === 'stop') {
          const result = stop();
          sendJson(res, 200, { ...result, running: false });
          return;
        }
        if (req.method === 'POST' && rest === 'electron') {
          const script = join(here, 'scripts', 'get-electron.ps1');
          const ps = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script], {
            detached: true,
            stdio: 'ignore',
            windowsHide: true,
          });
          ps.unref();
          sendJson(res, 200, { started: true, pid: ps.pid ?? null });
          return;
        }
        sendJson(res, 404, { error: 'not found' });
      } catch (error) {
        sendJson(res, 400, { error: error?.message || String(error), prompt: error?.prompt || '' });
      }
    },
  }));

  try {
    ctx?.logger?.info?.(`[2D窗口桌宠] v${VERSION} ready — panel at ${ROUTE}`);
  } catch {
    /* logging is optional */
  }
}
