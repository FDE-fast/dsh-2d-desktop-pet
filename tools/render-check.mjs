// Render check for client.js: runs the panel in Node with a stub React and stub host so a
// render-time ReferenceError shows up as a stack trace instead of a blank panel.
// Usage: node tools/render-check.mjs client.js
import { readFileSync } from 'node:fs';

const path = process.argv[2];
const src = readFileSync(path, 'utf8');

const fake = {
  createElement(type, props, ...children) {
    return { type, props: props || {}, children };
  },
  Fragment: 'Fragment',
  useState: (init) => { const seeds = globalThis.__seeds || []; const value = seeds.length ? seeds.shift() : (typeof init === 'function' ? init() : init); return [value, () => {}]; },
  useEffect: () => {},
  useCallback: (fn) => fn,
  useRef: (value) => ({ current: value }),
  useSyncExternalStore: (_sub, snapshot) => snapshot(),
};

let registered = [];
const ctx = {
  slots: {
    inject(owner, fn) { try { fn(); } catch (error) { console.log('inject failed', owner, error.message); } },
    register(options, component) { registered.push({ options, component }); return () => {}; },
  },
};

globalThis.window = {
  __ModuleLoader__: {
    load({ id, factory }) {
      const module = factory((name) => (name === 'react' ? fake : {}));
      module.apply(ctx);
      console.log('loaded', id, 'registrations:', registered.map((r) => r.options.name || r.options.key).join(','));
    },
  },
};
Object.defineProperty(globalThis, 'navigator', { value: { language: 'zh-CN' }, configurable: true });
globalThis.document = { documentElement: { lang: 'zh' } };

const status = {
  running: true,
  pid: 1234,
  settings: { repo: 'C:/repo', project: 'sakura', electron: '', node: '', height: 200, sameLayer: true, mic: false },
  detected: { repo: 'C:/repo', project: 'sakura', projects: ['sakura'], repos: ['C:/repo'] },
  electron: 'C:/electron.exe',
  version: '2.8.1',
  logPath: 'C:/log/pet.log',
};
const projects = {
  repo: 'C:/repo',
  projects: [{ name: 'sakura', label: '2D鲸鱼娘', status: 'ready', preview: '/preview?project=sakura', fixed: true }],
};

globalThis.fetch = async (url) => {
  const body = String(url).includes('/projects') ? projects : String(url).includes('/status') ? status : {};
  return { ok: true, status: 200, json: async () => body };
};

function render(node, depth = 0) {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map((child) => render(child, depth)).join('');
  if (typeof node.type === 'function') {
    return render(node.type({ ...node.props, children: node.children }), depth + 1);
  }
  return (node.children || []).map((child) => render(child, depth + 1)).join('');
}

eval(src);

const main = registered.find((r) => r.options && r.options.name === 'main');
if (!main) {
  console.log('NO MAIN REGISTRATION');
  process.exit(1);
}
globalThis.__seeds = [status, status.settings, '', '', '', projects.projects, null];
try {
  const html = render(fake.createElement(main.component, {}));
  console.log('rendered chars:', html.length);
  console.log('sample:', html.slice(0, 220));
} catch (error) {
  console.log('RENDER THREW:', error.message);
  console.log(error.stack.split('\n').slice(0, 6).join('\n'));
}



