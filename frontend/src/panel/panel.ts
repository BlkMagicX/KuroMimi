import { requestOnce, clearRequests } from '../requests';

type Views = {
  explore: typeof import('./explore');
  reader: typeof import('./reader');
  status: typeof import('./status');
  activity: typeof import('./activity');
  updates: typeof import('./updates');
  monitor: typeof import('./monitor');
  occam: typeof import('./occam');
  chats: typeof import('./chats');
  invites: typeof import('./invites');
};
export let views: Views;
const agy = typeof AgyHost !== 'undefined';
const panelModule = document.documentElement.dataset.module;
const clientName = agy ? 'Antigravity' : 'Codex';
type Controls = {
  env: HTMLButtonElement;
  workspace: HTMLButtonElement;
  server: HTMLButtonElement;
  switcher: HTMLDialogElement;
  confirm: HTMLDialogElement;
  path: HTMLInputElement;
  code: HTMLButtonElement;
  use: HTMLButtonElement;
  'switch-form': HTMLFormElement;
};
const $ = <K extends string>(id: K) =>
    document.getElementById(id) as K extends keyof Controls ? Controls[K] : HTMLElement,
  pending = new Map();
let content = $('content');
// These are bundled libraries from the signed-in local installation only.
// No workspace files, tool responses or remote URLs can become scripts.
const bundles = KuroMimiBundles,
  loaded = new Map();
export function from64(encoded: string) {
  const data = atob(encoded);
  const bytes = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i++) bytes[i] = data.charCodeAt(i);
  return bytes;
}
function renderer(name) {
  if (!loaded.has(name))
    loaded.set(
      name,
      (async () => {
        const parts = await Promise.all(
          bundles[name].map(async ([suffix, encoded]) => {
            const stream = new Blob([from64(encoded)])
              .stream()
              .pipeThrough(new DecompressionStream('gzip'));
            return [suffix, await new Response(stream).text()];
          }),
        );
        const modules = [];
        for (const [suffix, source] of parts) {
          const tag = node(suffix === '.css' ? 'style' : 'script');
          tag.textContent = source;
          if (suffix === '.mjs') {
            tag.type = 'module';
            const ready = 'kuromimi-module-' + modules.length;
            modules.push(
              new Promise<void>((resolve, reject) => {
                const done = () => {
                  clearTimeout(timer);
                  resolve();
                };
                const timer = setTimeout(() => {
                  document.removeEventListener(ready, done);
                  reject(Error('PDF 组件加载超时。'));
                }, 5000);
                document.addEventListener(ready, done, { once: true });
              }),
            );
            tag.textContent += "\n;globalThis.document.dispatchEvent(new globalThis.Event('" + ready + "'));";
          }
          document.head.append(tag);
        }
        await Promise.all(modules);
        if (
          !{ terminal: globalThis.Terminal, math: globalThis.katex, pdf: globalThis.pdfjsLib }[name] ||
          (name === 'pdf' && !globalThis.pdfjsWorker)
        )
          throw Error('无法加载预览组件。');
        delete bundles[name];
      })().catch((e) => {
        loaded.delete(name);
        throw e;
      }),
    );
  return loaded.get(name);
}
let liveMonitor;
function leaveMonitor() {
  liveMonitor?.dispose();
  liveMonitor = null;
}
interface Workspace {
  id?: string;
  workspace?: string;
  role?: string;
  experiments?: string[];
  experiment?: string;
  isAdmin?: boolean;
  shared?: boolean;
  running?: string[];
  versions?: import('../types').EditionInfo[];
  history?: import('../types').ExploreState;
  mainlineVersion?: number;
  pins?: import('../types').PinsState;
  filterVersion?: number;
  sync?: { windows?: boolean; supported?: boolean; enabled?: boolean; excluded?: string[] };
  pages?: Map<string, { data: any; time: number }>;
  openFolders?: Set<string>;
  [prop: string]: any;
}
let seq = 0,
  profiles: Record<string, any> = {},
  pin: { server?: string; workspace?: string } = {},
  state: Workspace = {},
  locked = false;
export function setProfiles(next: typeof profiles) {
  profiles = next;
}
export function setVisibleChats(value) {
  visibleChats = value;
}
// Accept only host-provided presentation tokens used by this panel.
const tokens = [
  '--color-background-primary',
  '--color-background-secondary',
  '--color-background-tertiary',
  '--color-text-primary',
  '--color-text-secondary',
  '--color-text-tertiary',
  '--color-text-danger',
  '--color-border-primary',
  '--color-border-secondary',
  '--color-border-tertiary',
  '--color-file-pdf',
  '--color-file-image',
  '--color-file-document',
  '--color-file-spreadsheet',
  '--font-sans',
  '--font-mono',
  '--font-text-sm-size',
  '--font-text-sm-line-height',
  '--border-radius-md',
  '--border-radius-lg',
  '--border-radius-xl',
];
function applyAppearance(context: Record<string, any> = {}) {
  const root = document.documentElement;
  if (context.theme === 'light' || context.theme === 'dark') root.style.colorScheme = context.theme;
  const variables = context.styles?.variables;
  if (variables)
    for (const key of tokens) {
      if (!Object.hasOwn(variables, key)) continue;
      if (typeof variables[key] === 'string') root.style.setProperty(key, variables[key]);
      else root.style.removeProperty(key);
    }
}
const glyphs = {
  explore: 'M9 5a3 3 0 1 0 6 0a3 3 0 1 0-6 0M9 19a3 3 0 1 0 6 0a3 3 0 1 0-6 0M12 8v8',
  archive:
    'M5 9h14v9a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2ZM4 4h16a1 1 0 0 1 1 1v3a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1ZM10 13h4',
  finder:
    'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM13 3q-3 5-3 10h3q0 5 2 8M7 8v2M17 8v2M7 15q5 4 10 0',
  download: 'M12 3v12m-5-5 5 5 5-5M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3',
  pause: 'M8 5v14M16 5v14',
  play: 'M6 4v16l13-8Z',
  minus: 'M5 12h14',
  filter: 'M3 6h18M6 12h12M9 18h6',
  back: 'm15 5-7 7 7 7',
  right: 'm9 5 7 7-7 7',
  diff: 'M4 7h8M8 3v8M12 17h8',
  file: 'M5 3h9l5 5v13H5ZM14 3v6h5M9 13h6M9 17h4',
  pdf: 'M4.5 11V6a3 3 0 0 1 3-3h6.2q1 0 1.7.7l3.4 3.4q.7.7.7 1.7V11M14 3v4a1.5 1.5 0 0 0 1.5 1.5h4M4 21v-6h2a1.8 1.8 0 1 1 0 3.6H4M10.5 15h1a3 3 0 0 1 0 6h-1ZM17 21v-6h3.5M17 18h2.7',
  spreadsheet:
    'M6.5 4h11A3.5 3.5 0 0 1 21 7.5v9a3.5 3.5 0 0 1-3.5 3.5h-11A3.5 3.5 0 0 1 3 16.5v-9A3.5 3.5 0 0 1 6.5 4ZM9 4v16M3 10h18',
  photo:
    'M6.5 4h11A3.5 3.5 0 0 1 21 7.5v9a3.5 3.5 0 0 1-3.5 3.5h-11A3.5 3.5 0 0 1 3 16.5v-9A3.5 3.5 0 0 1 6.5 4ZM3 16l4-4q1.5-1.5 3 0l8 8M17.5 9.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0',
  code: 'M6 8l-3.5 4L6 16m12-8 3.5 4-3.5 4M14.5 7l-5 10',
  document:
    'M4.5 6a3 3 0 0 1 3-3h6.8L19.5 8v10a3 3 0 0 1-3 3h-9a3 3 0 0 1-3-3ZM14 3v4a1.5 1.5 0 0 0 1.5 1.5h4M8 12h8M8 16h5',
  pin: 'M8 3h8M9 3v7l-4 4v1h14v-1l-4-4V3M12 15v6',
  pencil: 'm4 16 12-12a2 2 0 0 1 3 0l1 1a2 2 0 0 1 0 3L8 20l-5 1ZM14 6l4 4',
  more: 'M5 12h.2M12 12h.2M19 12h.2',
  swap: 'M4 7h16m-5-5 5 5-5 5M20 17H4m5-5-5 5 5 5',
  editor: 'M16.5 2.8 21 4.7v14.6l-4.5 1.9L7.4 13l-4 3.2L2 15l3.4-3L2 9l1.4-1.2 4 3.2L16.5 2.8Zm0 5-6 4.2 6 4.2Z',
  server:
    'M4 3h16a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1ZM4 14h16a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1ZM7 6.5h1M7 17.5h1',
  folder: 'M3 10V6a2 2 0 0 1 2-2h4l3 3h7a2 2 0 0 1 2 2v1M3 10h18l-1.5 8a2 2 0 0 1-2 2h-12a2 2 0 0 1-2-2L3 10Z',
  box: 'm12 2 9 5v10l-9 5-9-5V7l9-5ZM3 7l9 5 9-5M12 12v10M7.5 4.5l9 5',
  overview: 'M4 4h6v6H4ZM14 4h6v6h-6ZM4 14h6v6H4ZM14 14h6v6h-6Z',
  terminal: 'M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM7 9l3 3-3 3M13 15h4',
  sync: 'M20 10a8 8 0 0 0-14-3L4 9m0-5v5h5M4 14a8 8 0 0 0 14 3l2-2m0 5v-5h-5',
  settings: 'M3 7h3m6 0h9M3 17h9m6 0h3M6 7a3 3 0 1 0 6 0 3 3 0 1 0-6 0M12 17a3 3 0 1 0 6 0 3 3 0 1 0-6 0',
  close: 'M6 6l12 12M18 6 6 18',
  plus: 'M12 5v14M5 12h14',
  newTab: 'M3 6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v13H3ZM3 9h18M12 12v4m-2-2h4',
  newWindow: 'M9 8V4h12v12h-4M3 9h12v11H3ZM3 12h12',
  external: 'M6 18 18 6M7 6h11v11',
  check: 'M4 12l5 5L20 6',
  trash:
    'M3.75 6.25h16.5M9 6V4.75A1.75 1.75 0 0 1 10.75 3h2.5A1.75 1.75 0 0 1 15 4.75V6M5.75 6.5l.82 12.3A2.35 2.35 0 0 0 8.92 21h6.16a2.35 2.35 0 0 0 2.35-2.2l.82-12.3M10 10.25v6.5m4-6.5v6.5',
  expand: 'M4 10V4h6M14 4h6v6M20 14v6h-6M10 20H4v-6',
  restore: 'M10 4v6H4M14 4v6h6M20 14h-6v6M10 20v-6H4',
  copy: 'M9 9h11v12H9ZM5 15H4V3h11v2',
  down: 'm6 9 6 6 6-6',
};
function icon(key) {
  const ns = 'http://www.w3.org/2000/svg',
    svg = document.createElementNS(ns, 'svg'),
    p = document.createElementNS(ns, 'path');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  p.setAttribute('d', glyphs[key]);
  svg.append(p);
  return svg;
}
document.querySelectorAll<HTMLElement>('[data-icon]').forEach((n) => n.prepend(icon(n.dataset.icon)));

// postMessage preserves undefined fields. JSON-RPC notifications must omit id.
function notify(method, params = {}) {
  parent.postMessage({ jsonrpc: '2.0', method, params }, '*');
}
export async function openHostFile(file: { path: string; uri?: string }) {
  if (!file.path) throw Error('未找到预览文件。');
  // A timeout cannot cancel a native open. Only fall back on an explicit failure.
  if (agy) return AgyHost.openFileView(file.uri || file.path);
  const response = await rpc('openai/files/open', { path: file.path }, 8000);
  if (response === false || response?.isError || response?.success === false)
    throw Error('宿主未能打开文件，请同步后在本地查看。');
  return true;
}
function rpc(method, params, timeout = 90000) {
  return new Promise<any>((resolve, reject) => {
    const id = ++seq,
      limit = setTimeout(() => {
        pending.delete(id);
        reject(Error('连接超时，请刷新面板。'));
      }, timeout);
    pending.set(id, (v) => {
      clearTimeout(limit);
      v.error ? reject(Error(v.error.message)) : resolve(v.result);
    });
    parent.postMessage({ jsonrpc: '2.0', method, params, id }, '*');
  });
}
if (!agy)
  window.addEventListener('message', (e) => {
    if (e.source !== parent || e.data?.jsonrpc !== '2.0') return;
    const m = e.data;
    if (!m.method && pending.has(m.id)) {
      pending.get(m.id)(m);
      pending.delete(m.id);
    }
    if (m.method === 'ui/notifications/host-context-changed') {
      applyAppearance(m.params);
      liveMonitor?.appearance();
    }
    if (m.method === 'ui/notifications/tool-result' && m.params.structuredContent?.servers)
      panelOwner.start(m.params.structuredContent);
    if (m.method === 'ui/resource-teardown') {
      panelOwner.stop();
      leaveMonitor();
      views.reader.closeReader();
      views.reader.closePreview();
      views.reader.closeDetached();
      closeMenu();
      parent.postMessage({ jsonrpc: '2.0', id: m.id, result: {} }, '*');
    }
  });
const info = (text, error = false) => {
  $('notice').className = error ? 'error' : '';
  $('notice').textContent = text;
};
async function guard(fn) {
  if (locked || panelOwner.paused()) return;
  closeMenu();
  locked = true;
  info('');
  document.querySelector('main').setAttribute('aria-busy', 'true');
  const previous = document.activeElement as HTMLElement;
  const previousLabel = previous?.classList.contains('picker') ? previous.getAttribute('aria-label') : null;
  const controls = [content, document.querySelector('nav')];
  controls.forEach((n) => (n.inert = true));
  try {
    await fn();
  } catch (e) {
    if (!panelOwner.paused()) info(e.message, true);
  } finally {
    locked = false;
    document.querySelector('main').removeAttribute('aria-busy');
    controls.forEach((n) => (n.inert = false));
    if (previousLabel && document.activeElement === document.body) {
      const last = previous.isConnected
        ? previous
        : [...document.querySelectorAll<HTMLElement>('.picker')].find(
            (b) => b.getAttribute('aria-label') === previousLabel,
          );
      last?.focus({ preventScroll: true });
    }
  }
}
function node<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string | number, cls?: string) {
  const n = document.createElement(tag);
  if (text != null) n.textContent = String(text);
  if (cls) n.className = cls;
  return n;
}
function add(...items) {
  content.append(...items);
}
function row(...items) {
  const n = node('div', null, 'row');
  n.append(...items);
  return n;
}
function btn(label, fn, accent = false, glyph?: string) {
  const b = node('button', label, accent ? 'accent' : '');
  if (glyph) b.prepend(icon(glyph));
  b.onclick = () => guard(fn);
  return b;
}
// One listbox shared by the workspace bar and every view.
const menu = node('div', null, 'menu');
menu.id = 'options';
menu.setAttribute('role', 'listbox');
menu.hidden = true;
document.body.append(menu);
const choicesFor = new WeakMap();
let owner = null,
  cursor = -1,
  prefix = '',
  lastType = 0;
function closeMenu() {
  if (!owner) return;
  owner.setAttribute('aria-expanded', 'false');
  owner.removeAttribute('aria-activedescendant');
  owner = null;
  cursor = -1;
  prefix = '';
  menu.hidden = true;
  menu.replaceChildren();
}
function mark(index, scroll = true) {
  if (!owner || !menu.children.length) return;
  menu.children[cursor]?.classList.remove('highlight');
  cursor = Math.max(0, Math.min(index, menu.children.length - 1));
  const option = menu.children[cursor] as HTMLElement;
  option.classList.add('highlight');
  owner.setAttribute('aria-activedescendant', option.id);
  if (scroll) {
    const top = option.offsetTop,
      bottom = top + option.offsetHeight;
    if (top < menu.scrollTop) menu.scrollTop = top - 4;
    if (bottom > menu.scrollTop + menu.clientHeight) menu.scrollTop = bottom - menu.clientHeight + 4;
  }
}
function setChoice(button, value) {
  const items = choicesFor.get(button);
  const current = items.find(([key]) => key === value) || items[0] || ['', '—'];
  button.value = current[0];
  button.querySelector('.value').textContent = current[1];
  button.title = button.getAttribute('aria-label') + ' · ' + current[1];
}
function commit(index) {
  const button = owner;
  if (!button) return;
  const value = choicesFor.get(button)[index]?.[0];
  closeMenu();
  button.focus({ preventScroll: true });
  if (value === undefined || value === button.value) return;
  setChoice(button, value);
  button.dispatchEvent(new Event('change', { bubbles: true }));
}
function openMenu(button) {
  closeMenu();
  const items = choicesFor.get(button);
  if (!items?.length || button.disabled || locked) return;
  (button.closest('dialog') || document.body).append(menu);
  owner = button;
  button.focus({ preventScroll: true });
  button.setAttribute('aria-expanded', 'true');
  menu.setAttribute('aria-label', button.getAttribute('aria-label'));
  items.forEach(([value, text], i) => {
    const option = node('div', null, 'option');
    option.id = 'choice-' + i;
    if (button.dataset.head === value) option.classList.add('mainline-head');
    option.setAttribute('role', 'option');
    option.setAttribute('aria-selected', String(value === button.value));
    option.append(node('span', text), icon('check'));
    option.onpointermove = (e) => {
      if (e.pointerType !== 'touch' && cursor !== i) mark(i, false);
    };
    option.onclick = () => commit(i);
    menu.append(option);
  });
  const rect = button.getBoundingClientRect(),
    gap = 6;
  const below = innerHeight - rect.bottom - gap - 8,
    above = rect.top - gap - 8;
  const up = below < Math.min(items.length * 32 + 12, 396) && above > below;
  const width = Math.min(innerWidth - 16, Math.max(rect.width, 206));
  Object.assign(menu.style, {
    width: width + 'px',
    maxHeight: Math.max(40, Math.min(396, up ? above : below)) + 'px',
    left: Math.max(8, Math.min(rect.left, innerWidth - width - 8)) + 'px',
    top: up ? 'auto' : rect.bottom + gap + 'px',
    bottom: up ? innerHeight - rect.top + gap + 'px' : 'auto',
  });
  menu.hidden = false;
  menu.scrollTop = 0;
  mark(items.findIndex(([value]) => value === button.value));
}
function pickerKey(e) {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const button = e.currentTarget,
    key = e.key,
    open = owner === button;
  if (key === 'Tab') {
    closeMenu();
    return;
  }
  if (key === 'Escape' && open) {
    e.preventDefault();
    e.stopPropagation();
    closeMenu();
    return;
  }
  if (key === 'Enter' || key === ' ') {
    e.preventDefault();
    if (!e.repeat) open ? commit(cursor) : openMenu(button);
    return;
  }
  const typing = key.length === 1;
  if (!typing && !['ArrowDown', 'ArrowUp', 'Home', 'End', 'PageUp', 'PageDown'].includes(key)) return;
  e.preventDefault();
  if (!open) openMenu(button);
  if (!owner) return;
  const list = choicesFor.get(button);
  if (typing) {
    const now = performance.now();
    prefix = (now - lastType < 650 ? prefix : '') + key.toLowerCase();
    lastType = now;
    const i = list.findIndex(([, text]) => text.toLowerCase().startsWith(prefix));
    if (i >= 0) mark(i);
  } else {
    prefix = '';
    mark(
      {
        ArrowDown: cursor + 1,
        ArrowUp: cursor - 1,
        Home: 0,
        End: list.length - 1,
        PageUp: cursor - 7,
        PageDown: cursor + 7,
      }[key],
    );
  }
}
function options(button, items, selected?: string) {
  if (button === owner) closeMenu();
  const list = Object.entries(items);
  choicesFor.set(button, list);
  button.disabled = !list.length;
  setChoice(button, selected);
  return button;
}
function picker(button, title) {
  button.type = 'button';
  button.classList.add('picker');
  button.setAttribute('role', 'combobox');
  button.setAttribute('aria-label', title);
  button.setAttribute('aria-haspopup', 'listbox');
  button.setAttribute('aria-controls', menu.id);
  button.setAttribute('aria-expanded', 'false');
  button.append(node('span', '—', 'value'), icon('down'));
  button.onclick = () => (owner === button ? closeMenu() : openMenu(button));
  button.onkeydown = pickerKey;
  return button;
}
function select(items, val, fn, title) {
  const s = options(picker(node('button'), title), items, val);
  s.onchange = () => guard(() => fn(s.value));
  return s;
}
for (const button of document.querySelectorAll('#scope button'))
  picker(button, button.parentElement.textContent.trim());
function dismiss(e) {
  if (owner && !owner.contains(e.target) && !menu.contains(e.target)) closeMenu();
}
document.addEventListener('pointerdown', dismiss, true);
document.addEventListener('focusin', dismiss, true);
menu.onmousedown = (e) => e.preventDefault();
window.addEventListener('resize', closeMenu);
window.addEventListener('blur', closeMenu);
window.addEventListener(
  'scroll',
  (e) => {
    if (e.target !== menu) closeMenu();
  },
  true,
);
function input(placeholder, val = '') {
  let n = node('input');
  n.placeholder = placeholder;
  n.value = val;
  n.setAttribute('aria-label', placeholder);
  return n;
}
function line(...items) {
  let n = row(...items);
  n.className = 'line';
  add(n);
}
function ask(question, detail = '', remove = false) {
  const dialog = $('confirm'),
    ok = dialog.querySelector('[value=ok]');
  $('question').textContent = question;
  $('detail').textContent = detail;
  ok.textContent = remove ? (state.sync.windows ? '移至回收站' : '移至废纸篓') : '确认';
  ok.classList.toggle('danger', remove);
  dialog.returnValue = 'cancel';
  dialog.showModal();
  dialog.querySelector<HTMLButtonElement>('[value=cancel]').focus();
  return new Promise((resolve) => (dialog.onclose = () => resolve(dialog.returnValue === 'ok')));
}
function choices(items) {
  return Object.fromEntries(items.map((v) => [v, v]));
}
// Only short-lived display metadata is cached. Each activation gets its own
// map, including when two profiles use the same absolute workspace path.
let pageEpoch = 0;
const invalidates = new Set([
  'conclusion_save',
  'chat_confirm',
  'panel_pin',
  'experiment_confirm',
  'explore_confirm',
  'explore_leaf_save',
  'explore_goal_save',
  'explore_summarize',
  'create_experiment',
  'register_workspace',
  'unregister_workspace',
  'remove_local_copy',
  'restore_local_sync',
  'sync_outputs',
  'enable_sync',
  'disable_sync',
  'update_server',
]);
function invalidatePages() {
  pageEpoch++;
  state.pages?.clear();
}

function rememberPage(key, data) {
  const pages = (state.pages ??= new Map());
  pages.delete(key);
  if (pages.size >= 8) pages.delete(pages.keys().next().value);
  pages.set(key, { data, time: Date.now() });
}
async function pageRead(key, load, paint, reuse) {
  const current = state,
    pane = content,
    epoch = ++pageEpoch,
    entry = reuse && state.pages?.get(key);
  if (!entry || Date.now() - entry.time > 30000) {
    const data = await load();
    if (current !== state || pane !== content || (epoch !== pageEpoch && pane.hasChildNodes())) return;
    rememberPage(key, data);
    return paint(data);
  }
  await paint(entry.data);
  // Keep a user's open menus, expanded folders and previews intact.
  if (Date.now() - entry.time < 1200) return;
  const valid = () => state === current && state.pages?.get(key) === entry;
  const idle = () =>
    epoch === pageEpoch &&
    !locked &&
    !owner &&
    !switcher.open &&
    !document.querySelector('dialog[open],.exp-actions:popover-open');
  load()
    .then(async (data) => {
      if (!valid()) return;
      rememberPage(key, data);
      if (!idle()) return;
      const same = JSON.stringify({ ...data, listing: null }) === JSON.stringify({ ...entry.data, listing: null });
      if (same) {
        if (data.listing) entry.data.listing = data.listing;
        return;
      }
      await paint(data);
    })
    .catch((e) => {
      if (state === current && idle()) {
        state.pages.delete(key);
        info('刷新失败，当前显示上次的列表。' + e.message, true);
      }
    });
}
function call(name, args = {}, scoped = true) {
  return views.status.mimi.request(name, () => requestTool(name, args, scoped));
}
async function requestTool(name, args, scoped) {
  if (invalidates.has(name)) invalidatePages();
  const params = scoped ? { ...pin, ...args } : args;
  let result = await panelOwner.request(name, params);
  // Concurrent tabs can briefly share a startup lock. Retry only read-only startup.
  for (let retry = 0; name === 'panel_start' && result.structuredContent?.busy && retry < 6; retry++) {
    await new Promise((resolve) => setTimeout(resolve, 150 * (retry + 1)));
    result = await panelOwner.request(name, params);
  }
  if (result.isError) {
    const detail = (result.content?.[0]?.text || '操作失败').replace(/^kuromimi: /, '');
    const known = {
      'an archived experiment reserves this name': '同名实验已归档，请先从归档列表恢复。',
      'Invalid host': '主机地址无效',
      'Invalid or missing user': '请填写正确的用户名',
      'Invalid or missing linux_user': '请填写 Linux 用户名',
      'Invalid or missing distribution': '请填写 WSL 发行版',
      'Invalid port': 'SSH 端口无效',
      'Select a registered workspace': '请选择已注册的工作区',
      'Select an available environment': '请选择可用环境',
      'Invalid server name': '服务器名称无效',
      'Choose an existing key path': '请选择已有的本地密钥文件',
      'Unknown server': '找不到服务器',
    };
    throw Error(known[detail] || detail);
  }
  return result.structuredContent || JSON.parse(result.content[0].text);
}
const switcher = $('switcher');
let draftId = 0,
  saving = false;
const roleLabels = { pending: '待授权', full: '完全访问', experiment: '仅访问实验', read: '仅阅读' };
function canEditExperiment() {
  return state.role === 'full' || state.role === 'experiment' || (!state.role && !state.mainlineVersion);
}
function updateRole(role) {
  if (!role || state.role === role) return;
  state.role = role;
  if (role === 'pending') views.activity.participation.reset();
  else void views.activity.participation.refresh();
  invalidatePages();
  paintProject();
}
function paintProject() {
  const label = state.id || state.workspace?.split('/').pop() || (state.workspace ? '/' : '');
  $('project-name').textContent = label;
  document.title = label ? 'KuroMimi · ' + pin.server + ' / ' + label : 'KuroMimi';
  $('project-name').title = label ? [pin.server, state.workspace, state.environment].join(' · ') : '';
  document.querySelector<HTMLElement>('nav [data-page="Monitor"]').hidden = !!state.shared;
  $('code').hidden = !state.workspace || (!!state.role && state.role !== 'full');
}
async function activate(server, status, view = 'Explore', experiment = '') {
  if (view === 'Overview') view = 'Explore';
  leaveMonitor();
  // Scope belongs to this panel, never to the global saved workspace or another chat.
  const same = pin.server === server && pin.workspace === status.workspace;
  state = { ...status, experiment: experiment || (same ? state.experiment : '') };
  pin = { server, workspace: status.workspace };
  views.activity.participation.reset();
  views.status.mimi.reset(status.sync?.enabled);
  state.snapshotTime = Date.now();
  views.status.mimi.task(status.running?.includes(state.experiment));
  paintProject();
  const current = state;
  const page = show(view, true);
  if (!status.shared && status.id && status.workspace !== '/') {
    call('chat_project').catch((error) => {
      if (state === current) info(error.message, true);
    });
  }
  await page;
}
async function init(data) {
  profiles = data.servers;
  views.updates.desktopUpdates.start();
  // Host notifications can be replayed when switching tabs or resuming a chat.
  if (state.workspace || switcher.open) return;
  const initial = data.pinned || data.saved || {};
  const server = initial.server || Object.keys(profiles)[0];
  pin = server ? { server } : {};
  paintProject();
  if (!server) return show('Settings');
  if (!initial.workspace) {
    await show('Settings');
    return openSwitcher(server);
  }
  try {
    const status = await call('panel_start', { server, workspace: initial.workspace }, false);
    await activate(server, status, panelModule, initial.experiment);
  } catch (error) {
    if (!state.workspace) await show('Explore');
    throw error;
  }
}
// Navigation is local to the panel. Only chat actions supply conversation context.
function selectExperiment(name) {
  if (state.experiment === name) return;
  state.experiment = name;
  views.status.mimi.task(Date.now() - state.snapshotTime < 5000 && state.running?.includes(name));
}
function pathChoice() {
  return $('workspace').value || $('path').value.trim();
}
function draftReady() {
  $('use').disabled = saving || !pathChoice() || $('env').disabled;
}
function draftBusy(busy) {
  switcher.setAttribute('aria-busy', String(busy));
  if (busy) {
    $('switch-error').textContent = '';
    options($('env'), {});
  }
  draftReady();
}
function draftError(error) {
  $('switch-error').textContent = error.message;
  draftBusy(false);
}
async function previewEnvironment() {
  const request = ++draftId,
    server = $('server').value,
    workspace = $('workspace').value;
  const custom = !workspace;
  $('manual-path').hidden = !custom;
  draftBusy(true);
  try {
    const status = server === pin.server && state.workspace ? state : null;
    const active = status && pathChoice() === pin.workspace;
    const candidate = active
      ? status
      : custom && status
        ? status
        : await call('workspace_status', { server, workspace: workspace || '/' }, false);
    if (request !== draftId || !switcher.open) return;
    const environments = choices(Object.keys(candidate.environments));
    if (custom) options($('env'), { '': '使用工作区默认环境', ...environments }, active ? status.environment : '');
    else options($('env'), environments, candidate.environment);
    draftBusy(false);
  } catch (error) {
    if (request === draftId) draftError(error);
  }
}
async function previewServer() {
  const request = ++draftId,
    server = $('server').value;
  const original = pin.server === server ? pin.workspace : '';
  $('path').value = original || '';
  $('manual-path').hidden = true;
  options($('workspace'), {});
  draftBusy(true);
  try {
    const { workspaces } = await call('list_workspaces', { server }, false);
    if (request !== draftId || !switcher.open) return;
    const items = Object.fromEntries(Object.entries(workspaces).map(([id, path]) => [path, id]));
    const selected = original && Object.hasOwn(items, original) ? original : '';
    if (selected) $('path').value = '';
    if (profiles[server]?.transport === 'shared') options($('workspace'), items, Object.keys(items)[0]);
    else options($('workspace'), { ...items, '': '自定义路径' }, selected);
    await previewEnvironment();
  } catch (error) {
    if (request === draftId) draftError(error);
  }
}
function openSwitcher(server) {
  if (switcher.open) return;
  const active = !!state.workspace;
  $('switch-title').textContent = active ? '切换工作区' : '打开工作区';
  $('use').textContent = active ? '切换' : '打开';
  options($('server'), choices(Object.keys(profiles)), server);
  switcher.showModal();
  previewServer();
}
$('server').onchange = previewServer;
$('workspace').onchange = previewEnvironment;
$('path').oninput = () => {
  if (!$('env').disabled) setChoice($('env'), '');
  $('switch-error').textContent = '';
  draftReady();
};
$('switch-cancel').onclick = () => switcher.close();
switcher.oncancel = (e) => {
  if (saving) e.preventDefault();
};
switcher.onclose = () => {
  ++draftId;
  closeMenu();
  document.body.append(menu);
};
$('switch-form').onsubmit = async (e) => {
  e.preventDefault();
  if (saving || $('use').disabled) return;
  const server = $('server').value,
    workspace = pathChoice(),
    environment = $('env').value;
  if (server === pin.server && workspace === pin.workspace && environment === state.environment) {
    switcher.close();
    return;
  }
  closeMenu();
  saving = true;
  const form = $('switch-form');
  form.inert = true;
  switcher.setAttribute('aria-busy', 'true');
  $('switch-error').textContent = '';
  let result;
  try {
    result = await call('open_workspace', { server, workspace, ...(environment ? { environment } : {}) }, false);
  } catch (error) {
    draftError(error);
  } finally {
    saving = false;
    form.inert = false;
    draftBusy(false);
  }
  if (!result) return;
  switcher.close();
  await guard(async () => {
    const view = document.querySelector<HTMLElement>('nav [data-page].active')?.dataset.page;
    const keep = result.status.id && (view === 'Monitor' || view === 'Sync');
    await activate(server, result.status, keep ? view : 'Explore');
  });
};
$('code').onclick = () => guard(() => call('open_vscode'));
document.querySelectorAll<HTMLElement>('nav [data-page]').forEach((b) => {
  b.onclick = () =>
    guard(async () => {
      const page = b.dataset.page;
      if (b.classList.contains('active')) return;
      await resumeTab(page);
      if (page === 'Explore' && state.line) void views.activity.participation.visit('v:' + state.line);
    });
});
// A workspace owns one mounted section per tab. Only an explicit reload or
// workspace change disposes it. Keeping the original nodes preserves drafts,
// scroll positions, terminal panes and the tree viewport.
let tabs: ReturnType<typeof import('../navigation').navigation>;
let tabWorkspace;
function resetTabs() {
  globalThis.KuroMimiWorkbench?.unmountExploreWorkbench?.();
  views.reader.closeReader();
  views.reader.closePreview();
  views.reader.closeDetached();
  leaveMonitor();
  tabs.reset(content);
  clearRequests();
  content.replaceChildren();
  views.reader.setReaderWidth(54);
  tabWorkspace = state;
}
function resumeTab(view) {
  if (tabs.has(view)) {
    if (view === 'Sync' && state.syncTab) {
      state.filterVersion = state.syncTab.old;
      if (!state.filterVersion) selectExperiment(state.syncTab.exp);
    } else if (view === 'Monitor') selectExperiment(state.monitorTab || '');
    else if (view === 'Explore') {
      const selected = state.exploreTab?.selected;
      if (selected?.kind === 'leaf')
        selectExperiment(selected.version === state.versions?.length ? selected.experiment : '');
    }
  }
  return show(view, true, true);
}
async function show(view, reuse = false, deliberate = false) {
  if (view === 'Overview') view = 'Explore';
  if (state.shared && view === 'Monitor') view = 'Explore';
  pageEpoch++;
  if (tabWorkspace !== state) resetTabs();
  if (views.reader.workspaceBody.classList.contains('syncing')) views.reader.rememberReader();
  const cached = tabs.has(view);
  content = tabs.open(view, state, content);
  info('');
  if (cached && reuse && content.hasChildNodes()) {
    // A link from Explore may explicitly target another edition or experiment.
    if (view === 'Monitor' && liveMonitor) {
      liveMonitor.select(state.experiment);
      return;
    }
    if (view !== 'Sync' || !state.syncTab) return;
    const old = state.filterVersion || 0;
    const exp = (old ? state.historySelections?.[old] : state.experiment) || '';
    if (state.syncTab.old === old && state.syncTab.exp === exp) return;
  }
  if (view === 'Explore') globalThis.KuroMimiWorkbench?.unmountExploreWorkbench?.();
  if (view === 'Monitor') leaveMonitor();
  if (view === 'Sync') views.reader.closeReader();
  visibleChats = null;
  content.replaceChildren();
  content.scrollTop = 0;
  if (view === 'Settings') return settings();
  if (!state.workspace) return add(btn(pin.server ? '打开工作区' : '添加服务器', () => show('Settings')));
  if (view === 'Explore') return views.explore.exploreView(reuse);
  if (!state.id)
    return add(
      node('p', '当前工作区尚未注册。'),
      btn('管理注册', () => show('Settings')),
    );
  if (view === 'Monitor') {
    state.monitorTab = state.experiment;
    liveMonitor = views.monitor.mountMonitor({ ...pin }, deliberate);
    return;
  }
  await views.reader.syncView(reuse, deliberate);
}
function fileLabel() {
  return state.sync.windows ? '在资源管理器中显示' : '在访达中显示';
}
// One read-only check per workspace opening. Cache the pending promise as
// well, so tab switches never start another scan or update a different view.
const checks = new WeakMap();
function layoutAdvice(text) {
  const issues = [];
  for (const line of text.split('\n')) {
    if (!line.trim() || /^\d+ candidate/.test(line)) continue;
    const path = line.split('  [')[0];
    if (/generated cache|notebook checkpoints/.test(line)) {
      issues.push(['可稍后处理', path, '缓存不影响同步。可在任务结束后确认是否清理。']);
    } else if (/archive structure|invalid archive root/.test(line)) {
      issues.push(['建议核对', path, '请检查归档目录是否完整、存在同名实验或有未完成的操作。']);
    } else if (/environments, runtime and archives/.test(line)) {
      issues.push(['建议核对', path, '先核对解释器和任务依赖。仍在使用的环境请保留。']);
    } else if (/missing module|missing experiment output/.test(line)) {
      issues.push(['影响同步', path, '检查同名实验和输出目录，补齐缺少的模块后重新检查。']);
    } else if (/no matching experiment/.test(line)) {
      issues.push(['影响同步', path, '缺少同名实验。请先核对目录名称和结果归属，保留现有数据。']);
    } else if (/linked files|symbolic links/.test(line)) {
      issues.push(['影响同步', path, '同步会跳过链接。请核对原始路径与工作区。']);
    } else issues.push(['建议核对', line, '核对实验目录、文件格式与用途后重新检查。']);
  }
  return issues;
}
function backgroundChecks(target, retry = false) {
  const project = { ...pin },
    current = state;
  if (!checks.has(current)) {
    const run = async (name, label) => {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          if (name === 'audit_layout' && current.id) {
            const view = await call(
              'layout_prepare',
              { ...project, id: current.id, ...(retry ? { action: 'retry' } : {}) },
              false,
            );
            if (current === state && checks.get(current) === pendingCheck) views.occam.plans.set(current, view);
            return [];
          }
          const result = await call(name, project, false);
          if (!result.exit) return [];
          if (name === 'audit_layout') return layoutAdvice(result.output);
          throw Error(result.output || '服务未就绪');
        } catch (error) {
          if (!attempt && /timeout|timed out|connection|unreachable|超时|断开/i.test(error.message)) {
            await new Promise((resolve) => setTimeout(resolve, 3000));
            if (current !== state) return [];
            continue;
          }
          return [
            ['检查未完成', label + ' · ' + error.message, '检查网络、SSH 连接和工作区权限，恢复后重新检查。'],
          ];
        }
      }
    };
    checks.set(current, Promise.all([run('audit_layout', '结构检查'), run('diagnose_server', '服务器诊断')]));
  }
  const pendingCheck = checks.get(current);
  pendingCheck.then((results) => {
    if (!target.isConnected || current !== state || checks.get(current) !== pendingCheck) return;
    views.occam.drawLayout(target, current, results.flat(), pendingCheck);
  });
}
// Only the workspace panel can obtain and redeem a scoped, single-use ticket.
function lifecyclePrompt(action, name, paths = []) {
  const deleting = action.startsWith('delete'),
    archived = action === 'delete_archive';
  const label = deleting ? '永久删除' : action === 'archive' ? '归档' : '恢复';
  const stage = action === 'delete_stage';
  const title = label + (stage ? '子实验' : archived ? '归档实验' : '实验') + '「' + name + '」？';
  const detail = archived
    ? '将永久删除服务器上的归档代码、图片、表格和报告。无法撤销。本地副本和对话保留。'
    : deleting
      ? '将永久删除服务器上的实验目录及对应的 raw、fig、tab、report，无法撤销。本机对应的同步文件夹将移至' +
        (state.sync.windows ? '回收站' : '废纸篓') +
        '。对话保留。'
      : action === 'archive'
        ? '服务器仅保留实验代码、图片、表格和报告。raw 将永久删除，撤销归档也无法找回。本地副本和对话保留。'
        : '将代码、图片、表格和报告放回原目录，创建空的 raw 文件夹。';
  const dlg = node('dialog', null, 'chat-dialog'),
    form = node('form');
  dlg.setAttribute('aria-label', title);
  const cancel = node('button', '取消'),
    ok = node('button', label, 'accent' + (action === 'restore' ? '' : ' danger'));
  cancel.type = 'button';
  cancel.onclick = () => dlg.close();
  form.append(node('h3', title), node('p', detail));
  if (deleting) {
    if (paths.length) form.append(node('pre', paths.join('\n'), 'stage-paths'));
    const field = input(stage ? '输入完整实验路径以确认' : '输入实验名以确认');
    field.autocomplete = 'off';
    field.spellcheck = false;
    ok.disabled = true;
    field.oninput = () => {
      ok.disabled = field.value !== name;
    };
    form.append(field);
  }
  form.append(row(cancel, ok));
  dlg.append(form);
  document.querySelector('main').append(dlg);
  dlg.showModal();
  cancel.focus();
  return new Promise((resolve) => {
    form.onsubmit = (e) => {
      e.preventDefault();
      if (!ok.disabled) dlg.close('ok');
    };
    dlg.onclose = () => {
      dlg.remove();
      resolve(dlg.returnValue === 'ok');
    };
  });
}
async function changeExperiment(action, name) {
  const scope = { id: state.id, experiment: name, action };
  const { ticket, paths } = await call('experiment_prepare', scope);
  if (!(await lifecyclePrompt(action, name, paths))) return;
  const result = await call('experiment_confirm', { ...scope, ticket, confirm: name });
  if (result.experiment !== name || result.action !== action) throw Error('请刷新实验列表并核对操作结果。');
  if (action === 'restore') selectExperiment(name);
  else if (action !== 'delete_archive' && state.experiment === name) selectExperiment('');
  checks.delete(state);
  const message = {
    archive: '已归档，raw 已永久清除。',
    restore: '已恢复实验。',
    delete: '服务器实验已永久删除。',
    delete_archive: '归档已永久删除。',
  };
  try {
    await show('Explore');
  } catch (e) {
    info((result.localWarning || message[action]) + '列表刷新失败，请重新打开探索页。', true);
    return;
  }
  if (result.excluded) state.sync.excluded = result.excluded;
  info(
    result.localWarning ||
      message[action] +
        (result.trashed ? (state.sync.windows ? '本地副本已移至回收站。' : '本地副本已移至废纸篓。') : ''),
    !!result.localWarning,
  );
  if (action === 'archive') $('notice').append(btn('撤销归档', () => changeExperiment('restore', name)));
}
async function archivedExperiments() {
  const { archives, pending } = await call('archive_list', { id: state.id });
  const dlg = node('dialog', null, 'chat-dialog archives'),
    title = node('h3', '已归档的实验');
  dlg.setAttribute('aria-label', title.textContent);
  const close = node('button', '关闭');
  close.onclick = () => dlg.close();
  dlg.append(title);
  if (pending) dlg.append(node('p', '有未完成的操作，请核对 .archive 下的暂存目录。', 'error'));
  if (!archives.length) dlg.append(node('p', '暂无归档实验。'));
  let choice: [string, string];
  for (const name of archives) {
    const restore = node('button', '恢复'),
      remove = node('button', null, 'trash');
    restore.title = '恢复 ' + name;
    remove.title = '永久删除 ' + name;
    for (const b of [restore, remove]) b.setAttribute('aria-label', b.title);
    remove.append(icon('trash'));
    restore.onclick = () => {
      choice = ['restore', name];
      dlg.close();
    };
    remove.onclick = () => {
      choice = ['delete_archive', name];
      dlg.close();
    };
    const item = row(node('span', name), views.activity.participation.group('e:' + name), restore, remove);
    item.className = 'line';
    dlg.append(item);
  }
  dlg.append(row(close));
  document.querySelector('main').append(dlg);
  await new Promise<void>((resolve) => {
    dlg.onclose = () => {
      dlg.remove();
      resolve();
    };
    dlg.showModal();
    close.focus();
  });
  if (choice) await changeExperiment(...choice);
}
function renamePrompt(title, current, description, action = '重命名', scope = {}) {
  const dlg = node('dialog', null, 'chat-dialog'),
    form = node('form'),
    field = input(title, current);
  field.maxLength = 120;
  field.autocomplete = 'off';
  field.spellcheck = false;
  const cancel = node('button', '取消'),
    ok = node('button', action, 'accent');
  cancel.type = 'button';
  cancel.onclick = () => dlg.close();
  ok.disabled = true;
  field.oninput = () => {
    ok.disabled = !field.value.trim() || field.value.trim() === current;
  };
  form.append(node('h3', title), field, node('p', description), row(cancel, ok));
  dlg.append(form);
  dlg.setAttribute('aria-label', title);
  document.querySelector('main').append(dlg);
  views.explore.assistInput(field, title.includes('对话') ? 'note' : 'name', scope);
  dlg.showModal();
  field.select();
  return new Promise<string>((done) => {
    form.onsubmit = (e) => {
      e.preventDefault();
      if (!ok.disabled) dlg.close('ok');
    };
    dlg.onclose = () => {
      dlg.remove();
      done(dlg.returnValue === 'ok' ? field.value.trim() : '');
    };
  });
}
async function renameExperiment(name, undo = '') {
  const target =
    undo ||
    (await renamePrompt(
      '重命名实验',
      name,
      '将更新服务器实验目录、输出目录、本地副本和关联对话。代码中的固定路径需另行核对。',
    ));
  if (!target) return;
  const scope = { id: state.id, experiment: name, action: 'rename', target };
  const { ticket } = await call('experiment_prepare', scope);
  if (!(await ask('将「' + name + '」改为「' + target + '」？', '包括服务器上的原始数据目录。不会修改实验代码。')))
    return;
  const result = await call('experiment_confirm', { ...scope, ticket, confirm: name });
  state.sync.excluded = result.excluded;
  checks.delete(state);
  if (state.experiment === name) selectExperiment(target);
  await show('Explore');
  info('实验已重命名。');
  if (!undo) $('notice').append(btn('撤销', () => renameExperiment(target, name)));
}
function isPinned(kind, key) {
  return state.pins?.[kind]?.includes(key) || false;
}
function ordered(items, kind, key) {
  const ids = state.pins?.[kind] || [];
  const rank = (v) => {
    const i = ids.indexOf(key(v));
    return i < 0 ? Infinity : i;
  };
  return [...items].sort((a, b) => rank(a) - rank(b));
}
function pinEntry(entry, experiment, binding?: string) {
  const on = isPinned(binding ? 'chat' : 'experiment', binding || experiment);
  entry(on ? '取消置顶' : '置顶', 'pin', async () => {
    state.pins = await call('panel_pin', {
      experiment,
      ...(binding ? { binding } : {}),
      action: on ? 'unpin' : 'pin',
    });
    if (visibleChats.theory) return views.explore.paintTheory(visibleChats.chats);
    renderOverview(visibleChats.list, visibleChats.chats, state.experiment);
  });
}
function moreButton(title, fill) {
  const button = node('button', null, 'exp-more');
  button.title = title;
  button.setAttribute('aria-label', title);
  button.setAttribute('aria-haspopup', 'menu');
  button.setAttribute('aria-expanded', 'false');
  button.append(icon('more'));
  button.onclick = () => {
    if (locked) return;
    const popup = node('div', null, 'menu exp-actions');
    popup.popover = 'auto';
    popup.setAttribute('role', 'menu');
    popup.setAttribute('aria-label', title);
    const entry = (label, glyph, fn) => {
      const b = node('button', label);
      b.prepend(typeof glyph === 'string' ? icon(glyph) : glyph);
      b.setAttribute('role', 'menuitem');
      b.onclick = () => {
        popup.hidePopover();
        if (button.isConnected) guard(fn);
      };
      popup.append(b);
      return b;
    };
    fill(entry);
    document.body.append(popup);
    popup.showPopover();
    button.setAttribute('aria-expanded', 'true');
    const rect = button.getBoundingClientRect();
    popup.style.left = Math.max(6, rect.right - popup.offsetWidth) + 'px';
    popup.style.top =
      Math.max(
        4,
        rect.bottom + popup.offsetHeight + 8 > innerHeight ? rect.top - popup.offsetHeight - 4 : rect.bottom + 4,
      ) + 'px';
    const dismiss = () => popup.hidePopover();
    const scroll = (e) => {
      if (!popup.contains(e.target)) dismiss();
    };
    window.addEventListener('resize', dismiss);
    window.addEventListener('blur', dismiss);
    window.addEventListener('scroll', scroll, true);
    popup.onbeforetoggle = (e) => {
      if (e.newState !== 'closed') return;
      window.removeEventListener('resize', dismiss);
      window.removeEventListener('blur', dismiss);
      window.removeEventListener('scroll', scroll, true);
      button.setAttribute('aria-expanded', 'false');
      queueMicrotask(() => popup.remove());
    };
    popup.onkeydown = (e) => {
      if (e.key === 'Escape') button.focus({ preventScroll: true });
      if (!['ArrowUp', 'ArrowDown'].includes(e.key)) return;
      e.preventDefault();
      const items = [...popup.children] as HTMLElement[],
        offset = e.key === 'ArrowDown' ? 1 : -1;
      items[(items.indexOf(document.activeElement as HTMLElement) + offset + items.length) % items.length].focus();
    };
    (popup.firstElementChild as HTMLElement).focus({ preventScroll: true });
  };
  return button;
}
function experimentMenu(name, local?) {
  return moreButton('管理实验 ' + name, (entry) => {
    if (canEditExperiment()) entry('重命名', 'pencil', () => renameExperiment(name));
    pinEntry(entry, name);
    if (canEditExperiment()) entry('检查项目结构', 'check', () => views.occam.recheckLayout());
    if (local) {
      if (!local.excluded())
        entry(fileLabel(), state.sync.windows ? 'folder' : 'finder', () =>
          call('open_folder', { experiment: name }),
        );
      entry(local.excluded() ? '恢复本地同步' : '移除本地副本', local.excluded() ? 'sync' : 'trash', local.run);
    }
    if (!canEditExperiment()) return;
    entry('归档实验', 'archive', () => changeExperiment('archive', name)).className = 'section-start';
    entry('永久删除实验', 'trash', () => changeExperiment('delete', name)).className = 'permanent';
  });
}
async function overview(expanded = state.filterVersion ? '' : state.experiment, reuse = false) {
  return pageRead(
    'Overview',
    () => call('list_experiments'),
    ({ experiments: list, chats = [], pins, versions = [], role }) => {
      updateRole(role);
      state.versions = versions;
      if (expanded && list.includes(expanded)) state.filterVersion = 0;
      state.pins = pins;
      renderOverview(list, chats, expanded);
    },
    reuse,
  );
}
let visibleChats = null;
function renderOverview(list, chats, expanded) {
  document.querySelector<HTMLElement>('.exp-actions:popover-open')?.hidePopover();
  visibleChats = { list, chats };
  state.experiments = list;
  if (state.experiment && !list.includes(state.experiment)) selectExperiment('');
  if (list.includes(expanded)) selectExperiment(expanded);
  content.replaceChildren();
  const versions = state.versions || [],
    n = versions[state.filterVersion - 1] ? state.filterVersion : versions.length;
  const historical = versions.length && n < versions.length;
  const toggle = btn('新建实验', () => views.chats.createChat(), true, 'plus');
  const bar = node('div', null, 'toolbar');
  const issues = node('details', null, 'check-issues');
  issues.hidden = true;
  if (versions.length) {
    const menu = Object.fromEntries(
      versions
        .map((v) => [
          'v' + v.version,
          '主线 ' + v.version + (v.version === versions.length ? ' · 当前' : ' · 只读'),
        ])
        .reverse(),
    );
    const editions = select(
      menu,
      'v' + n,
      (val) => {
        state.filterVersion = Number(val.slice(1));
        if (state.filterVersion === versions.length) state.filterVersion = 0;
        renderOverview(list, chats, '');
      },
      '实验归属',
    );
    editions.dataset.head = 'v' + versions.length;
    editions.classList.toggle('mainline-head', !historical);
    bar.append(editions);
  }
  if (historical) {
    const old = versions[n - 1];
    bar.append(
      btn('查看总纲', async () => {
        state.line = n;
        await show('Explore');
        void views.activity.participation.visit('v:' + n);
      }),
    );
    add(bar);
    for (const name of old.experiments) {
      const archived = old.archived?.includes(name);
      const label = node('span', name);
      const item = row(icon('folder'), label);
      item.className = 'line old-run';
      if (archived) item.append(node('small', '已归档'), views.activity.participation.group('e:' + name));
      else {
        item.append(
          btn('查看成果', () => views.explore.oldResults(n, name)),
          views.activity.participation.group('e:' + name),
        );
        if (canEditExperiment())
          item.append(
            moreButton('历史实验 ' + name, (entry) => {
              entry('继承代码', 'plus', () => views.explore.inheritExperiment(n, name));
            }),
          );
      }
      add(item);
      if (!archived && state.id) add(views.explore.conclusionRow(name, n));
    }
    if (!old.experiments.length) add(node('p', '此版本没有实验。'));
    return;
  }
  bar.append(issues);
  if (state.id && canEditExperiment()) {
    const archive = btn('', archivedExperiments, false, 'archive');
    archive.className = 'archive-open';
    archive.title = '已归档的实验';
    archive.setAttribute('aria-label', archive.title);
    archive.setAttribute('aria-haspopup', 'dialog');
    bar.append(archive);
  }
  if (canEditExperiment()) bar.append(toggle);
  if (state.role && state.role !== 'full') bar.prepend(node('small', roleLabels[state.role]));
  add(bar);
  const current = state;
  const check = () => {
    if (current === state && canEditExperiment() && issues.isConnected) backgroundChecks(issues);
  };
  if (checks.has(current)) check();
  else setTimeout(check, 400);
  const groups = new Map(ordered(list, 'experiment', (n) => n).map((name) => [name, []]));
  for (const chat of chats) groups.get(chat.experiment)?.push(chat);
  for (const [name, records] of groups) {
    const item = views.chats.experimentRow(name, records, expanded === name);
    if (!state.id) continue;
    if (!state.sync.supported) {
      item.append(experimentMenu(name));
      continue;
    }
    const excluded = () => state.sync.excluded?.includes(name);
    const action = experimentMenu(name, { excluded, run: changeLocal });
    async function changeLocal() {
      const restore = excluded();
      const detail = restore
        ? '此实验将重新纳入同步范围，不会立即下载。'
        : '将停止同步此实验。服务器文件和运行中的任务不受影响。';
      if (
        !(await ask(
          (restore ? '恢复' : '移除') + '「' + name + '」的' + (restore ? '本地同步' : '本地副本') + '？',
          detail,
          !restore,
        ))
      ) {
        requestAnimationFrame(() => action.focus({ preventScroll: true }));
        return;
      }
      const result = await call(restore ? 'restore_local_sync' : 'remove_local_copy', {
        id: state.id,
        experiment: name,
        confirm: name,
      });
      state.sync.excluded = result.excluded;
      info(
        restore
          ? '已恢复同步范围。可在同步页按需拉取。'
          : result.trashed
            ? state.sync.windows
              ? '已移至回收站，已停止该实验的本地同步。'
              : '已移至废纸篓，已停止该实验的本地同步。'
            : '已停止该实验的本地同步。',
      );
    }
    item.append(action);
  }
  if (!groups.size) add(node('p', '暂无实验。'));
}
function settings() {
  if (Object.keys(profiles).length) {
    const change = btn(state.workspace ? '切换工作区' : '打开工作区', () => openSwitcher(pin.server));
    change.setAttribute('aria-haspopup', 'dialog');
    change.setAttribute('aria-controls', 'switcher');
    const workspace = row(node('strong', state.id || pin.server), change);
    workspace.classList.add('workspace-choice');
    add(workspace);
  }
  views.invites.teamInvites.settings();
  const updatesBox = node('div');
  updatesBox.id = 'updates-box';
  add(updatesBox);
  views.updates.desktopUpdates.render();
  if (state.workspace) {
    const id = input('工作区标识', state.id || '');
    id.disabled = !!state.id;
    if (state.id && !state.isAdmin) add(node('h3', '工作区权限'), node('p', roleLabels[state.role]));
    else
      add(
        node('h3', '工作区注册'),
        node('p', pin.workspace),
        row(
          id,
          btn(state.id ? '取消注册' : '注册', async () => {
            if (
              !(await ask(
                state.id ? '取消工作区注册？' : '注册工作区？',
                state.id ? '将停止此工作区的监控和同步。' : '将本机绑定为工作区的唯一管理员。',
              ))
            )
              return;
            await call(state.id ? 'unregister_workspace' : 'register_workspace', { id: id.value });
            await activate(pin.server, await call('workspace_status'));
          }),
        ),
      );
  }
  const labels = {
    server: '服务器名称',
    host: '主机地址',
    port: 'SSH 端口',
    user: '用户名',
    distribution: 'WSL 发行版',
    linux_user: 'Linux 用户',
    identity_file: '本地密钥路径',
  };
  const keys = Object.keys(labels);
  const fields = Object.fromEntries(keys.map((k) => [k, input(labels[k])]));
  const transport = select({ linux: 'Linux', 'windows-wsl': 'Windows + WSL' }, 'linux', () => {}, '连接方式');
  function fill(server) {
    const profile = profiles[server] || {};
    setChoice(transport, profile.transport || 'linux');
    for (const k of keys) fields[k].value = k === 'server' ? server : profile[k] || '';
    fields.server.disabled = !!server;
  }
  const editable = Object.keys(profiles).filter((k) => profiles[k].transport !== 'shared');
  const which = select(
    { '': '添加服务器', ...choices(editable) },
    editable.includes(pin.server) ? pin.server : '',
    fill,
    '服务器配置',
  );
  fill(which.value);
  add(node('h3', '服务器配置'), row(which, transport));
  for (let i = 0; i < keys.length; i += 2)
    add(
      row(
        ...keys.slice(i, i + 2).map((k) => {
          const l = node('label', labels[k]);
          l.append(fields[k]);
          return l;
        }),
      ),
    );
  add(
    node('p', '密钥只填写本机文件路径，首次 SSH 授权需在终端完成。'),
    btn(
      '保存配置',
      async () => {
        const a: Record<string, any> = { transport: transport.value };
        for (const k of keys)
          if (fields[k].value) a[k] = k.endsWith('port') ? Number(fields[k].value) : fields[k].value;
        if (!(await ask('保存服务器配置？', '下次连接将使用新配置。'))) return;
        const v = await call(which.value ? 'update_server' : 'add_server', a, false);
        profiles = v.servers;
        if (!state.workspace) await init({ ...v, pinned: { server: a.server } });
        else {
          await show('Settings');
          info('服务器配置已保存。');
        }
      },
      true,
    ),
  );
}
// The webviews can be sandboxed in unrelated origins. Arbitrate in the local
// host instead of depending on localStorage or a shared browser process.
const panelOwner = (() => {
  const main = document.querySelector('main');
  let id: string, mode = 'new', seed, timer, epoch = 0, started = false;
  // Same-origin frames can wake each other immediately. The local lease is
  // authoritative even for isolated webviews or suspended background tabs.
  let channel: BroadcastChannel;
  try {
    channel = new BroadcastChannel('kuromimi-panel-' + clientName);
    channel.onmessage = () => {
      if (mode === 'active') void heartbeat('renew');
    };
  } catch {}
  async function raw(name, args) {
    const params = { ...args, panelSession: id, panelModule };
    return agy ? AgyHost.callTool(name, params) : rpc('tools/call', { name, arguments: params });
  }
  function suspend(next: 'retired' | 'hidden' | 'closed') {
    if (mode === 'closed' || mode === next) return;
    const release = mode === 'active' || mode === 'claiming';
    mode = next;
    epoch++;
    clearTimeout(timer);
    clearRequests();
    liveMonitor?.pause();
    views.status.mimi.reset(false);
    closeMenu();
    pageEpoch++;
    if (release && next !== 'retired') raw('panel_session', { action: 'release' }).catch(() => {});
    if (next === 'retired') {
      // Only dismiss this plugin surface. Never close a host window or conversation.
      main.inert = true;
      // Preserve the host's measured frame size so it can restore a retained tab.
      main.style.visibility = 'hidden';
      try {
        if (!agy) Promise.resolve(globalThis.openai?.requestClose?.()).catch(() => {});
      } catch {}
    }
  }
  function stop() {
    suspend('closed');
    leaveMonitor();
  }
  const frameHidden = () =>
    document.hidden || !window.innerWidth || !window.innerHeight;
  async function heartbeat(action: 'claim' | 'renew') {
    if (mode === 'closed' || frameHidden()) return;
    const rev = ++epoch;
    clearTimeout(timer);
    if (action === 'claim' && mode !== 'active') {
      mode = 'claiming';
      id = Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join('');
    }
    let result;
    try {
      const res = await raw('panel_session', { action });
      result = res.structuredContent || JSON.parse(res.content[0].text);
      if (res.isError) throw Error();
    } catch {
      if (rev === epoch) timer = setTimeout(() => heartbeat(action), 1500);
      return;
    }
    if (rev !== epoch) return;
    if (!result.active) {
      suspend('retired');
      return;
    }
    const opening = mode !== 'active';
    mode = 'active';
    main.style.visibility = '';
    main.inert = false;
    timer = setTimeout(() => heartbeat('renew'), 4000);
    if (action === 'claim') channel?.postMessage('claimed');
    if (opening) {
      if (!started || (!state.workspace && !switcher.open)) {
        started = true;
        await guard(async () => {
          const data = seed || (await call('list_servers', {}, false));
          seed = null;
          await init(data);
        });
      } else {
        views.status.mimi.reset(state.sync?.enabled);
        liveMonitor?.resume();
      }
    }
    if (mode === 'active' && (result.activityChanged || (opening && state.workspace)))
      void views.activity.participation.refresh();
    if (mode === 'active') void views.invites.teamInvites.tick(result.inbox || {});
  }
  function start(data?) {
    if (mode !== 'new') return;
    seed = data;
    mode = 'hidden';
    onVisibility();
  }
  function onVisibility() {
    if (mode === 'closed' || mode === 'new') return;
    if (frameHidden()) suspend('hidden');
    else if (mode === 'hidden') void heartbeat('claim');
  }
  function onReturn() {
    if (!frameHidden() && mode === 'retired') void heartbeat('claim');
  }
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('resize', onVisibility);
  window.addEventListener('focus', () => {
    // Focus can return before an isolated webview has received its next renewal.
    if (mode === 'active') void heartbeat('claim');
    else onReturn();
  });
  document.addEventListener('pointerdown', onReturn, true);
  window.addEventListener('pagehide', stop);
  window.addEventListener('pageshow', (e) => {
    if (e.persisted && mode === 'closed') {
      mode = 'new';
      start();
    }
  });
  async function request(name, args) {
    if (mode !== 'active') throw Error('此面板已暂停。');
    const owner = id;
    const result = await requestOnce(state, name, args, () => raw(name, args));
    if (owner !== id) throw Error('面板已切换。');
    if (result.structuredContent?.inactive) suspend('retired');
    if (mode !== 'active') throw Error('此面板已暂停。');
    return result;
  }
  return { start, stop, request, paused: () => mode !== 'active' };
})();

export function mountPanel(modules: Views) {
  views = modules;
  for (const event of ['pointerdown', 'keydown', 'input']) {
    views.reader.workspaceBody.addEventListener(event, () => pageEpoch++, true);
  }
  tabs = globalThis.KuroMimiWorkbench.navigation(views.reader.workspaceBody, views.reader.divider);
  if (agy) {
    window.addEventListener('pagehide', () => {
      leaveMonitor();
      views.reader.closeReader();
      views.reader.closePreview();
      views.reader.closeDetached();
      closeMenu();
    });
    let initializedFromResult = false;
    AgyHost.connect({
      onToolInput() {
        if (!state.workspace && !initializedFromResult) info('正在连接工作区…');
      },
      onToolResult(result) {
        const data = result?.structuredContent;
        if (data?.servers) {
          initializedFromResult = true;
          panelOwner.start(data);
        }
      },
      onThemeChange() {
        liveMonitor?.appearance();
      },
    })
      .then(() => {
        if (AgyHost.isSidecar) {
          if (!initializedFromResult && !state.workspace && !switcher.open) panelOwner.start();
          return;
        }
        // If opened from an entrypoint before toolResult arrives, fall back gracefully after a brief wait.
        setTimeout(() => {
          if (!initializedFromResult && !state.workspace && !switcher.open) {
            panelOwner.start();
          }
        }, 800);
      })
      .catch((e) => info(e.message, true));
  } else
    rpc('ui/initialize', {
      appInfo: { name: 'KuroMimi', version: '__KUROMIMI_VERSION__' },
      appCapabilities: {},
      protocolVersion: '2026-01-26',
    })
      .then((result) => {
        notify('ui/notifications/initialized');
        // Some entrypoints deliver no tool result. A later replay cannot take ownership twice.
        setTimeout(() => panelOwner.start(), 800);
        applyAppearance(result?.hostContext);
        new ResizeObserver(() =>
          notify('ui/notifications/size-changed', { height: document.querySelector('main').offsetHeight }),
        ).observe(document.querySelector('main'));
      })
      .catch((e) => info(e.message, true));
}

export {
  content,
  checks,
  state,
  node,
  backgroundChecks,
  pin,
  call,
  invalidatePages,
  info,
  btn,
  layoutAdvice,
  ask,
  icon,
  agy,
  selectExperiment,
  select,
  add,
  choices,
  options,
  renderer,
  input,
  clientName,
  row,
  locked,
  switcher,
  visibleChats,
  show,
  isPinned,
  ordered,
  moreButton,
  renamePrompt,
  pinEntry,
  guard,
  fileLabel,
  canEditExperiment,
  lifecyclePrompt,
  rememberPage,
  owner,
  $,
  renameExperiment,
  changeExperiment,
  archivedExperiments,
  updateRole,
  pageRead,
  roleLabels,
  overview,
  requestTool,
  profiles,
  activate,
};

Object.assign(globalThis, { backgroundChecks });
