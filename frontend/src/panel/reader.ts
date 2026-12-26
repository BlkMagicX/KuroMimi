import { showActions } from '../controls';
import { barOf, renderFile, nativeFirst } from './preview';
export { closeDetached } from './preview';
import { extOf, formatOf, toolButton, type RenderTarget } from './render';
import {
  views,
  icon,
  node,
  state,
  content,
  from64,
  call,
  btn,
  add,
  guard,
  ask,
  fileLabel,
  input,
  locked,
  selectExperiment,
  info,
  canEditExperiment,
  moreButton,
  lifecyclePrompt,
  checks,
  ordered,
  select,
  show,
  rememberPage,
  owner,
  switcher,
  row,
} from './panel';
import { foldExperiment, experimentDisclosure, disclosureFold } from './chats';
import { participation } from './activity';
import { mimi } from './status';

// One metadata request for the selected experiment. Filtering and folder navigation stay local.
let closeReader = () => {},
  rememberReader = () => {};
const kinds = { fig: '图', tab: '表', doc: '文档' };
function fileCategory(path) {
  const ext = extOf(path);
  const segs = path.split('/');
  if (
    formatOf(path).icon === 'photo' ||
    (ext === 'pdf' && segs.slice(1, -1).includes('fig'))
  )
    return 'fig';
  if (['csv', 'tsv'].includes(ext) || (['json', 'jsonl'].includes(ext) && segs[1] === 'tab')) return 'tab';
  return 'doc';
}
// Shared file glyphs for the Sync list and its reader.
function fileIcon(path) {
  const type = formatOf(path).icon;
  const svg = icon(type);
  svg.dataset.fileIcon = type;
  return svg;
}
function size(n) {
  return n >= 1073741824
    ? (n / 1073741824).toFixed(1) + ' GB'
    : n < 1024
      ? n + ' B'
      : n < 1048576
        ? (n / 1024).toFixed(1) + ' KB'
        : (n / 1048576).toFixed(1) + ' MB';
}
const readerDock = document.getElementById('reader-dock');
const divider = document.getElementById('reader-divider');
const workspaceBody = document.getElementById('workspace-body');
function setReaderWidth(percent) {
  const value = Math.round(Math.max(24, Math.min(72, percent)));
  workspaceBody.style.setProperty('--reader-width', value + '%');
  divider.setAttribute('aria-valuenow', String(value));
}
divider.setAttribute('aria-valuemin', '24');
divider.setAttribute('aria-valuemax', '72');
setReaderWidth(54);
divider.onpointerdown = (e) => {
  if (e.button === 0) divider.setPointerCapture(e.pointerId);
};
divider.onpointermove = (e) => {
  if (!divider.hasPointerCapture(e.pointerId)) return;
  const rect = workspaceBody.getBoundingClientRect();
  setReaderWidth(((rect.right - e.clientX - divider.offsetWidth / 2) * 100) / rect.width);
};
divider.ondblclick = () => setReaderWidth(54);
divider.onkeydown = (e) => {
  if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
  e.preventDefault();
  setReaderWidth(Number(divider.getAttribute('aria-valuenow')) + (e.key === 'ArrowLeft' ? 3 : -3));
};
interface Preview extends RenderTarget {
  key: string;
  path: string;
  tab: HTMLButtonElement;
  pane: HTMLElement;
  group: HTMLElement;
  expand: HTMLButtonElement;
}
const readers = new Map<string, Preview>();
const tabList = node('div', null, 'reader-tabs');
tabList.setAttribute('role', 'tablist');
tabList.setAttribute('aria-label', '预览文件');
let reading: Preview;
let serial = 0;
let moving: Preview | undefined;
function tabOrder() {
  return Array.from(tabList.children, el => readers.get((el as HTMLElement).dataset.key));
}
function moveTab(item: Preview, to: Preview) {
  if (!item.current() || !to?.current() || item === to) return;
  const order = tabOrder();
  if (order.indexOf(item) < order.indexOf(to)) to.group.after(item.group);
  else to.group.before(item.group);
  item.tab.scrollIntoView({block:'nearest',inline:'nearest'});
}
function tabCommands(item: Preview, e: MouseEvent) {
  e.preventDefault();
  const list = tabOrder();
  const popup = node('div', null, 'menu exp-actions');
  const command = (label: string, glyph: string, fn: () => void, disabled = false) => {
    const b = node('button', label);
    b.prepend(icon(glyph));
    b.disabled = disabled;
    b.onclick = () => {
      popup.hidePopover();
      if (item.current()) fn();
    };
    popup.append(b);
  };
  command('移至独立窗口', 'newWindow', () => moveToWindow(item), !item.detach);
  command('关闭标签页', 'close', () => removeTab(item));
  const closeMany = (label: string, batch: Preview[]) =>
    command(label, 'close', () => { activate(item); batch.forEach(removeTab); }, !batch.length);
  closeMany('关闭其他标签页', list.filter(t => t !== item));
  closeMany('关闭右侧标签页', list.slice(list.indexOf(item) + 1));
  readerDock.append(popup);
  showActions(item.tab, popup, () => popup.remove(), e.detail || e.clientX ? {x:e.clientX, y:e.clientY} : undefined);
}
function moveToWindow(item: Preview) {
  if (item.detach?.()) removeTab(item);
  else info('独立窗口未能打开，已保留当前标签。', true);
}
// The WebView can deliver drops inside the workspace. For external drops
// the tab menu also offers the same explicit move, including keyboard use.
workspaceBody.addEventListener('dragover', e => {
  if (moving && !readerDock.contains(e.target as Node)) e.preventDefault();
});
workspaceBody.addEventListener('drop', e => {
  if (!moving || readerDock.contains(e.target as Node)) return;
  e.preventDefault();
  const item = moving;
  moving = undefined;
  if (item.current()) moveToWindow(item);
});

function activate(item: Preview) {
  reading = item;
  workspaceBody.classList.remove('browse-files');
  for (const view of readers.values()) {
    view.pane.hidden = view !== item;
    view.tab.setAttribute('aria-selected', String(view === item));
    view.tab.tabIndex = view === item ? 0 : -1;
  }
  workspaceBody.querySelector('.sync-tree [aria-current="true"]')?.removeAttribute('aria-current');
  if (item) {
    workspaceBody.querySelector('.sync-tree .browser-item[title="' + CSS.escape(item.path) + '"]')
      ?.setAttribute('aria-current', 'true');
    item.tab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    sizeReader(workspaceBody.classList.contains('reading'));
  } else {
    readerDock.replaceChildren();
    workspaceBody.classList.remove('reading');
  }
  readerDock.hidden = divider.hidden = !item;
}
function removeTab(item: Preview) {
  if (!item.current()) return;
  const order = tabOrder();
  const i = order.indexOf(item);
  const focused = item.group.contains(document.activeElement);
  if (moving === item) moving = undefined;
  item.dispose?.();
  readers.delete(item.key);
  item.group.remove();
  item.pane.remove();
  if (reading === item) activate(order[i - 1] || order[i + 1]);
  if (focused) reading?.tab.focus();
}
function closePreview() {
  for (const item of readers.values()) item.dispose?.();
  moving = undefined;
  readers.clear();
  tabList.replaceChildren();
  activate(null);
}
function sizeReader(full: boolean) {
  workspaceBody.classList.toggle('reading', full);
  const expand = reading.expand;
  expand.setAttribute('aria-pressed', String(full));
  expand.title = full ? '恢复分栏' : '展开预览';
  expand.setAttribute('aria-label', expand.title);
}
function keyOf(args) {
  return JSON.stringify([args.version || state.filterVersion || 0, args.path, args.action || '']);
}
export function activatePreview(args) {
  const existing = readers.get(keyOf(args));
  if (existing) activate(existing);
  return Boolean(existing);
}
function openPreview(title, args) {
  const key = keyOf(args);
  const path = args.version ? args.path.replace(/^outputs\//, '') : args.path;
  const back = toolButton('返回文件列表', 'back', () => {
    workspaceBody.classList.remove('reading');
    workspaceBody.classList.add('browse-files');
  });
  back.classList.add('reader-back');
  const group = node('div', null, 'reader-tab');
  group.dataset.key = key;
  const tab = node('button');
  tab.append(fileIcon(path), node('span', title));
  tab.title = path;
  tab.setAttribute('role', 'tab');
  const pane = node('section', null, 'reader-pane');
  pane.setAttribute('role', 'tabpanel');
  pane.setAttribute('aria-label', title);
  tab.id = 'reader-tab-' + ++serial;
  pane.id = 'reader-pane-' + serial;
  pane.setAttribute('aria-labelledby', tab.id);
  tab.setAttribute('aria-controls', pane.id);
  const expand = toolButton('展开预览', 'expand', () => sizeReader(!workspaceBody.classList.contains('reading')));
  const item: Preview = {
    key, path, tab, pane, group, expand, controls: [back, expand],
    tools: barOf(), body: node('div', null, 'preview-body'),
    current: () => readers.get(key) === item,
  };
  group.append(tab, toolButton('关闭 ' + title, 'close', () => removeTab(item)));
  tab.draggable = true;
  tab.ondragstart = e => {
    moving = item;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('application/x-kuromimi-tab', tab.id);
  };
  group.ondragover = e => { if (moving) e.preventDefault(); };
  group.ondrop = e => {
    if (!moving) return;
    e.preventDefault();
    moveTab(moving, item);
    moving = undefined;
  };
  tab.ondragend = () => { moving = undefined; };
  tab.oncontextmenu = e => tabCommands(item, e);
  tab.onclick = () => activate(item);
  tab.onauxclick = e => { if (e.button === 1) removeTab(item); };
  tab.onkeydown = e => {
    const tabs = tabOrder();
    const i = tabs.indexOf(item);
    const index = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: tabs.length - 1 }[e.key];
    if (e.key === 'Delete') removeTab(item);
    else if (e.altKey && e.shiftKey && index !== undefined) moveTab(item, tabs[index]);
    else if (index !== undefined) activate(tabs[(index + tabs.length) % tabs.length]);
    else return;
    e.preventDefault();
    reading?.tab.focus();
  };
  readers.set(key, item);
  if (!tabList.parentElement) readerDock.append(tabList);
  tabList.append(group);
  pane.append(item.tools, item.body);
  readerDock.append(pane);
  item.body.append(node('div', null, 'reader-spin'));
  activate(item);
  return item;
}

// The host has one chunk buffer. Finish a file before starting another, even
// when a second tab is opened while the first is still loading.
let queue = Promise.resolve();
function publishedBytes(scope, file, current) {
  const result = queue.then(() => current() ? readChunks(scope, file, current) : undefined);
  queue = result.then(() => {}, () => {});
  return result;
}
async function readChunks(scope, file, current) {
  if (file.size>24*1024*1024 && !(await ask('分段载入大文件？',size(file.size)+'，完整预览将占用本机内存。'))) throw Error('已取消载入。');
  let bytes,
    offset = 0;
  do {
    const part = await call('published_read', { ...scope, ...(offset ? { start: offset } : {}) });
    if (!current()) return;
    if (part.size !== file.size) throw Error('文件已更新，请刷新。');
    bytes ??= new Uint8Array(part.size);
    const block = atob(part.data);
    if (offset + block.length > part.size || (!block.length && offset < part.size)) throw Error('预览中断，请重试。');
    for (let i = 0; i < block.length; i++) bytes[offset++] = block.charCodeAt(i);
  } while (offset < file.size);
  return bytes;
}

// Range-backed text panes never concatenate the entire source. Carry at
// most three bytes of a split UTF-8 scalar into the following page.
async function remoteText(item: Preview, scope, file, refresh) {
  const original = item.controls, offsets = [0];
  async function page(index: number) {
    const start = offsets[index];
    let part;
    try {
      part = await call('published_read', {...scope,...(start ? {start} : {})});
    } catch (e) {
      if (!e.message?.includes('文件列表已过期') || !refresh) throw e;
      await refresh();
      if (!item.current()) return;
      part = await call('published_read', {...scope,...(start ? {start} : {})});
    }
    if (!item.current()) return;
    if (part.size !== file.size) throw Error('文件已更新，请刷新。');
    const data = from64(part.data);
    let size = data.length;
    const more = start + size < part.size;
    const decoder = new TextDecoder('utf-8', {fatal:true,ignoreBOM:start>0});
    let text: string;
    for (;;) {
      try {
        text = decoder.decode(data.subarray(0,size));
        break;
      } catch {
        if (!more || data.length-size >= 3) throw Error('此文件不是 UTF-8 文本。');
        size--;
      }
    }
    if (size <= 0) throw Error('预览中断，请重试。');
    item.controls = [...original, node('small', (start+1) + '–' + (start+size) + ' / ' + part.size + ' B')];
    if (index) item.controls.push(btn('上一段', () => page(index-1)));
    if (more) {
      offsets[index+1] = start+size;
      item.controls.push(btn('下一段', () => page(index+1)));
    }
    await renderFile(item, file.path+'.txt', text);
    item.body.scrollTop=0;
  }
  await page(0);
}

// Keep the listing and edition from the user's click, including on fallback.
export async function previewOutput(scope, file, fresh, inline = false, refresh = undefined) {
  if (!fresh()) return false;
  if (activatePreview(scope)) return true;
  if (!inline && await nativeFirst(scope, fresh)) return true;
  if (!fresh()) return false;
  if (activatePreview(scope)) return true;
  const item = openPreview((scope.action === 'diff' ? '对比 · ' : '') + file.path.split('/').pop(), scope);
  item.nativeScope = scope;
  try {
    if (scope.action === 'diff') {
      const pages = [0], baseControls = item.controls;
      let revision: string;
      async function showPage(n: number) {
        const result = await call('review_diff', { path: file.path, start: pages[n], ...(revision ? {revision} : {}) });
        if (!item.current()) return;
        if (revision && result.revision !== revision) throw Error('差异已变化，请重新打开。');
        revision = result.revision;
        const controls: HTMLElement[] = [...baseControls];
        if (n) controls.push(btn('上一页', () => showPage(n-1)));
        if (result.limited) {
          pages[n+1] = result.next;
          controls.push(btn('下一页', () => showPage(n+1)));
        }
        item.controls = controls;
        await renderFile(item, file.path + '.diff', result.patch || '文件内容相同。');
      }
      await showPage(0);
    } else if (file.size > 24*1024*1024 && /\.(?:jsonl?|csv|tsv|txt|log|md|markdown|rst|tex|py|rs|cpp|js|ts|ya?ml|toml|xml|html?|ipynb)$/i.test(file.path)) {
      await remoteText(item, scope, file, refresh);
    } else {
      const bytes = await publishedBytes(scope, file, item.current);
      if (item.current()) await renderFile(item, file.path, bytes);
    }
    return item.current();
  } catch (error) {
    if (!item.current()) return false;
    if (error.message.includes('文件列表已过期')) {
      removeTab(item);
      throw error;
    }
    item.body.replaceChildren(node('p', error.message || '预览失败。', 'error'),
      btn('重试', () => { removeTab(item); return previewOutput(scope, file, fresh, true, refresh); }));
    return false;
  }
}

// Explore owns its own reader lifetime, independent of the retained Sync pane.
function mountInlinePreview(target, version, path, text, locator) {
  const workspace = state,
    tools = barOf(),
    body = node('div', null, 'preview-body');
  const current = () => state === workspace && body.parentNode === target;
  const item: RenderTarget = { tools, body, current, locator };
  target.replaceChildren(tools, body);
  async function read() {
    let bytes;
    if (text !== undefined) bytes = text;
    else if (version) {
      item.nativeScope = {id:workspace.id, version:String(version), path};
      const data = await views.explore.readDoc(version, path);
      if (!current()) return;
      bytes = from64(data);
    } else {
      const rel = path.replace(/^outputs\//, ''),
        experiment = rel.split('/')[0];
      const scope = { id: workspace.id, experiment };
      const packet = await call('published_files', scope);
      if (!current()) return;
      const file = packet.files.find((f) => f.path === rel);
      if (!file) throw Error('未找到此成果。');
      item.nativeScope = { ...scope, listing: packet.listing, path: rel };
      bytes = await publishedBytes(item.nativeScope, file, current);
    }
    if (current()) await renderFile(item, path, bytes);
  }
  function load() {
    body.replaceChildren(node('div', null, 'reader-spin'));
    read().catch((e) => {
      if (!current()) return;
      body.replaceChildren(node('p', e.message || '预览失败。', 'error'), btn('重试', load));
    });
  }
  load();
  return () => {
    target.replaceChildren();
    item.dispose?.();
  };
}
async function renderDraft(target, path, text) {
  const body = node('div', null, 'preview-body');
  const head = barOf(fileIcon(path), node('strong', views.explore.docTitles[path] || path, 'reader-name'));
  target.replaceChildren(head, body);
  await renderFile({ body, current: () => body.parentNode === target }, path, text);
}
// Share the experiment disclosure with the chat list. Only index the open experiment.
async function syncView(reuse = false, deliberate = false) {
  if (!state.sync.supported) return add(node('p', '同步功能需要 macOS、Windows 或 Linux。'));
  const current = state,
    old = state.filterVersion || 0,
    pane = content;
  const labels = new WeakMap<object, { name: string; search: string; category: string; rank: number }>();
  let exp = (old ? state.historySelections?.[old] : state.experiment) || '';
  const tab = current.syncTab;
  const restore = tab && tab.old === old && tab.exp === exp;
  if (tab && tab.old !== old) closePreview();
  workspaceBody.classList.add('syncing');
  readerDock.hidden = divider.hidden = !reading;
  let kind = restore ? tab.kind : '',
    changedOnly = !!restore && tab.changedOnly,
    query = restore ? tab.query : '';
  let data,
    request = 0,
    refreshed = 0;
  let manual = false;
  const key = (name) => JSON.stringify(['Sync', old, name, manual]);
  const branches = new Map(),
    folders = (state.openFolders ??= new Set());
  const view = node('div', null, 'reader'),
    tree = node('div', null, 'sync-tree');
  const count = node('small'),
    controls = node('div', null, 'sync-controls');
  const pillGroup = node('div', null, 'km-sync-pills');
  pillGroup.setAttribute('role', 'group');
  pillGroup.setAttribute('aria-label', '产物类型筛选');
  const pillButtons = new Map();
  for (const [val, label] of [
    ['', '全部'],
    ['fig', '图'],
    ['tab', '表'],
    ['doc', '文档'],
  ]) {
    const b = node('button', label, 'km-sync-pill');
    b.type = 'button';
    b.setAttribute('aria-pressed', String(kind === val));
    b.onclick = () => {
      kind = val;
      for (const [k, btnEl] of pillButtons) btnEl.setAttribute('aria-pressed', String(k === kind));
      browse();
    };
    pillButtons.set(val, b);
    pillGroup.append(b);
  }
  const setPillsDisabled = (off) => {
    for (const b of pillButtons.values()) b.disabled = off;
  };
  const mirrorNotice = '从远端单向同步，跳过 raw。远端删除或改名后，原同步副本移入废纸篓或回收站。本地同名文件可能被替换，其他自建文件保留。';
  const actions = barOf(),
    reload = toolButton('刷新列表', 'sync', () => guard(() => load(false)));
  const auto = toolButton('', 'play', () =>
    guard(async () => {
      if (
        !(await ask(
          auto.title + '？',
          data.enabled ? '保留已下载的文件。' : mirrorNotice,
        ))
      )
        return;
      await call(data.enabled ? 'disable_sync' : 'enable_sync');
      await load(false);
    }),
  );
  const pull = toolButton('同步当前实验成果', 'download', () =>
    guard(async () => {
      if (
        !(await ask(
          '同步「' + exp + '」的全部可读成果？',
          mirrorNotice,
        ))
      )
        return;
      await call('sync_outputs', { experiment: exp });
      await load(false);
    }),
  );
  const diff = toolButton('仅看变更', 'filter', () => {
    changedOnly = !changedOnly;
    browse();
  });
  const reveal = toolButton(fileLabel(), state.sync.windows ? 'folder' : 'finder', () =>
    guard(() => call('open_folder', { experiment: exp })),
  );
  const find = input('搜索文件名或实验代号');
  find.type = 'search';
  const narrow = matchMedia('(max-width:440px)');
  let searchFrame = 0;
  find.oninput = () => {
    query = find.value;
    cancelAnimationFrame(searchFrame);
    searchFrame = requestAnimationFrame(() => {
      if (active()) draw();
    });
  };
  const resume = toolButton('返回已打开的预览', 'newTab', () => activate(reading));
  resume.classList.add('reader-resume');
  controls.append(pillGroup, resume, reload);
  if (!old) controls.append(auto);
  async function editPolicy() {
    const settings = await call('published_policy',{id:current.id});
    if (!active() || settings.id !== current.id) return;
    const dialog = node('dialog', null, 'chat-dialog line-dialog');
    dialog.setAttribute('aria-label','成果共享设置');
    const form = node('form'), extra = input('附加扩展名',settings.policy.extensions.join(', '));
    const paths = node('textarea');
    paths.setAttribute('aria-label','仅手动查看的文件');
    paths.rows = 6;
    paths.placeholder = (exp || 'demo') + '/raw/sample.csv';
    paths.value = settings.policy.manual.join('\n');
    const cancel=node('button','取消'), save=node('button','核对修改','accent');
    cancel.type='button';
    cancel.onclick=()=>dialog.close();
    save.value='ok';
    form.method='dialog';
    form.append(node('h3','成果共享设置'),
      node('p','工作区内所有获授权设备都能读取这些文件。已同步的副本不会随设置删除。'),
      node('label','附加扩展名（逗号分隔，参与自动同步）'),extra,
      node('label','仅手动查看的文件（每行一个，从实验名开始）'),paths,
      node('small','可指定隐藏文件、备份或 raw 内的文件。请确认其中没有个人资料或密钥。'),
      row(cancel,save));
    dialog.append(form);
    document.querySelector('main').append(dialog);
    dialog.showModal();
    await new Promise<void>(ok=>dialog.onclose=()=>ok());
    dialog.remove();
    if (dialog.returnValue !== 'ok' || !active()) return;
    const extensions=[...new Set(extra.value.toLowerCase().split(/[\s,，]+/).map(s=>s.replace(/^\./,'')).filter(Boolean))];
    const manualPaths=[...new Set(paths.value.split(/\r?\n/).map(p=>p.trim()).filter(Boolean))];
    if (extensions.some(s=>!/^[a-z0-9]+$/.test(s))) throw Error('扩展名只能包含英文和数字。');
    if (manualPaths.some(p=>!p.includes('/') || p.split('/').some(n=>!n || n==='.' || n==='..')))
      throw Error('请输入工作区 outputs 下的完整相对路径。');
    const detail = '自动同步扩展名 ' + (extensions.join('、') || '无') + '\n仅手动查看 ' + (manualPaths.join('、') || '无');
    if (!await ask('向整个工作区应用这些设置？',detail) || !active()) return;
    await call('published_policy',{id:current.id,revision:settings.revision,extensions,manual:manualPaths});
    manual=manualPaths.length>0;
    current.pages?.clear();
    await load(false);
    info('设置已保存。服务正在更新文件列表。');
  }
  const rangeMenu = moreButton('成果范围',entry=>{
    if (!data) return;
    entry(manual ? '隐藏临时文件和例外文件' : '显示临时文件和已授权的例外文件','preview',async()=>{
      manual=!manual;
      changedOnly=false;
      await load(false);
    });
    if (old) return;
    if (exp && writable()) entry('按路径管理关键证据','attach',editEvidence);
    if (data.canPublish && !state.shared) entry('配置格式和手动例外','pencil',editPolicy);
    const selected: string[] = data.automatic || [];
    const schedule = async (names: string[]) => {
      const detail = names.length ? '仅同步 ' + names.join('、') : '同步所有未排除的实验，包括之后新建的实验。';
      if (!(await ask('启用自动同步？',detail + mirrorNotice)) || !active()) return;
      await call('enable_sync', {experiments:names});
      current.pages?.clear();
      await load(false);
    };
    if (exp && !data.excluded?.includes(exp)) {
      entry('仅自动同步「' + exp + '」', 'play', () => schedule([exp]));
      if (selected.length && !selected.includes(exp))
        entry('将此实验加入自动同步', 'play', () => schedule([...selected,exp]));
      if (selected.length > 1 && selected.includes(exp))
        entry('将此实验移出自动同步', 'pause', () => schedule(selected.filter(n => n !== exp)));
    }
    entry('自动同步整个工作区', 'sync', () => schedule([]));
  });
  rangeMenu.className='tool-icon';
  controls.append(rangeMenu);
  actions.append(find,count);
  if (!old) actions.append(diff, reveal, pull);
  setPillsDisabled(true);
  auto.disabled = true;
  view.append(controls, tree);
  add(view);
  if (!old && state.id && !state.history) {
    views.explore
      .lineCall('state')
      .then((h) => {
        if (state === current) {
          state.history = h;
          if (exp && data && !locked) draw();
        }
      })
      .catch(() => {});
  }
  const active = () => state === current && view.isConnected && (state.filterVersion || 0) === old;
  const pathOf = (f) => f.path.split('/').slice(1);
  const inventory = (name) => ({
    id: current.id,
    ...(name ? { experiment: name } : {}),
    includeManual: manual,
    ...(old ? { version: String(old) } : {}),
  });
  function selectName(name) {
    if (old) {
      state.historySelections ??= {};
      state.historySelections[old] = name;
    } else selectExperiment(name);
    exp = name;
    query = '';
    changedOnly = false;
    request++;
  }
  function toggleBranch(name) {
    if (locked) return;
    const next = exp === name ? '' : name;
    if (exp && branches.has(exp)) foldExperiment(branches.get(exp).toggle, false);
    selectName(next);
    deliberate = !!next;
    info('');
    setPillsDisabled(true);
    if (!next) {
      if (!data) load(true).catch((e) => info(e.message, true));
      return;
    }
    const branch = branches.get(name);
    // Keep the previous fold at its natural height during collapse.
    if (actions.isConnected && actions.parentNode !== branch.detail) {
      actions.replaceWith(node('div', null, 'reader-bar sync-placeholder'));
    }
    actions.remove();
    branch.detail.querySelector('.sync-placeholder')?.remove();
    branch.rows.replaceChildren(node('div', null, 'reader-spin'));
    foldExperiment(branch.toggle, true);
    load(true).catch((e) => info(e.message, true));
  }
  // Sync manages whole experiment trees. File previews never receive a delete action.
  const writable = () => active() && !old && !state.shared && canEditExperiment();
  function manage(name, relative = '') {
    const full = relative ? name + '/' + relative : name;
    const label = relative ? '子实验' : '实验';
    return moreButton('管理' + label + ' ' + full, (entry) => {
      entry('永久删除' + label, 'trash', async () => {
        if (!writable()) return;
        const action = relative ? 'delete_stage' : 'delete';
        const scope = { id: current.id, experiment: name, action, ...(relative ? { target: relative } : {}) };
        const { ticket, paths } = await call('experiment_prepare', scope);
        if (!writable()) return;
        if (!paths?.length) throw Error('未能核对目录范围，请刷新后重试。');
        if (!(await lifecyclePrompt(action, full, paths)) || !writable()) return;
        const result = await call('experiment_confirm', { ...scope, ticket, confirm: full });
        if (result.action !== action || result.experiment !== name || (result.target || '') !== relative)
          throw Error('请刷新并检查删除结果。');
        current.pages?.clear();
        checks.delete(current);
        if (!active()) return;
        if (!relative && exp === name) selectName('');
        for (const id of folders) {
          const [, key] = JSON.parse(id);
          if (relative ? key === full : key.startsWith(name + '/')) folders.delete(id);
        }
        if (result.excluded) current.sync.excluded = result.excluded;
        info(
          result.localWarning ||
            label +
              '已永久删除。' +
              (result.trashed ? (state.sync.windows ? '本地副本已移至回收站。' : '本地副本已移至废纸篓。') : ''),
          !!result.localWarning,
        );
        void globalThis.__kuromimiRefreshWorkbench?.();
        await participation.refresh();
        if (active()) await load(false);
      });
    });
  }
  let displayedVersionCount;
  function outline(experiments, head) {
    const names = ordered([...experiments].sort(experimentFolders.compare), 'experiment', (n) => n);
    if (head !== displayedVersionCount) {
      displayedVersionCount = head;
      controls.querySelector('[aria-label="主线范围"]')?.remove();
      if (head > 1) {
        const versions = Object.fromEntries(
          Array.from({ length: head }, (_, i) => [
            'v' + (head - i),
            '主线 ' + (head - i) + (i ? ' · 只读' : ' · 当前'),
          ]),
        );
        controls.prepend(
          select(
            versions,
            'v' + (old || head),
            (value) => {
              const n = Number(value.slice(1));
              state.filterVersion = n === head ? 0 : n;
              return show('Sync', true);
            },
            '主线范围',
          ),
        );
      }
    }
    if (!tree.childNodes.length || JSON.stringify([...branches.keys()]) !== JSON.stringify(names)) {
      if (branches.size === names.length && names.every((n) => branches.has(n))) {
        for (const n of names) {
          const branch = branches.get(n);
          branches.delete(n);
          branches.set(n, branch);
          tree.append(branch.line, branch.fold);
        }
        return;
      }
      branches.clear();
      tree.replaceChildren();
      for (const name of names) {
        const branch = experimentDisclosure(name, exp === name, '同步成果');
        branch.toggle.append(experimentFolders.label(name));
        if (writable()) branch.line.append(manage(name));
        const rows = node('div', null, 'browser-rows');
        branch.detail.className = 'sync-detail';
        branch.detail.append(rows);
        branch.toggle.onclick = () => toggleBranch(name);
        tree.append(branch.line, branch.fold);
        branches.set(name, { ...branch, rows });
      }
      if (!names.length) tree.append(node('p', '暂无实验。'));
    }
  }
  function setup(packet) {
    if (!old) state.experiments = packet.experiments;
    if (exp && !packet.experiments.includes(exp)) selectName('');
    outline(packet.experiments, packet.versionCount);
    data = packet;
    state.sync = packet;
    setPillsDisabled(!exp);
    auto.disabled = false;
    auto.title = packet.enabled ? '暂停自动同步' : '启用整个工作区的自动同步';
    if (packet.enabled && packet.automatic?.length) auto.title += ' · ' + packet.automatic.join('、');
    auto.setAttribute('aria-label', auto.title);
    auto.setAttribute('aria-pressed', String(packet.enabled));
    auto.replaceChildren(icon(packet.enabled ? 'pause' : 'play'));
    mimi.observe(packet.enabled);
    browse();
    if (restore && tab.scroll) {
      pane.scrollTop = tab.scroll;
      tab.scroll = 0;
    }
    if (deliberate && exp) {
      deliberate = false;
      void participation.visit('e:' + exp);
    }
  }
  async function load(cache, background = false) {
    const name = exp,
      seq = ++request;
    const fresh = () => active() && seq === request && name === exp;
    const entry = cache && state.pages?.get(key(name));
    const cached = entry && Date.now() - entry.time < 30000;
    if (cached) {
      setup(entry.data);
      if (Date.now() - entry.time < 1200 || !fresh()) return;
    }
    try {
      const packet = await call('published_files', inventory(name));
      if (!fresh()) return;
      if (packet.id !== current.id) throw Error('工作区已变更，请重新打开。');
      rememberPage(key(name), packet);
      refreshed = Date.now();
      if (background && (locked || owner || switcher.open)) return;
      if (
        (background || cached) &&
        data &&
        JSON.stringify({ ...data, listing: null }) === JSON.stringify({ ...packet, listing: null })
      ) {
        data.listing = packet.listing;
        return;
      }
      setup(packet);
    } catch (e) {
      if (!fresh()) return;
      if (!cached && !background && !branches.size) tree.replaceChildren(node('p', '无法读取，点击刷新重试。'));
      if (!cached && !background && !branches.get(name)?.detail.contains(actions)) {
        const rows = branches.get(name)?.rows;
        if (rows) rows.replaceChildren(node('p', '无法读取，点击刷新重试。'));
      }
      throw e;
    }
  }
  function onReturn() {
    if (
      !active() ||
      pane.hidden ||
      locked ||
      owner ||
      switcher.open ||
      document.hidden ||
      !data?.enabled ||
      Date.now() - refreshed < 1500 ||
      view.contains(document.activeElement)
    )
      return;
    refreshed = Date.now();
    load(false, true).catch(() => {
      if (active()) info('无法刷新同步状态，请稍后重试。', true);
    });
  }
  window.addEventListener('focus', onReturn);
  document.addEventListener('visibilitychange', onReturn);
  rememberReader = () => {
    current.syncTab = { old, exp, kind, changedOnly, query, scroll: pane.scrollTop };
  };
  closeReader = () => {
    rememberReader = () => {};
    cancelAnimationFrame(searchFrame);
    request++;
    window.removeEventListener('focus', onReturn);
    document.removeEventListener('visibilitychange', onReturn);
    closeReader = () => {};
  };
  // Scope the lookup to one panel. A new inventory supplies new file objects.

  function metadata(file) {
    let entry = labels.get(file);
    if (!entry) {
      const category = fileCategory(file.path);
      entry = {
        name: file.path.slice(file.path.lastIndexOf('/') + 1),
        search: file.path.toLocaleLowerCase(),
        category,
        rank: ['fig', 'tab', 'doc'].indexOf(category),
      };
      labels.set(file, entry);
    }
    return entry;
  }
  function boundEvidenceSet(name) {
    return new Set(state.history?.leaves?.[name]?.evidence || []);
  }
  async function editEvidence() {
    const name = exp;
    if (!current.history) current.history = await views.explore.lineCall('state');
    if (!writable() || exp !== name) return;
    const previous = current.history.leaves?.[name]?.evidence || [];
    const dialog = node('dialog', null, 'chat-dialog line-dialog');
    dialog.setAttribute('aria-label','管理关键证据');
    const form = node('form'), paths = node('textarea');
    paths.setAttribute('aria-label','关键证据路径');
    paths.rows = 7;
    paths.placeholder = 'outputs/' + name + '/report/summary.md';
    paths.value = previous.join('\n');
    const cancel = node('button','取消'), save = node('button','保存','accent');
    cancel.type = 'button';
    cancel.onclick = () => dialog.close();
    form.method = 'dialog';
    save.value = 'ok';
    form.append(node('h3',name + ' · 关键证据'), node('p','每行一条 outputs/ 开头的路径。可以引用本版已加入上下文的其他实验。移除路径只解除绑定。'),
      paths, row(cancel,save));
    dialog.append(form);
    document.querySelector('main').append(dialog);
    dialog.showModal();
    await new Promise<void>(ok => dialog.onclose = () => ok());
    dialog.remove();
    if (dialog.returnValue !== 'ok' || !writable() || exp !== name) return;
    const next = [...new Set(paths.value.split(/\r?\n/).map(p=>p.trim()).filter(Boolean))];
    if (JSON.stringify(previous) === JSON.stringify(next)) return;
    const raw = next.filter(p => !previous.includes(p) && p.split('/').slice(2,-1).some(part=>part.toLowerCase()==='raw'));
    if (raw.length && !await ask('授权建立原始数据索引？',raw.join('\n'))) return;
    await saveEvidence(name, next, raw.length > 0);
  }
  async function toggleEvidence(name, filePath) {
    const evPath = 'outputs/' + filePath;
    if (!current.history) current.history = await views.explore.lineCall('state');
    const prev = current.history.leaves?.[name]?.evidence || [];
    const exists = prev.includes(evPath);
    const next = exists ? prev.filter((x) => x !== evPath) : [...prev, evPath];
    await saveEvidence(name, next, false);
  }
  async function saveEvidence(name, evidence, rawIndex) {
    if (!writable() || exp !== name) return;
    const res = await call('explore_leaf_save', { id: current.id, experiment: name, evidence,
      ...(rawIndex ? {rawIndex:true} : {}) });
    if (state !== current) return;
    if (current.onEvidenceSaved) {
      current.onEvidenceSaved(name, res.revision, res.leaf);
    } else {
      current.history = {
        ...current.history,
        revision: res.revision,
        leaves: { ...current.history.leaves, [name]: res.leaf },
      };
    }
    draw();
    info('已更新「' + name + '」的关键证据，共 ' + evidence.length + ' 项。');
  }
  function browse() {
    const branch = branches.get(exp);
    if (!branch) return;
    const loading = branch.rows.firstElementChild?.classList.contains('reader-spin');
    const start = loading && branch.detail.offsetHeight;
    pull.disabled = diff.disabled = !data.files.some((f) => f.pending);
    if (diff.disabled) changedOnly = false;
    diff.setAttribute('aria-pressed', String(changedOnly));
    find.value = query;
    if (actions.parentNode !== branch.detail) branch.detail.prepend(actions);
    draw();
    // Smooth the second resize when the SSH response arrives after the fold opens.
    if (
      start &&
      !branch.fold.getAnimations().length &&
      matchMedia('(prefers-reduced-motion:no-preference)').matches
    ) {
      branch.detail.animate([{ height: start + 'px' }, { height: branch.detail.offsetHeight + 'px' }], {
        duration: 155,
        easing: 'cubic-bezier(.2,0,0,1)',
      });
    }
  }
  tree.addEventListener('folder-index', () => {
    if (active() && data && !locked) {
      outline(data.experiments, data.versionCount);
      draw();
    }
  });
  function draw() {
    const branch = branches.get(exp);
    if (!branch || !branch.detail.contains(actions)) return;
    const keyword = query.trim().toLocaleLowerCase();
    const index = experimentFolders;
    const units = index.keys(exp);
    const groups = new Map(units.map((k) => [k, []]));
    groups.set(exp, []);
    const filtering = Boolean(keyword || kind || changedOnly);
    const evSet = boundEvidenceSet(exp);
    let total = 0,
      pending = 0;
    for (const file of data.files) {
      if (!file.path.startsWith(exp + '/')) continue;
      const label = metadata(file);
      if (kind && label.category !== kind) continue;
      const key = index.owner(file.path);
      if (changedOnly && !file.pending) continue;
      if (keyword && !label.search.includes(keyword) && !index.matchCode(key, keyword)) continue;
      groups.get(key).push(file);
      total++;
      if (file.pending) pending++;
    }
    count.textContent = total + ' 个文件' + (old ? ' · 只读' : pending ? ' · ' + pending + ' 待同步' : '');
    count.title = count.textContent;
    if (narrow.matches) {
      find.placeholder = '搜索文件或代号';
      count.textContent = old
        ? total + ' · 只读'
        : pending
          ? pending + '/' + total + ' 待同步'
          : total + ' 个文件';
    }
    function render(parent, files) {
      const rows = files.map((file) => ({ file, ...metadata(file) }));
      const used = new Set(),
        duplicates = new Set();
      for (const { name } of rows) {
        if (used.has(name)) duplicates.add(name);
        used.add(name);
      }
      rows.sort((a, b) => a.rank - b.rank || index.natural(a.name, b.name));
      for (const { name, file } of rows) {
        const label = duplicates.has(name) ? pathOf(file).join('/') : name;
        const b = node('button', null, 'browser-item');
        b.title = file.path + (file.manual ? ' · 仅供手动预览' : '');
        if (reading?.path === file.path) b.setAttribute('aria-current', 'true');
        b.append(fileIcon(file.path), node('span', label));
        if (file.pending && !old) {
          const dot = node('i', null, 'change-dot');
          dot.title = file.local ? '有更新' : '待下载';
          b.append(dot);
        }
        b.append(node('small', size(file.size)));
        const previewFile = (diff = false, inline = false) => read(file, diff, inline);
        b.onclick = event => previewFile(false, event.altKey).catch((e) => info(e.message, true));
        const extras = [];
        if (writable() && !file.manual) {
          const bound = evSet.has('outputs/' + file.path);
          const evBtn = node('button', null, 'km-pin-evidence' + (bound ? ' is-bound' : ''));
          evBtn.append(icon('attach'));
          evBtn.type = 'button';
          evBtn.title = bound ? '已作为关键证据 · 点击解绑' : '绑定为顶层实验关键证据';
          evBtn.setAttribute('aria-label', evBtn.title);
          evBtn.setAttribute('aria-pressed', String(bound));
          evBtn.onclick = () => guard(() => toggleEvidence(exp, file.path));
          extras.push(evBtn);
        }
        {
          const menu = moreButton('文件操作 ' + label, (entry) => {
            entry('在面板中预览', 'preview', () => previewFile(false, true));
            if (old || file.manual || !file.local) entry('导出独立副本', 'download', async () => {
              const scope = {id: current.id, experiment: exp, listing: data.listing, path: file.path};
              const fresh = () => active() && exp === scope.experiment;
              const bytes = await publishedBytes(scope,file,fresh);
              if (!fresh() || !bytes) return;
              const link = node('a');
              link.download = file.path.split('/').pop();
              link.href = URL.createObjectURL(new Blob([bytes],{type:'application/octet-stream'}));
              link.click();
              setTimeout(() => URL.revokeObjectURL(link.href),60000);
            });
            if (file.diff) entry('查看修改', 'diff', () => previewFile(true));
            if (file.local)
              entry(fileLabel(), data.windows ? 'folder' : 'finder', () =>
                call('open_folder', { experiment: exp }),
              );
          });
          extras.push(menu);
        }
        if (extras.length) {
          const item = row(b, ...extras);
          item.className = 'line native-row';
          parent.append(item);
        } else parent.append(b);
      }
    }
    const fragment = document.createDocumentFragment();
    for (const key of units) {
      const items = groups.get(key),
        rel = key.slice(exp.length + 1);
      if (
        !items.length &&
        (kind ||
          changedOnly ||
          (keyword && !key.toLocaleLowerCase().includes(keyword) && !index.matchCode(key, keyword)))
      )
        continue;
      const b = node(items.length ? 'button' : 'div', null, 'browser-item sync-folder');
      b.title = items.length ? rel + ' · ' + items.length + ' 个文件' : '无可同步成果';
      if (items.length) b.append(icon('down'));
      b.append(icon('folder'), node('span', rel), index.label(key));
      if (writable()) {
        const line = row(b, manage(exp, rel));
        line.className = 'line native-row';
        fragment.append(line);
      } else fragment.append(b);
      if (!items.length) continue;
      const inner = node('div', null, 'sync-children'),
        id = JSON.stringify([old, key]);
      const fold = disclosureFold(b, inner, filtering || folders.has(id));
      if (!fold.inert) render(inner, items);
      b.onclick = () => {
        const on = fold.inert;
        if (on && !inner.childNodes.length) render(inner, items);
        if (!filtering) {
          if (on) folders.add(id);
          else folders.delete(id);
        }
        foldExperiment(b, on);
      };
      fragment.append(fold);
    }
    render(fragment, groups.get(exp));
    if (!fragment.childNodes.length)
      fragment.append(
        node('p', keyword ? '没有匹配的文件。' : changedOnly ? '没有待同步的变更。' : '暂无可读文件。'),
      );
    branch.rows.replaceChildren(fragment);
  }
  async function read(file, showDiff = false, inline = false) {
    info('');
    const scope = { id: state.id, experiment: exp, listing: data.listing, path: file.path,
      ...(showDiff ? { action: 'diff' } : {}) };
    const fresh = () => active() && exp === scope.experiment;
    const refresh = async () => {
      const packet = await call('published_files', inventory(scope.experiment));
      if (!fresh() || packet.id !== scope.id || !packet.files.some((f) =>
        f.path === file.path && f.size === file.size && f.mtime === file.mtime))
        throw Error('文件或工作区已变化，请重新选择。');
      scope.listing = data.listing = packet.listing;
    };
    try {
      try {
        if (!(await previewOutput(scope, file, fresh, inline, refresh))) return;
      } catch (error) {
        if (!fresh() || !error.message.includes('文件列表已过期')) throw error;
        await refresh();
        if (!(await previewOutput(scope, file, fresh, inline, refresh))) return;
      }
      if (!fresh()) return;
      void participation.visit('e:' + scope.experiment);
    } catch (error) {
      if (fresh()) throw error;
    }
  }
  const editions = state.history?.versions || state.versions;
  const edition = editions?.[old - 1];
  const known = old ? edition?.experiments?.filter((n) => !edition.archived?.includes(n)) : state.experiments;
  if (known?.length) {
    outline(known, editions?.length);
    branches.get(exp)?.rows.append(node('div', null, 'reader-spin'));
    load(reuse).catch((e) => {
      if (active()) info(e.message, true);
    });
  } else await load(reuse);
}

// One server-assigned code per physical experiment path, shared across views.
const experimentFolders = (() => {
  let index = {},
    published = {};
  function paint(el) {
    const key = el.dataset.expPath,
      meta = index[key];
    const ts = meta?.created || published[el.dataset.outputPath];
    const bytes = el.dataset.bytes === undefined ? meta?.size : Number(el.dataset.bytes);
    el.hidden = !meta && !ts && bytes === undefined;
    el.replaceChildren();
    if (el.hidden) return;
    if (meta?.code) el.append(node('span', meta.code, 'exp-code'));
    const date = ts > 0 ? new Date(ts) : null;
    const pad = (n) => String(n).padStart(2, '0');
    const day = date ? [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join('-') : '';
    const clock = date ? pad(date.getHours()) + ':' + pad(date.getMinutes()) : '';
    const time = node('time');
    if (date) {
      time.append(node('span', day.slice(0, 5), 'year'), day.slice(5) + ' ' + clock);
      time.dateTime = date.toISOString();
    } else time.textContent = '—';
    time.title = date ? '创建时间 · ' + date.toLocaleString() : '文件系统未提供创建时间';
    el.append(time);
    if (bytes !== undefined) {
      const total = node('span', size(bytes), 'exp-size');
      total.title = el.dataset.outputPath ? '此目录的可同步文件大小' : '可同步成果大小，不含 raw 和代码';
      el.append(total);
    }
    el.title = [key, meta?.code, time.title].filter(Boolean).join(' · ');
  }
  function label(key, output?, bytes?) {
    const el = node('span', null, 'folder-meta');
    el.dataset.expPath = key;
    if (output) el.dataset.outputPath = output;
    if (bytes !== undefined) el.dataset.bytes = bytes;
    paint(el);
    return el;
  }
  function update(next) {
    const updated = next?.folders || {},
      dirs = next?.publishedDirs || {};
    if (JSON.stringify(updated) === JSON.stringify(index) && JSON.stringify(dirs) === JSON.stringify(published))
      return;
    index = updated;
    published = dirs;
    document.querySelectorAll('.sync-tree .folder-meta').forEach(paint);
    document.querySelector('.sync-tree')?.dispatchEvent(new Event('folder-index'));
  }
  const natural = new Intl.Collator(undefined, { numeric: true }).compare;
  function compare(a, b) {
    const x = index[a]?.code,
      y = index[b]?.code;
    return x && y ? natural(x, y) : x ? -1 : y ? 1 : natural(a, b);
  }
  function unit(key) {
    const parts = key.split('/');
    return (
      parts.length === 2 &&
      !['fig', 'tab', 'report', 'raw'].includes(parts[1].toLowerCase()) &&
      /^exp-[1-9]\d*-[1-9]\d*$/.test(index[key]?.code || '')
    );
  }
  function keys(exp) {
    return Object.keys(index)
      .filter((k) => k.startsWith(exp + '/') && unit(k))
      .sort(compare);
  }
  function owner(path) {
    const [exp, ...dirs] = path.split('/');
    dirs.pop();
    if (['fig', 'tab', 'report'].includes(dirs[0])) dirs.shift();
    const key = exp + '/' + dirs[0];
    return dirs.length && unit(key) ? key : exp;
  }
  function matches(path, keyword) {
    return matchCode(owner(path), keyword);
  }
  function matchCode(key, keyword) {
    const code = index[key]?.code;
    return code && (code === keyword || code.startsWith(keyword + '-'));
  }
  return { label, keys, update, matches, matchCode, owner, compare, natural };
})();

export {
  experimentFolders,
  mountInlinePreview,
  renderDraft,
  closeReader,
  barOf,
  fileIcon,
  toolButton,
  size,
  closePreview,
  workspaceBody,
  openPreview,
  extOf,
  setReaderWidth,
  rememberReader,
  divider,
  syncView,
};
