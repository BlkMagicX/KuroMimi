import {
  views,
  openHostFile,
  agy,
  icon,
  node,
  state,
  content,
  previewAssets,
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
const extOf = (path) => path.split('.').pop().toLowerCase();
const imageTypes = { png: 'png', jpg: 'jpeg', jpeg: 'jpeg', webp: 'webp', svg: 'svg+xml' };
function fileCategory(path) {
  const ext = extOf(path);
  const segs = path.split('/');
  if (
    Object.hasOwn(imageTypes, ext) ||
    ['eps', 'tif', 'tiff'].includes(ext) ||
    (ext === 'pdf' && segs.slice(1, -1).includes('fig'))
  )
    return 'fig';
  if (['csv', 'tsv'].includes(ext) || (['json', 'jsonl'].includes(ext) && segs[1] === 'tab')) return 'tab';
  return 'doc';
}
// Shared file glyphs for the Sync list and its reader.
function fileIcon(path) {
  const ext = extOf(path);
  const type =
    ext === 'pdf'
      ? 'pdf'
      : Object.hasOwn(imageTypes, ext) || ['eps', 'tif', 'tiff'].includes(ext)
        ? 'photo'
        : ['csv', 'tsv', 'xls', 'xlsx'].includes(ext)
          ? 'spreadsheet'
          : ['json', 'jsonl', 'ipynb', 'htm', 'html', 'py', 'js', 'yaml', 'yml'].includes(ext)
            ? 'code'
            : ['md', 'markdown', 'txt', 'docx', 'tex', 'rst'].includes(ext)
              ? 'document'
              : 'file';
  const svg = icon(type);
  svg.dataset.fileIcon = type;
  return svg;
}
function toolButton(label, key, run) {
  const b = node('button', null, 'tool-icon');
  b.append(icon(key));
  b.title = label;
  b.setAttribute('aria-label', label);
  b.onclick = run;
  return b;
}
function barOf(...items) {
  const bar = node('div', null, 'reader-bar');
  bar.append(...items);
  return bar;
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
interface Preview {
  workspace?: object;
  args: Record<string, any>;
  path?: string;
  current: () => boolean;
  head?: HTMLElement;
  tools?: HTMLElement;
  body?: HTMLElement;
  dispose?: () => void;
}
let reading: Preview = null;
function closePreview() {
  reading?.dispose?.();
  reading = null;
  workspaceBody.querySelector('.sync-tree [aria-current="true"]')?.removeAttribute('aria-current');
  readerDock.replaceChildren();
  readerDock.hidden = divider.hidden = true;
  workspaceBody.classList.remove('reading');
}
function openPreview(title, args) {
  const expanded = workspaceBody.classList.contains('reading');
  closePreview();
  const path = args.version ? args.path.replace(/^outputs\//, '') : args.path;
  const item: Preview = (reading = { workspace: state, args, path, current: () => reading === item });
  content
    .querySelector('.sync-tree .browser-item[title="' + CSS.escape(path) + '"]')
    ?.setAttribute('aria-current', 'true');
  const label = node('strong', title, 'reader-name');
  label.title = args.path;
  const head = (item.head = barOf(fileIcon(args.path), label));
  item.tools = barOf();
  item.body = node('div', null, 'preview-body');
  const expand = toolButton('展开预览', 'expand', () => sizeReader(!workspaceBody.classList.contains('reading')));
  function sizeReader(full) {
    workspaceBody.classList.toggle('reading', full);
    expand.setAttribute('aria-pressed', String(full));
    expand.title = full ? '恢复分栏' : '展开预览';
    expand.setAttribute('aria-label', expand.title);
  }
  sizeReader(expanded);
  head.append(expand, toolButton('关闭预览', 'close', closePreview));
  readerDock.hidden = divider.hidden = false;
  readerDock.replaceChildren(head, item.tools, item.body);
  item.body.append(node('div', null, 'reader-spin'));
  return item;
}
async function renderPreview(item, bytes) {
  const { tools, body, current } = item,
    ext = extOf(item.args.path);
  const visual = ext === 'pdf' || Object.hasOwn(imageTypes, ext);
  const text = visual ? '' : new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  if (text.includes('\0')) throw Error('此文件暂不支持在线预览。');
  await previewAssets(ext, text);
  if (!current()) return;
  body.replaceChildren();
  if (visual) item.dispose = visualPreview(bytes, ext, body, tools);
  else if (ext === 'md') body.append(views.explore.plainPaper(text));
  else textPreview(text, ext, body, tools);
}
async function publishedBytes(scope, file, current) {
  let bytes,
    offset = 0;
  do {
    const part = await call('published_read', { ...scope, ...(offset ? { start: offset } : {}) });
    if (!current()) return;
    if (part.size !== file.size || part.size > 24 * 1024 * 1024) throw Error('文件已更新，请刷新。');
    bytes ??= new Uint8Array(part.size);
    const block = atob(part.data);
    if (!block.length && offset < part.size) throw Error('预览中断，请重试。');
    for (let i = 0; i < block.length; i++) bytes[offset++] = block.charCodeAt(i);
  } while (offset < file.size);
  return bytes;
}

// Keep the listing and edition from the user's click, including on fallback.
export async function previewOutput(scope, file, fresh) {
  if (!agy || AgyHost.nativeFiles) {
    const preview = await call('native_preview', scope);
    if (!fresh()) return false;
    if (await openHostFile(preview)) return true;
    if (!fresh()) return false;
  }
  const item = openPreview(file.path.split('/').pop(), scope);
  try {
    if (scope.action === 'diff') {
      const result = await call('review_diff', {path: file.path});
      if (item.current()) item.body.replaceChildren(node('pre', result.patch || '文件内容相同。', 'patch'));
    } else {
      const bytes = await publishedBytes(scope, file, item.current);
      if (item.current()) await renderPreview(item, bytes);
    }
    return item.current();
  } catch (error) {
    if (!item.current()) return false;
    closePreview();
    throw error;
  }
}

// Explore owns its own reader lifetime, independent of the retained Sync pane.
function mountInlinePreview(target, version, path, text) {
  const workspace = state,
    tools = barOf(),
    body = node('div', null, 'preview-body');
  const current = () => state === workspace && body.parentNode === target;
  const item: Preview = { args: { path }, tools, body, current };
  target.replaceChildren(tools, body);
  async function read() {
    let bytes;
    if (text !== undefined) bytes = new TextEncoder().encode(text);
    else if (version) {
      const data = await views.explore.readDoc(version, path);
      if (!current()) return;
      bytes = views.explore.from64(data);
    } else {
      const rel = path.replace(/^outputs\//, ''),
        experiment = rel.split('/')[0];
      const scope = { id: workspace.id, experiment };
      const packet = await call('published_files', scope);
      if (!current()) return;
      const file = packet.files.find((f) => f.path === rel);
      if (!file) throw Error('未找到此成果。');
      bytes = await publishedBytes({ ...scope, listing: packet.listing, path: rel }, file, current);
    }
    if (current()) await renderPreview(item, bytes);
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
function previewMarkdown(title, path, text) {
  const bytes = new TextEncoder().encode(text);
  const item = openPreview(title, { path });
  return renderPreview(item, bytes).catch((e) => {
    if (item.current()) item.body.replaceChildren(node('p', e.message, 'error'));
  });
}
async function renderDraft(target, path, text) {
  const body = node('div', null, 'preview-body');
  const head = barOf(fileIcon(path), node('strong', views.explore.docTitles[path] || path, 'reader-name'));
  target.replaceChildren(head, body);
  try {
    await previewAssets('md', text);
    body.append(views.explore.plainPaper(text));
  } catch {
    body.append(node('pre', text));
  }
}
// Share the experiment disclosure with the chat list. Only index the open experiment.
async function syncView(reuse = false, deliberate = false) {
  if (!state.sync.supported) return add(node('p', '同步功能需要 macOS 或 Windows。'));
  const current = state,
    old = state.filterVersion || 0,
    pane = content;
  const labels = new WeakMap<object, { name: string; search: string; category: string; rank: number }>();
  let exp = (old ? state.historySelections?.[old] : state.experiment) || '';
  const tab = current.syncTab;
  const restore = tab && tab.old === old && tab.exp === exp;
  if (!restore) closePreview();
  workspaceBody.classList.add('syncing');
  readerDock.hidden = divider.hidden = !reading;
  let kind = restore ? tab.kind : '',
    changedOnly = !!restore && tab.changedOnly,
    query = restore ? tab.query : '';
  let data,
    request = 0,
    refreshed = 0;
  const key = (name) => JSON.stringify(['Sync', old, name]);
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
  const actions = barOf(),
    reload = toolButton('刷新列表', 'sync', () => guard(() => load(false)));
  const auto = toolButton('', 'play', () =>
    guard(async () => {
      if (
        !(await ask(
          auto.title + '？',
          data.enabled ? '保留已下载的文件。' : '仅在成果变更时下载，可能覆盖本地同名文件。',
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
          '仅下载新增或变化的文件（自动跳过 raw），可能覆盖本地同名文件。',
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
  controls.append(pillGroup, reload);
  if (!old) controls.append(auto);
  actions.append(find, count);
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
    ...(old ? { version: String(old) } : {}),
  });
  function selectName(name) {
    if (old) {
      state.historySelections ??= {};
      state.historySelections[old] = name;
    } else selectExperiment(name);
    closePreview();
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
    setPillsDisabled(!exp || (!old && packet.excluded.includes(exp)));
    auto.disabled = false;
    auto.title = packet.enabled ? '暂停工作区自动同步' : '启用工作区自动同步';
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
  async function toggleEvidence(name, filePath) {
    const evPath = 'outputs/' + filePath;
    if (!state.history) state.history = await views.explore.lineCall('state');
    const prev = state.history?.leaves?.[name]?.evidence || [];
    const exists = prev.includes(evPath);
    if (!exists && prev.length >= 16) throw Error('单个实验最多绑定 16 项关键证据。');
    const next = exists ? prev.filter((x) => x !== evPath) : [...prev, evPath];
    const res = await call('explore_leaf_save', { id: state.id, experiment: name, evidence: next });
    if (state !== current) return;
    state.history = {
      ...state.history,
      revision: res.revision,
      leaves: { ...state.history.leaves, [name]: res.leaf },
    };
    void globalThis.__kuromimiRefreshWorkbench?.();
    draw();
    info((exists ? '已解绑关键证据：' : '已挂载关键证据 📎 ') + filePath.slice(name.length + 1));
  }
  function browse() {
    const branch = branches.get(exp);
    if (!branch) return;
    if (!old && data.excluded.includes(exp)) {
      actions.remove();
      branch.rows.replaceChildren(node('p', '此实验已移除本地副本。请在实验菜单中恢复同步。'));
      return;
    }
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
    if (!branch || !branch.detail.contains(actions) || (!old && data.excluded.includes(exp))) return;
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
        b.title = file.path;
        if (reading?.path === file.path) b.setAttribute('aria-current', 'true');
        b.append(fileIcon(file.path), node('span', label));
        if (file.pending && !old) {
          const dot = node('i', null, 'change-dot');
          dot.title = file.local ? '有更新' : '待下载';
          b.append(dot);
        }
        b.append(node('small', size(file.size)));
        const previewFile = (diff = false) => read(file, diff);
        b.onclick = () => previewFile().catch((e) => info(e.message, true));
        const extras = [];
        if (writable()) {
          const bound = evSet.has('outputs/' + file.path);
          const evBtn = node('button', '📎', 'km-pin-evidence' + (bound ? ' is-bound' : ''));
          evBtn.type = 'button';
          evBtn.title = bound ? '已作为关键证据 · 点击解绑' : '绑定为顶层实验关键证据 📎';
          evBtn.setAttribute('aria-label', evBtn.title);
          evBtn.setAttribute('aria-pressed', String(bound));
          evBtn.onclick = () => guard(() => toggleEvidence(exp, file.path));
          extras.push(evBtn);
        }
        if (file.local || file.diff) {
          const menu = moreButton('文件操作 ' + label, (entry) => {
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
  let opening = 0;
  async function read(file, showDiff = false) {
    info('');
    const ticket = ++opening;
    const scope = { id: state.id, experiment: exp, listing: data.listing, path: file.path,
      ...(showDiff ? { action: 'diff' } : {}) };
    const fresh = () => active() && view.closest('#content') && ticket === opening && exp === scope.experiment;
    closePreview();
    try {
      try {
        if (!(await previewOutput(scope, file, fresh))) return;
      } catch (error) {
        if (!fresh() || !error.message.includes('文件列表已过期')) throw error;
        const packet = await call('published_files', inventory(scope.experiment));
        if (!fresh()) return;
        if (packet.id !== scope.id || !packet.files.some((f) => f.path === file.path && f.size === file.size))
          throw error;
        scope.listing = data.listing = packet.listing;
        if (!(await previewOutput(scope, file, fresh))) return;
      }
      if (!fresh()) return;
      tree.querySelector('.browser-item[title="' + CSS.escape(file.path) + '"]')?.setAttribute('aria-current', 'true');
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

function visualPreview(bytes, ext, body, tools) {
  let scale = 1,
    page = 1,
    pdf,
    task,
    render,
    disposed = false,
    serial = 0,
    text = false,
    fileReader;
  const stage = node('div', null, 'preview-visual'),
    label = node('small'),
    zoom = node('button', '适宽');
  const step = (label, glyph, delta) =>
    toolButton(label, glyph, () => {
      scale = Math.min(5, Math.max(0.5, scale + delta));
      paint();
    });
  zoom.onclick = () => {
    scale = 1;
    paint();
  };
  const prev = toolButton('上一页', 'back', () => {
      page--;
      paint();
    }),
    next = toolButton('下一页', 'right', () => {
      page++;
      paint();
    });
  if (ext === 'pdf') {
    prev.disabled = next.disabled = true;
    tools.append(
      prev,
      label,
      next,
      toolButton('切换文字视图', 'file', () => {
        text = !text;
        paint();
      }),
    );
  }
  tools.append(step('缩小', 'minus', -0.25), zoom, step('放大', 'plus', 0.25));
  body.append(stage);
  const fail = (e) => {
    if (!disposed && e.name !== 'RenderingCancelledException')
      stage.replaceChildren(node('p', '无法预览此文件，请使用本地应用打开。', 'error'));
  };
  let image;
  async function paint() {
    if (disposed) return;
    zoom.textContent = scale === 1 ? '适宽' : Math.round(scale * 100) + '%';
    if (image) {
      image.style.width = scale * 100 + '%';
      return;
    }
    if (!pdf) return;
    const id = ++serial;
    render?.cancel();
    prev.disabled = page === 1;
    next.disabled = page >= pdf.numPages;
    label.textContent = page + ' / ' + pdf.numPages;
    try {
      const sheet = await pdf.getPage(page);
      if (disposed || id !== serial) return;
      if (text) {
        const layer = await sheet.getTextContent();
        if (!disposed && id === serial)
          stage.replaceChildren(
            node(
              'pre',
              layer.items.map((t) => t.str + (t.hasEOL ? '\n' : ' ')).join('') || '此页没有可提取的文字。',
            ),
          );
        return;
      }
      const base = sheet.getViewport({ scale: 1 }),
        w = Math.max(80, stage.clientWidth) * scale;
      const px = Math.min(
        (w * Math.min(devicePixelRatio || 1, 2)) / base.width,
        Math.sqrt(12000000 / (base.width * base.height)),
        8000 / Math.max(base.width, base.height),
      );
      const viewport = sheet.getViewport({ scale: px }),
        canvas = node('canvas');
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      canvas.style.width = w + 'px';
      render = sheet.render({ canvas, viewport });
      await render.promise;
      if (!disposed && id === serial) {
        stage.replaceChildren(canvas);
        sheet.cleanup();
      }
    } catch (e) {
      if (id === serial) fail(e);
    }
  }
  let lastWidth = 0;
  const observer = new ResizeObserver(() => {
    if (!stage.clientWidth || stage.clientWidth === lastWidth) return;
    lastWidth = stage.clientWidth;
    paint();
  });
  if (ext === 'pdf') {
    try {
      task = globalThis.pdfjsLib.getDocument({
        data: bytes,
        isEvalSupported: false,
        enableXfa: false,
        useSystemFonts: true,
        useWasm: false,
        isOffscreenCanvasSupported: false,
      });
      task.promise
        .then((doc) => {
          if (!disposed) {
            pdf = doc;
            observer.observe(stage);
          }
        })
        .catch(fail);
    } catch (e) {
      fail(e);
    }
  } else {
    // Embedded hosts may disallow blob: image URLs. Decode PNG bytes directly.
    const blob = new Blob([bytes], { type: 'image/' + imageTypes[ext] });
    function loadImage() {
      if (disposed) return;
      fileReader = new FileReader();
      fileReader.onerror = fail;
      fileReader.onload = () => {
        if (disposed) return;
        image = node('img');
        image.alt = '图片预览';
        image.onerror = fail;
        image.src = fileReader.result;
        stage.append(image);
        paint();
      };
      fileReader.readAsDataURL(blob);
    }
    if (ext === 'png' && typeof createImageBitmap === 'function') {
      createImageBitmap(blob)
        .then((bitmap) => {
          try {
            if (disposed) return;
            const canvas = node('canvas');
            canvas.width = bitmap.width;
            canvas.height = bitmap.height;
            canvas.setAttribute('role', 'img');
            canvas.setAttribute('aria-label', '图片预览');
            const renderer = canvas.getContext('bitmaprenderer');
            if (renderer) renderer.transferFromImageBitmap(bitmap);
            else canvas.getContext('2d').drawImage(bitmap, 0, 0);
            image = canvas;
            stage.append(canvas);
            paint();
          } finally {
            bitmap.close();
          }
        })
        .catch(loadImage);
    } else loadImage();
  }
  return () => {
    disposed = true;
    observer.disconnect();
    render?.cancel();
    task?.destroy().catch(() => {});
    fileReader?.abort();
  };
}
function csvRows(text) {
  const rows = [];
  let row = [],
    field = '',
    quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"' && (quoted || !field)) {
      if (quoted && text[i + 1] === '"') {
        field += '"';
        i++;
      } else quoted = !quoted;
    } else if (!quoted && (c === ',' || c === '\n' || c === '\r')) {
      row.push(field);
      field = '';
      if (c !== ',') {
        rows.push(row);
        row = [];
        if (c === '\r' && text[i + 1] === '\n') i++;
      }
    } else field += c;
  }
  if (row.length || field || text.endsWith('"')) rows.push([...row, field]);
  return rows;
}
function tablePreview(rows, body, tools) {
  const header = rows.shift() || [],
    size = 100;
  let filtered = rows,
    page = 0,
    column = -1,
    direction = 1;
  const table = node('table'),
    head = table.createTHead().insertRow(),
    tbody = table.createTBody();
  const search = input('搜索表格'),
    label = node('small'),
    prev = toolButton('上一页', 'back', () => {
      page--;
      draw();
    }),
    next = toolButton('下一页', 'right', () => {
      page++;
      draw();
    });
  function draw() {
    const start = page * size;
    label.textContent = filtered.length
      ? start + 1 + '–' + Math.min(filtered.length, start + size) + ' / ' + filtered.length
      : '0';
    prev.disabled = !page;
    next.disabled = start + size >= filtered.length;
    tbody.replaceChildren();
    for (const data of filtered.slice(start, start + size)) {
      const row = tbody.insertRow();
      for (const cell of data) row.insertCell().textContent = cell;
    }
    body.scrollTop = 0;
  }
  function update() {
    const q = search.value.toLocaleLowerCase();
    filtered = q ? rows.filter((r) => r.some((c) => c.toLocaleLowerCase().includes(q))) : rows.slice();
    if (column !== -1) {
      const collator = new Intl.Collator(undefined, { numeric: true });
      filtered.sort((a, b) => {
        const x = a[column] ?? '',
          y = b[column] ?? '';
        return (
          direction * (x && y && Number.isFinite(+x) && Number.isFinite(+y) ? +x - +y : collator.compare(x, y))
        );
      });
    }
    page = 0;
    draw();
  }
  header.forEach((h, i) => {
    const th = node('th'),
      b = node('button', h || '#' + (i + 1));
    b.title = '点击排序';
    b.onclick = () => {
      direction = column === i ? -direction : 1;
      column = i;
      for (const cell of head.cells) cell.removeAttribute('aria-sort');
      th.setAttribute('aria-sort', direction === 1 ? 'ascending' : 'descending');
      update();
    };
    th.append(b);
    head.append(th);
  });
  search.type = 'search';
  search.oninput = update;
  tools.append(search, prev, label, next);
  body.append(table);
  draw();
}
// Render only text and known Markdown nodes. Never evaluate HTML or load remote assets.
function markdown(text) {
  const article = node('article');
  function fill(parent, tokens) {
    for (const t of tokens || []) {
      if (t.type === 'space') continue;
      if (t.type === 'br' || t.type === 'hr') {
        parent.append(node(t.type));
        continue;
      }
      if (t.type === 'table') {
        const table = node('table');
        for (const [i, cells] of [t.header, ...t.rows].entries()) {
          const tr = table.insertRow();
          for (const cell of cells) {
            const td = node(i ? 'td' : 'th');
            fill(td, cell.tokens);
            tr.append(td);
          }
        }
        articleTable(parent, table);
        continue;
      }
      if (t.type === 'list') {
        const list = node(t.ordered ? 'ol' : 'ul');
        if (t.ordered) (list as HTMLOListElement).start = t.start;
        for (const item of t.items) {
          const li = node('li');
          fill(li, item.tokens);
          list.append(li);
        }
        parent.append(list);
        continue;
      }
      const tag =
        t.type === 'heading'
          ? 'h' + t.depth
          : {
              paragraph: 'p',
              strong: 'strong',
              em: 'em',
              del: 'del',
              blockquote: 'blockquote',
              codespan: 'code',
              code: 'pre',
              link: 'span',
            }[t.type];
      const el = tag ? node(tag) : parent;
      if (t.tokens) fill(el, t.tokens);
      else el.append(document.createTextNode(t.text ?? t.raw ?? ''));
      if (t.type === 'link') {
        el.title = t.href;
        el.className = 'md-link';
      }
      if (el !== parent) parent.append(el);
    }
  }
  function articleTable(parent, table) {
    const wrap = node('div', null, 'md-table');
    wrap.append(table);
    parent.append(wrap);
  }
  fill(article, marked.lexer(text));
  return article;
}
function textPreview(text, ext, body, tools) {
  let raw = false;
  const toggle = node('button', '原文', 'source-toggle');
  function draw() {
    body.replaceChildren();
    tools.replaceChildren();
    toggle.textContent = raw ? '预览' : '原文';
    if (['md', 'csv', 'json', 'jsonl'].includes(ext)) tools.append(toggle);
    if (!raw) {
      try {
        if (ext === 'md') {
          body.append(views.explore.plainPaper(text));
          return;
        }
        if (ext === 'csv') {
          tablePreview(csvRows(text), body, tools);
          return;
        }
        if (ext === 'json') {
          body.append(node('pre', JSON.stringify(JSON.parse(text), null, 2)));
          return;
        }
        if (ext === 'jsonl') {
          const objects = text
            .split(/\r?\n/)
            .filter((s) => s.trim())
            .map((s) => JSON.parse(s));
          const records = objects.map((obj) =>
            obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : { value: obj },
          );
          const keys = [...new Set<string>(records.flatMap((o) => Object.keys(o)))];
          if (keys.length <= 150 && keys.length * records.length < 1000000) {
            tablePreview(
              [
                keys,
                ...records.map((o) =>
                  keys.map((k) =>
                    !Object.hasOwn(o, k) ? '' : typeof o[k] === 'string' ? o[k] : JSON.stringify(o[k]),
                  ),
                ),
              ],
              body,
              tools,
            );
            return;
          }
        }
      } catch {
        body.append(node('p', '无法解析格式，以下为原文。'));
      }
    }
    body.append(node('pre', text));
  }
  toggle.onclick = () => {
    raw = !raw;
    draw();
  };
  draw();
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
  markdown,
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
  previewMarkdown,
  renderPreview,
  extOf,
  setReaderWidth,
  rememberReader,
  divider,
  syncView,
};
