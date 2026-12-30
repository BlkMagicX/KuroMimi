import { readDocument, uploadPublication } from '../publicationUpload';
import { continuationOptions, continuationPlan, displayExperiment, progressBasis, progressOptions } from '../experimentIdentity';
import { chooseFiles, fillFiles } from '../controls';
import { pdfPages } from './render';
import { renderFile, nativeFirst } from './preview';
import {
  setVisibleChats,
  visibleChats,
  call,
  state,
  node,
  $,
  agy,
  clientName,
  pin,
  guard,
  info,
  ask,
  show,
  selectExperiment,
  checks,
  renamePrompt,
  isPinned,
  renameExperiment,
  changeExperiment,
  archivedExperiments,
  updateRole,
  canEditExperiment,
  content,
  pageRead,
  btn,
  moreButton,
  roleLabels,
  locked,
  owner,
  switcher,
  input,
  row,
  icon,
  overview,
  from64,
} from './panel';
import {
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
  activatePreview,
  previewOutput,
  extOf,
} from './reader';
import { chatRows, chatCommit, chatResult, chatPrompt, chatSurface, noteScope, chatName } from './chats';
import { recheckLayout } from './occam';
import { participation } from './activity';
import { teamInvites } from './invites';

// Version selection changes only the reader. Execution always follows the head.
const lineCall = (op, args = {}) => call('explore_' + op, { id: state.id, ...args });
async function readDoc(n, path) {
  const owner = state;
  const part = await lineCall('read', { version: String(n), path, offset: 0 });
  if (part.size === undefined || !part.sourceStamp) return part.data;
  if (part.size > 256 * 1024 ** 2) throw Error('附件过大，请在服务器上打开或下载。');
  const chunks = [part.data];
  for (let offset = 768 * 1024; offset < part.size; offset += 768 * 1024) {
    if (owner !== state) throw Error('工作区已切换。');
    const next = await lineCall('read', { version: String(n), path, offset, sourceStamp: part.sourceStamp });
    if (next.sourceStamp !== part.sourceStamp || !next.data) throw Error('文档已变化，请重新打开。');
    chunks.push(next.data);
  }
  return chunks.join('');
}
const decodeDoc = (data) => new TextDecoder('utf-8', { fatal: true }).decode(from64(data));
const docTitles = {
  'mainline.md': '主干',
  'baseline.md': '实验底座',
  'evolution.md': '演进变量',
};
const docHints = {
  'mainline.md': '核心问题、方法与推导',
  'evolution.md': '相对上一版的变化',
  'baseline.md': '对比方法、数据集与评测设置',
};
function paintTheory(chats) {
  const list = $('theory-list');
  if (!list) return;
  const key = '@mainline-' + state.line;
  setVisibleChats({ theory: true, chats });
  list.replaceChildren();
  chatRows(
    list,
    key,
    chats.filter((c) => c.experiment === key),
  );
}
function assistInput(input, field, scope = {}) {
  if (state.id && !state.shared)
    globalThis.KuroMimiWorkbench.assistInput(input, { bridge: createHostBridge(), field, ...scope });
}
function createHostBridge() {
  return {
    agy,
    clientName,
    getState: () => state,
    updateRole,
    getPin: () => pin,
    call,
    guard,
    info,
    ask,
    subexperiments: (name) => experimentFolders.keys(name),
    unitFor: (path) => experimentFolders.owner(path),
    showTab: (tab) => {
      if (tab === 'Sync') state.filterVersion = 0;
      return show(tab, true, true);
    },
    selectExperiment,
    mountInlinePreview,
    openSyncReader: async (version, experiment) => {
      if (!await openSyncReader(version, experiment)) return false;
      workspaceBody.querySelector<HTMLInputElement>('.sync-tree input[type=search]')?.focus();
      return true;
    },
    renderDraft,
    evidencePages,
    readDocBase64: readDoc,
    decodeBase64Utf8: decodeDoc,
    editLine,
    editConclusionDialog: (experiment, current) => editConclusion({ id: state.id, experiment }, current),
    createExperimentWithPurpose: async ({experiment, purpose}) => {
      await call('create_experiment', {experiment, ...(purpose ? {hypothesis:purpose} : {})});
      checks.delete(state);
      selectExperiment(experiment);
    },
    createChatFor: async (experiment) => {
      const scope = await chatPrompt(experiment);
      if (!scope) return;
      const result = await chatCommit('add', scope, { environment: state.environment });
      await chatResult(result, scope);
    },
    openChat: async (chat) => {
      const scope = { experiment: chat.experiment, note: chat.note };
      const result = chat.state==='archived'?await chatCommit('restore',scope,{binding:chat.binding}):await call('chat_open', { ...scope, binding: chat.binding, ...chatSurface() });
      await chatResult(result, scope, chat.binding);
    },
    renameChat: async (chat) => {
      const scope = { experiment: chat.experiment, note: chat.note };
      const target = await renamePrompt(
        '重命名对话',
        chat.note,
        '只修改自定义注释，' + clientName + ' 中的对话名称会同步更新。',
        '重命名',
        noteScope(chat.experiment),
      );
      if (!target) return;
      const result = await chatCommit('rename', scope, { binding: chat.binding, target });
      if (!result.renamed) await chatResult(result, scope, chat.binding);
    },
    archiveChat: async (chat) => {
      const scope = { experiment: chat.experiment, note: chat.note };
      if (
        !(await ask(
          '归档「' + chat.note + '」？',
          '所有客户端将统一归档，可在此恢复。实验文件不受影响。',
        ))
      )
        return;
      const result = await chatCommit('archive', scope, { binding: chat.binding });
      if (!result.archived) await chatResult(result, scope, chat.binding);
    },
    deleteChat: async (chat) => {
      const scope = { experiment: chat.experiment, note: chat.note };
      const title = chat.title || chatName(chat.experiment, chat.note);
      if (!(await chatPrompt(chat.experiment, title, ''))) return;
      const result = await chatCommit('delete', scope, { binding: chat.binding });
      if (!result.deleted) await chatResult(result, scope, chat.binding);
    },
    citeInTheoryChat: async (chat) => {
      await citeResult({ experiment: chat.experiment, note: chat.note }, chat.binding);
    },
    togglePin: async (experiment, binding) => {
      const on = isPinned(binding ? 'chat' : 'experiment', binding || experiment);
      const nextPins = await call('panel_pin', {
        experiment,
        ...(binding ? { binding } : {}),
        action: on ? 'unpin' : 'pin',
      });
      state.pins = nextPins;
      return nextPins;
    },
    renameExperiment,
    changeExperimentLifecycle: (action, name) => changeExperiment(action, name),
    openArchivesDialog: archivedExperiments,
    inheritHistoricalExperiment: inheritExperiment,
    progressExperiment: (version:number, name:string) => inheritExperiment(version, name, true),
    openLocalFolder: (experiment) => call('open_folder', { experiment }),
    toggleLocalSyncExclusion: async (name) => {
      const restore = Boolean(state.sync?.excluded?.includes(name));
      const detail = restore
        ? '此实验将重新纳入同步范围，不会立即下载。'
        : '将停止同步此实验。服务器文件和运行中的任务不受影响。';
      if (
        !(await ask(
          (restore ? '恢复' : '移除') + '「' + name + '」的' + (restore ? '本地同步' : '本地副本') + '？',
          detail,
          !restore,
        ))
      )
        return;
      const result = await call(restore ? 'restore_local_sync' : 'remove_local_copy', {
        id: state.id,
        experiment: name,
        confirm: name,
      });
      if (state.sync) state.sync.excluded = result.excluded;
      info(
        restore
          ? '已恢复同步范围。可在同步页按需拉取。'
          : result.trashed
            ? state.sync?.windows
              ? '已移至回收站，已停止该实验的本地同步。'
              : '已移至废纸篓，已停止该实验的本地同步。'
            : '已停止该实验的本地同步。',
      );
    },
    recheckLayout,
    manageAccess,
    showDevice,
    visitSubject: (subject) => {
      void participation.visit(subject);
    },
    mountParticipantGroup: (el, subject) => {
      if (el) el.replaceChildren(participation.group(subject));
    },
  };
}
async function exploreView(reuse = false) {
  const target = content,
    current = state;
  if (!state.id) {
    const expData = await call('list_experiments');
    if (target !== content || current !== state) return;
    updateRole(expData.role);
    state.experiments = expData.experiments || [];
    state.pins = expData.pins || { experiment: [], chat: [] };
    state.running = expData.running || [];
    const unregData = {
      versions: [],
      revision: 'initial',
      experiments: state.experiments,
      archived: [],
      goal: '',
      leaves: {},
      conclusions: {},
      role: expData.role || 'full',
      allowed: false,
      isAdmin: false,
    };
    globalThis.KuroMimiWorkbench.mountExploreWorkbench({
      container: content,
      bridge: createHostBridge(),
      data: unregData,
      chats: expData.chats || [],
      pins: state.pins,
      running: state.running,
      experiment: state.experiment,
    });
    return;
  }
  const load = async () => {
    const first = current.overview;
    delete current.overview;
    const [data, local] = first
      ? [first, { chats: current.chats, pins: current.pins }]
      : await Promise.all([lineCall('state', { action: 'overview' }), call('chat_list')]);
    return { data, local, running: data.running || [] };
  };
  return pageRead(
    'Explore',
    load,
    ({ data, local, running }) => {
      lastLineCheck = Date.now();
      updateRole(data.role);
      state.pins = local.pins;
      state.history = data;
      state.versions = data.versions;
      state.experiments = data.experiments;
      state.running = running;
      state.line = data.versions.length;
      globalThis.KuroMimiWorkbench.mountExploreWorkbench({
        container: content,
        bridge: createHostBridge(),
        data,
        chats: local.chats || [],
        pins: local.pins || { experiment: [], chat: [] },
        running,
        experiment: state.experiment,
      });
    },
    reuse,
  );
}
async function showLine(n, path = 'mainline.md', chats = visibleChats?.chats || [], fallback = false) {
  closeReader();
  updateRole(state.history.role);
  const data = state.history,
    versions = data.versions,
    head = versions.length,
    v = versions[n - 1];
  const isHead = n === head;
  async function documentClick(version, key) {
    await displayDocument(version, key);
    void participation.visit('v:' + version);
  }
  async function displayDocument(version, key) {
    if (version !== state.line) await showLine(version, key);
    else await previewDocument(version, key);
  }
  state.line = n;
  state.linePath = path;
  state.lineFallback = fallback;
  const root = node('div', null, 'exploration'),
    rail = node('div', null, 'lineage'),
    main = node('div', null, 'line-doc');
  const tools = barOf();
  const label = node('strong', n ? '主线 ' + n + (isHead ? '' : ' · 只读') : '主线', 'reader-name');
  tools.append(label);
  if (n)
    tools.append(
      btn(
        '实验 ' + v.experiments.length,
        () => {
          state.filterVersion = isHead ? 0 : n;
          if (!isHead) selectExperiment('');
          return show('Overview');
        },
        false,
        'overview',
      ),
    );
  if (isHead && data.allowed) {
    const backfill = n === 1 && !v.baseline;
    const next = btn(
      !n ? '建立首版' : backfill ? '补齐基线' : '演进',
      async () => publicationForm(backfill ? 'baseline' : 'publish'),
      false,
      'plus',
    );
    if (n && data.draft) tools.append(btn('核对修改', () => editLine(), true));
    tools.append(next);
  }
  if (data.isAdmin && data.pendingCount) tools.append(btn('待审批 ' + data.pendingCount, manageAccess));
  if (n) tools.append(participation.group('v:' + n));
  tools.append(
    moreButton('主线设置', (entry) => {
      if (head && isHead && data.allowed) {
        for (const [file, label] of [
          ['mainline.md', '修改主干'],
          ['baseline.md', '修改实验底座'],
          ['evolution.md', '修改演进变量'],
        ]) {
          if ((file === 'baseline.md' && !v.baseline) || (file === 'evolution.md' && n === 1)) continue;
          entry(label, 'pencil', () => editLine(file));
        }
      }
      entry('刷新', 'sync', () => show('Explore'));
      entry('本机公钥 · ' + (data.isAdmin ? '管理员' : roleLabels[data.role || 'read']), 'file', showDevice);
      if (data.isAdmin) entry('协作权限', 'server', manageAccess);
    }),
  );

  for (const item of [...versions].reverse()) {
    const k = item.version;
    const pick = btn('主线 ' + k, async () => {
      await showLine(k);
      void participation.visit('v:' + k);
    });
    pick.title = item.title || item.date;
    pick.setAttribute('aria-current', String(k === n));
    if (k === head) {
      pick.classList.add('mainline-head');
      pick.setAttribute('aria-label', '主线 ' + k + '，当前主线');
      pick.append(node('small', '当前'));
    }
    rail.append(pick);
    if (k > 1) {
      const link = btn('变化', () => documentClick(k, 'evolution.md'));
      link.className = 'edge-link';
      link.title = '主线 ' + (k - 1) + ' → ' + k;
      link.setAttribute('aria-pressed', String(k === n && path === 'evolution.md'));
      rail.append(link);
    }
  }
  if (head) root.append(rail);
  root.append(main);
  content.replaceChildren(tools, root);
  const active = rail.querySelector<HTMLElement>('[aria-current=true]');
  if (active && rail.scrollWidth > rail.clientWidth) rail.scrollLeft = active.offsetLeft - rail.offsetLeft - 10;
  if (!head) {
    if (data.role === 'pending')
      main.append(node('p', '请将本机公钥交给管理员授权。'), btn('本机公钥', showDevice));
    setVisibleChats(null);
  } else {
    const tabs = barOf();
    for (const [key, title] of [
      ['mainline.md', '主干'],
      ['evolution.md', '演进变量'],
      ['baseline.md', '实验底座'],
    ]) {
      if ((key === 'evolution.md' && n === 1) || (key === 'baseline.md' && !v.baseline)) continue;
      const b = btn(title, () => documentClick(n, key));
      b.setAttribute('aria-pressed', String(path === key));
      tabs.append(b);
    }
    if (v.attachments.length || n > 1)
      tabs.append(
        moreButton('更多文档', (entry) => {
          if (n > 1) entry('对照上版主干', 'diff', () => previewDocument(n, 'mainline.md', true));
          for (const a of v.attachments)
            entry(a, fileIcon(a), async () => {
              await previewDocument(n, 'attachments/' + a);
              void participation.visit('v:' + n);
            });
        }),
      );
    tabs.append(node('small', v.date));
    main.append(tabs);
    const theory = node('details', null, 'theory');
    const summary = node('summary', '主线对话');
    const list = node('div', null, 'chat-list');
    list.id = 'theory-list';
    theory.append(summary, list);
    theory.open = state.theoryOpen ?? true;
    theory.ontoggle = () => {
      if (theory.isConnected) state.theoryOpen = theory.open;
    };
    if (!state.shared) {
      main.append(theory);
      paintTheory(chats);
    }
  }
  if (n) await previewDocument(n, path);
}
// Read from the registered host on activation, independently of output sync.
let refreshingLine = false,
  lastLineCheck = 0;
async function refreshLine() {
  const idle = () =>
    !locked &&
    !document.hidden &&
    !owner &&
    !switcher.open &&
    document.querySelector('nav [data-page="Explore"].active') &&
    !document.querySelector('dialog[open],.exp-actions:popover-open');
  if (!idle() || refreshingLine || Date.now() - lastLineCheck < 1500) return;
  if (typeof globalThis.__kuromimiRefreshWorkbench === 'function') {
    refreshingLine = true;
    lastLineCheck = Date.now();
    try {
      await globalThis.__kuromimiRefreshWorkbench();
    } finally {
      refreshingLine = false;
    }
  }
}
window.addEventListener('focus', refreshLine);
document.addEventListener('visibilitychange', refreshLine);
document.addEventListener('pointerenter', refreshLine);
setInterval(refreshLine, 30000);

// File imports are local until the user confirms a save.
function documentImport(label, accept, receive, error, setBusy, limit = 0) {
  const picker = node('input');
  picker.type = 'file';
  picker.hidden = true;
  picker.accept = accept;
  const choose = toolButton(label, 'upload', () => chooseFiles(picker));
  choose.type = 'button';
  picker.onchange = async () => {
    const file = picker.files[0];
    if (!file) return;
    setBusy(true);
    error.textContent = '';
    try {
      if (!accept.split(',').some((ext) => file.name.toLowerCase().endsWith(ext)))
        throw Error('请选择 ' + accept + ' 文件。');
      if (limit && file.size > 4 * limit + 3) throw Error('文档过长，未替换当前内容。');
      const text = await readDocument(file);
      if (!text.trim() || text.includes('\0')) throw Error('请选择非空的 UTF-8 文档。');
      await receive(text, file.name);
    } catch (e) {
      error.textContent = e instanceof TypeError ? '请使用 UTF-8 编码。' : e.message;
    } finally {
      setBusy(false);
    }
  };
  return { picker, choose };
}
async function editLine(path?: string) {
  const data = state.history,
    version = data.versions.length,
    revision = data.revision;
  const response = path ? null : await lineCall('draft', { revision });
  const drafts = response?.drafts || (response?.draft ? [response.draft] : []);
  let draft = drafts[0];
  if (!path && (!draft || draft.ticket !== data.draft)) throw Error('草稿已变化，请刷新。');
  const batch:typeof drafts = [];
  if (drafts.length > 1 || draft?.stale) {
    const list=node('form'), done=node('button','继续','accent'), cancel=node('button','取消');
    list.method='dialog';done.value='ok';cancel.type='button';cancel.onclick=()=>list.closest('dialog').close();
    list.append(node('h3','选择草稿'),node('p','同一文档请选择一份。旧草稿请先与当前正文核对。'));
    const selected=new Set<any>();
    for(const item of drafts) {
      const check=node('input'), label=node('label');
      check.type='checkbox';
      check.onchange=()=>{if(check.checked)selected.add(item);else selected.delete(item);};
      label.append(check,node('span',item.path+' · '+new Date(item.created*1000).toLocaleString()+(item.stale?' · 旧修订':'')));
      const details=node('details');details.append(node('summary','查看正文'),node('pre',item.content));
      list.append(label,details);
    }
    const discard=node('button','丢弃所选');discard.type='button';
    discard.onclick=async()=>{
      if(!selected.size || !await ask('丢弃所选草稿？','仅删除本机所选草稿。'))return;
      for(const item of selected)await lineCall('discard',{revision,ticket:item.ticket});
      list.closest('dialog').close();await show('Explore');
    };
    list.append(row(discard,cancel,done));
    if(!await showForm(list,'选择草稿'))return;
    batch.push(...selected);
    if(!batch.length || new Set(batch.map(item=>item.path)).size!==batch.length)throw Error('请为每份要修改的文档选择一份草稿。');
    draft=batch[0];
    if(batch.length>1){
      const files={};
      const review=node('form'),ok=node('button','继续','accent'),back=node('button','取消');
      ok.value='ok';back.type='button';back.onclick=()=>review.closest('dialog').close();review.method='dialog';
      for(const item of batch) {
        const previous=decodeDoc(await readDoc(version,item.path));
        review.append(node('h3',item.path),node('strong','当前正文'),node('pre',previous),node('strong','拟修改为'),node('pre',item.content));
        files[item.path]=await encodeUpload(new Blob([item.content]));
      }
      review.append(row(back,ok));
      if(!await showForm(review,'查看联合修改'))return;
      if(await commitLine('revise',{version,revision,files,draftTickets:batch.map(x=>x.ticket)},'确认联合修改？',Object.keys(files).join('、')))return show('Explore');
      return;
    }
  }
  path = path || draft.path;
  const original = decodeDoc(await readDoc(version, path)).replace(/\r\n?/g, '\n');
  const form = node('form', null, 'publication revision'),
    preview = node('aside', null, 'draft-reader');
  const before = node('details'),
    source = node('div', null, 'preview-body');
  before.append(node('summary', '查看原文'), source);
  const agent = node('details'),
    prompt = input('告诉本机 Agent 如何修改'),
    generate = node('button', '生成修改');
  agent.append(node('summary', '请本机 Agent 修改'), row(prompt, generate));
  const error = node('p', null, 'error'),
    cancel = node('button', '取消'),
    ok = node('button', '继续', 'accent');
  const stage=node('button','另存本机草稿');
  const discard = node('button', '丢弃草稿'),
    fileLabel = node('span');
  for (const b of [generate, cancel, discard, stage]) b.type = 'button';
  let text = original,
    busy = false;
  const { picker, choose } = documentImport('导入 Markdown 文件', '.md,.markdown,.tex,.txt', render, error, update);
  const selectFile = node('button', null, 'publication-file');
  selectFile.type = 'button';
  selectFile.append(fileIcon(path), fileLabel);
  selectFile.onclick = () => choose.click();
  const fileRow = node('div', null, 'publication-item');
  fileRow.append(selectFile);
  async function render(value, label) {
    await renderDraft(preview, path, value);
    preview.append(before);
    fileLabel.textContent = label;
    selectFile.title = label;
    text = value;
    before.hidden = value === original;
  }
  function update(wait = false) {
    busy = wait;
    stage.disabled = ok.disabled = busy || !text.trim() || text === original;
    choose.disabled = selectFile.disabled = discard.disabled = prompt.disabled = busy;
    generate.disabled = busy || !prompt.value.trim();
  }
  cancel.onclick = () => form.closest('dialog').close();
  discard.onclick = async () => {
    if (!(await ask('丢弃这份本地草稿？', '服务器上的主线不变。'))) return;
    try {
      await lineCall('discard', { revision, ticket: draft.ticket });
      form.closest('dialog').close('discard');
    } catch (e) {
      error.textContent = e.message;
    }
  };
  generate.onclick = async () => {
    update(true);
    error.textContent = '';
    generate.setAttribute('aria-busy', 'true');
    try {
      const result = await lineCall('suggest', { revision, path, instruction: prompt.value, content: text });
      await render(result.content, '修改草稿');
    } catch (e) {
      error.textContent = e.message;
    } finally {
      generate.removeAttribute('aria-busy');
      update();
    }
  };
  prompt.oninput = () => update();
  prompt.onkeydown = (e) => {
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      generate.click();
    }
  };
  form.onsubmit = (e) => {
    e.preventDefault();
    if (!ok.disabled) form.closest('dialog').close('ok');
  };
  stage.onclick=async()=>{
    update(true);
    try{
      await lineCall('prepare',{action:'stage',content:JSON.stringify({revision,path,content:text})});
      form.closest('dialog').close('stage');
      if(!draft) await show('Explore');
    }catch(e){error.textContent=e.message;}
    finally{update();}
  };
  const actions = row(choose, stage, ...(draft ? [discard] : []), cancel, ok);
  actions.classList.add('publication-actions');
  form.append(
    node('h3', '主线 ' + version + ' · ' + (docTitles[path] || path)),
    picker,
    fileRow,
    agent,
    error,
    actions,
    preview,
  );
  await renderFile({ body: source }, path, original);
  await render(draft?.content ?? original, draft ? '修改草稿' : '导入 Markdown 文件');
  update();
  while (await showForm(form, '修改当前主线')) {
    const value = await encodeUpload(new Blob([text], { type: 'text/markdown' }));
    try {
      if (
        !(await commitLine(
          'revise',
          { version, revision, files: { [path]: value },draftTickets:draft?[draft.ticket]:[] },
          '确认修改主线 ' + version + '？',
          path + ' 将写入服务器，授权成员可见。版本号和实验归属不变。',
        ))
      )
        continue;
    } catch (e) {
      error.textContent = e.message;
      continue;
    }
    return show('Explore');
  }
  if (draft) await show('Explore');
}

function conclusionRow(name, version = 0) {
  const scope = { id: state.id, experiment: name, ...(version ? { version: String(version) } : {}) };
  const box = node('div', null, 'conclusion'),
    head = node('div', null, 'conclusion-head');
  const toggle = node('button', null, 'conclusion-toggle'),
    body = node('div', null, 'preview-body');
  toggle.append(icon('right'), '实验结论');
  toggle.setAttribute('aria-expanded', 'false');
  body.hidden = true;
  const open = async (edit) => {
    const current = state;
    const data = await call('conclusion_read', scope);
    if (!box.isConnected || state !== current) return;
    if (!edit && data.text) void participation.visit('e:' + name);
    const text =
      !version && canEditExperiment() && (edit || !data.text) ? await editConclusion(scope, data) : data.text;
    if (text == null || !box.isConnected) return;
    if (text) await renderFile({ body }, 'conclusion.md', text);
    else body.replaceChildren(node('p', '暂无结论。'));
    body.hidden = false;
    toggle.setAttribute('aria-expanded', 'true');
  };
  toggle.onclick = () => {
    if (body.hidden) return guard(() => open(false));
    body.hidden = true;
    toggle.setAttribute('aria-expanded', 'false');
  };
  head.append(toggle);
  if (!version && canEditExperiment())
    head.append(toolButton('编辑实验结论', 'pencil', () => guard(() => open(true))));
  box.append(head, body);
  return box;
}
async function editConclusion(scope, data) {
  const form = node('form', null, 'publication revision'),
    editor = node('textarea');
  editor.setAttribute('aria-label', '实验结论');
  editor.value = data.text;
  editor.spellcheck = false;
  editor.placeholder = '输入实验结论';
  const count = node('small'),
    error = node('p', null, 'error'),
    cancel = node('button', '取消'),
    save = node('button', '保存', 'accent');
  count.setAttribute('aria-live', 'polite');
  error.setAttribute('role', 'alert');
  const { picker, choose } = documentImport(
    '导入实验结论',
    '.md,.txt',
    (text) => {
      editor.value = text;
    },
    error,
    update,
    0,
  );
  function update(busy = false) {
    const length = Array.from(editor.value).length;
    count.textContent = length + ' 字符';
    editor.readOnly = choose.disabled = busy;
    save.disabled = busy || editor.value === data.text;
  }
  cancel.type = 'button';
  cancel.onclick = () => form.closest('dialog').close();
  editor.oninput = () => {
    error.textContent = '';
    update();
  };
  form.onsubmit = (e) => {
    e.preventDefault();
    if (!save.disabled) form.closest('dialog').close('ok');
  };
  const actions = row(choose, count, cancel, save);
  actions.classList.add('publication-actions');
  const title = node('h3', scope.experiment + ' · 实验结论');
  form.append(title, picker, editor, error, actions);
  assistInput(editor, 'conclusion', { experiment: scope.experiment });
  save.title = '保存';
  update();
  while (await showForm(form, '实验结论')) {
    try {
      const clear=!editor.value.trim();
      if(clear && !await ask('清空实验结论？','将撤销纳入并标记摘要待更新。')) continue;
      const result = await call('conclusion_save', { ...scope, revision: data.revision, content: clear?'':editor.value, ...(clear?{clear:true}:{}) });
      return result.text;
    } catch (e) {
      error.textContent = e.message;
    }
  }
}
async function commitLine(action, fields, title, detail) {
  const data = state.history;
  const payload = {
    revision: data.revision,
    accessRevision: data.accessRevision || '',
    scope: [data.experiments, data.archived],
    ...fields,
  };
  const receipt = await lineCall('prepare', { action, content: JSON.stringify(payload) });
  if (!(await ask(title, detail))) {
    await lineCall('prepare', {action:'cancel', content:receipt.ticket}).catch(() => {});
    return false;
  }
  await lineCall('confirm', receipt);
  return true;
}
function showForm(form, title) {
  const dialog = node('dialog', null, 'chat-dialog line-dialog');
  dialog.setAttribute('aria-label', title);
  dialog.append(form);
  document.querySelector('main').append(dialog);
  dialog.showModal();
  return new Promise((done) => {
    dialog.onclose = () => {
      dialog.remove();
      done(dialog.returnValue === 'ok');
    };
  });
}
function encodeUpload(file: Blob) {
  const owner = state;
  return uploadPublication(file, content => {
    if (owner !== state) throw Error('工作区已切换。');
    return lineCall('prepare', {action:'upload', content});
  });
}
async function publicationForm(action) {
  const head = state.history.versions.length,
    fill = action === 'baseline',
    version = fill ? 1 : head + 1;
  const title = fill ? '补齐首版基线' : '发布主线 ' + version;
  const slots = fill ? ['baseline.md'] : Object.keys(docHints);
  const required = fill ? slots : !head ? ['mainline.md'] : slots.filter(name => name === 'baseline.md' ? !state.history.versions[head-1].baseline : name === 'evolution.md' && head === 1 && !state.history.versions[0].evolution);
  const files = new Map();
  const form = node('form', null, 'publication'),
    list = node('div', null, 'publication-files');
  const error = node('p', null, 'error'),
    preview = node('aside', null, 'draft-reader');
  const picker = node('input'),
    ok = node('button', '继续', 'accent'),
    cancel = node('button', '取消');
  picker.type = 'file';
  picker.hidden = true;
  error.setAttribute('role', 'alert');
  let target = '',
    busy = false;
  function choose(name = '') {
    target = name;
    chooseFiles(picker, name ? '.md,.markdown,.tex,.txt' : '', !name);
  }
  const plus = toolButton('添加文件', 'upload', () => choose(fill ? slots[0] : ''));
  plus.type = cancel.type = 'button';
  cancel.onclick = () => form.closest('dialog').close();
  const actions = row(plus, cancel, ok);
  actions.classList.add('publication-actions');
  form.append(node('h3', title), picker, list, preview, error, actions);
  function update() {
    ok.disabled = busy || !required.every((k) => files.has(k));
    plus.disabled = busy;
    list.inert = busy;
  }
  async function read(name, item) {
    if (files.get(name) === item) await renderDraft(preview, name, item.text);
  }
  function draw() {
    list.replaceChildren();
    preview.replaceChildren();
    const attachments = [...files.keys()].filter((k) => !slots.includes(k));
    for (const name of [...slots, ...attachments]) {
      const item = files.get(name),
        doc = slots.includes(name);
      const line = node('div', null, 'publication-item');
      const label = node('button', null, 'publication-file');
      label.type = 'button';
      label.append(fileIcon(name), node('span', name));
      if (!item) {
        label.classList.add('empty');
        label.append(node('small', required.includes(name) ? '必填' : '可选'));
        label.title = '添加 ' + name;
        label.onclick = () => choose(name);
      } else if (doc) {
        label.title = '预览 ' + (item.file?.name || name);
        label.onclick = () => read(name, item);
      } else {
        label.disabled = true;
        label.title = name;
      }
      line.append(label);
      if (item) {
        const remove = toolButton('移除 ' + name, 'close', () => {
          files.delete(name);
          error.textContent = '';
          draw();
          plus.focus();
        });
        remove.type = 'button';
        line.append(remove);
      }
      list.append(line);
    }
    update();
  }
  picker.onchange = async () => {
    const batch = [...picker.files];
    if (!batch.length) return;
    const pending = new Map(),
      names = new Set();
    busy = true;
    error.textContent = '';
    update();
    try {
      for (const file of batch) {
        const key = file.name.toLowerCase().replace(/\.(markdown|tex|txt)$/, '.md');
        if (target && Object.hasOwn(docHints, key) && target !== key)
          throw Error('请选择 ' + target + ' 对应的文件。');
        const name = target || (Object.hasOwn(docHints, key) ? key : file.name);
        const id = name.toLowerCase();
        if (names.has(id) || [...files.keys()].some((k) => k.toLowerCase() === id && !slots.includes(k)))
          throw Error('文件名重复，' + name);
        if (Object.hasOwn(docHints, name) && !slots.includes(name)) throw Error('当前版本不需要 ' + name);
        names.add(id);
        if (slots.includes(name)) {
          if (!key.endsWith('.md')) throw Error('请选择 Markdown、LaTeX 或纯文本文件。');
          const text = await readDocument(file);
          if (!text.trim() || text.includes('\0')) throw Error(name + ' 需要非空的 UTF-8 文档。');
          pending.set(name, { file, text });
        } else pending.set(name, { file });
      }
      for (const [name, item] of pending) {
        files.set(name, item);
      }
      draw();
    } catch (e) {
      error.textContent = e.message;
    } finally {
      busy = false;
      update();
    }
  };
  form.onsubmit = (e) => {
    e.preventDefault();
    if (!ok.disabled) form.closest('dialog').close('ok');
  };
  draw();
  const detail = fill
    ? '补齐后仍可确认修改。'
    : head
      ? '当前主线和实验将冻结，保留全部结果及共享代码与配置快照。此操作无法撤销。'
      : '现有实验将归入首版。演进到下一版时冻结本版。';
  while (await showForm(form, title)) {
    const selected = Object.create(null);
    try {
      for (const [name, item] of files) {
        selected[name] = await encodeUpload(item.text ? new Blob([item.text]) : item.file);
      }
    } catch {
      error.textContent = '无法读取文件，请重新添加。';
      continue;
    }
    if (!(await commitLine(action, { version, files: selected }, title + '？', detail))) continue;
    state.line = version;
    state.filterVersion = 0;
    if (head && !fill) {
      selectExperiment('');
      checks.delete(state);
    }
    return show('Explore');
  }
}
async function showDevice() {
  const key = (await lineCall('device')).device;
  const form = node('form'),
    field = input('本机公钥', key);
  field.readOnly = true;
  field.onfocus = () => field.select();
  field.onclick = () => field.select();
  form.method = 'dialog';
  form.append(
    node('h3', '本机公钥'),
    field,
    node('p', '把公钥交给工作区管理员，在「探索 → … → 协作权限」添加。'),
    row(node('button', '完成')),
  );
  await showForm(form, '本机公钥');
}
async function manageAccess() {
  const data = await lineCall('state');
  state.history = data;
  updateRole(data.role);
  if (!data.isAdmin) {
    await show('Explore');
    return;
  }
  const keys = [...new Set([...data.devices, ...Object.keys(data.members)])].filter((k) => k !== data.device);
  const roleOf = (k) => (data.devices.includes(k) ? 'full' : data.members[k]?.role || 'read');
  const form = node('form', null, 'members'),
    list = node('div', null, 'member-list');
  const close = node('button', '完成'),
    create = node('button', '添加设备', 'accent');
  let target = '';
  form.method = 'dialog';
  create.value = 'ok';
  form.append(
    node('h3', '协作权限'),
    node('p', '本机是唯一管理员。已授权的设备均可同步成果。'),
    list,
    row(close, create),
  );
  const nextAction = await teamInvites.access(form, list);
  for (const key of keys) {
    const b = node('button'),
      label = data.members[key]?.label;
    b.type = 'button';
    b.title = key;
    const seat = data.memberSlots?.[key];
    if (seat) b.append(participation.badge(seat));
    b.append(
      node('span', label ? label + ' · ' + key.slice(-6) : '设备 · ' + key.slice(-10)),
      node('small', roleLabels[roleOf(key)]),
      icon('right'),
    );
    b.onclick = () => {
      target = key;
      form.closest('dialog').close('ok');
    };
    list.append(b);
  }
  if (!(await showForm(form, '协作权限'))) return;
  const selected = nextAction();
  if (selected) return selected();
  const field = input('设备公钥', target),
    label = input('设备备注（可选）', data.members[target]?.label || '');
  field.readOnly = !!target;
  field.spellcheck = false;
  label.maxLength = 48;
  const edit = node('form', null, 'members'),
    options = node('div', null, 'member-options');
  const labels = target ? { ...roleLabels, revoke: '撤销授权' } : roleLabels;
  const descriptions = {
    revoke: '停止此设备的访问与后续同步，已下载文件保留',
    full: '编辑主线、实验和结论',
    experiment: '编辑实验和结论，主线只读',
    read: '查看主线、实验和结论',
  };
  const cancel = node('button', '取消'),
    ok = node('button', '继续', 'accent');
  edit.method = 'dialog';
  ok.value = 'ok';
  edit.append(
    node('h3', target ? '修改权限' : '添加设备'),
    field,
    label,
    options,
    node('p', '三档均可同步。权限仅适用于 KuroMimi，不更改 SSH 账号权限。'),
    row(cancel, ok),
  );
  for (const [role, name] of Object.entries(labels).filter(([key]) => key !== 'pending')) {
    const item = node('label'),
      radio = node('input'),
      text = node('span', name);
    radio.type = 'radio';
    radio.name = 'role';
    radio.value = role;
    radio.checked = role === roleOf(target);
    text.append(node('small', descriptions[role]));
    item.append(radio, text);
    options.append(item);
  }
  function valid() {
    const key = field.value.trim(),
      role = edit.elements['role'].value;
    ok.disabled =
      !/^ssh-ed25519 [A-Za-z0-9+/]{68}$/.test(key) ||
      key === data.device ||
      (!!target && role === roleOf(target) && label.value.trim() === (data.members[target]?.label || ''));
  }
  field.oninput = () => {
    const key = field.value.trim();
    if (keys.includes(key)) {
      edit.elements['role'].value = roleOf(key);
      label.value = data.members[key]?.label || '';
    }
  };
  edit.oninput = valid;
  valid();
  cancel.type = 'button';
  cancel.onclick = () => edit.closest('dialog').close();
  edit.onsubmit = (e) => {
    e.preventDefault();
    if (!ok.disabled) edit.closest('dialog').close('ok');
  };
  while (await showForm(edit, '设备权限')) {
    const key = field.value.trim(),
      role = edit.elements['role'].value;
    const name = label.value.trim(),
      device = (name || '设备') + ' · ' + key.slice(-10);
    const change = (keys.includes(key) ? roleLabels[roleOf(key)] : '未授权') + ' → ' + labels[role];
    if (
      await commitLine(
        'approve',
        { version: data.versions.length, target: key, role, label: name },
        '确认保存协作权限？',
        device + '　' + change + '。' + descriptions[role] + '。',
      )
    ) {
      await show('Explore');
      info('已保存 · ' + labels[role]);
      return;
    }
  }
}
async function inheritExperiment(n:number, name:string, progress = false) {
  const owner = state;
  const [data, local] = await Promise.all([
    lineCall('state', {action:'overview'}),
    progress ? call('chat_list') : null,
  ]);
  const head = data.versions.length;
  if (owner !== state || head !== state.versions.length ||
    (progress && (!n || n !== head || !data.experiments.includes(name))))
    throw Error('主线或实验已变化，请重新打开。');
  state.history = data;
  updateRole(data.role);
  if (state.shared || !canEditExperiment()) throw Error('当前设备仅可阅读和同步。');

  const source = displayExperiment(data, name, n);
  const title = progress ? '推进实验' : '延续实验';
  const form = node('form'), field = input('实验名称', progress ? '' : source);
  const paths = node('textarea'), hypothesis = node('textarea'), basis = node('textarea');
  const ok = node('button', '继续', 'accent'), back = node('button', '取消');
  form.method = 'dialog';
  ok.value = 'ok';
  back.type = 'button';
  back.onclick = () => form.closest('dialog').close();
  field.required = true;
  form.append(node('h3', title),
    node('p', progress ? '主线 ' + n + ' · 上游实验 ' + source : '主线 ' + n + ' · ' + source + ' → 主线 ' + head));
  const fields = node('div', null, 'km-form-stack');
  form.append(fields);
  if (progress) {
    field.placeholder = '为新阶段命名';
    hypothesis.placeholder = '本阶段要解决什么问题？';
    basis.placeholder = '上游哪些问题还需要进一步验证？';
    basis.value = progressBasis(data, name);
    hypothesis.rows = 2;
    basis.rows = 3;
    for (const [label, control] of [['实验名称',field],['实验目的',hypothesis],['推进依据',basis]] as const) {
      const group = node('div');
      control.setAttribute('aria-label', label);
      group.append(node('span', label), control);
      fields.append(group);
    }
    assistInput(field, 'name', {extra: () => ({purpose: hypothesis.value})});
    assistInput(hypothesis, 'purpose', {experiment: name, version: n});
    fields.append(node('strong','继承内容'));
    const refresh = () => {
      const label = field.value.trim().toLowerCase();
      const duplicate = [...data.experiments, ...data.archived].some(key =>
        displayExperiment(data, key, head).toLowerCase() === label);
      field.setCustomValidity(duplicate ? '实验名称已使用，请为新阶段命名。' : '');
      ok.disabled = !label;
    };
    field.oninput = refresh;
    refresh();
  } else fields.append(field);

  const options = node('div', null, 'chat-fields');
  if (progress) {
    options.style.gridTemplateColumns = 'repeat(auto-fit, minmax(150px, 1fr))';
    options.style.rowGap = '3px';
  }
  const defaults = {...continuationPlan(data, name, n, false), environment:true};
  const choices = progress ? progressOptions : continuationOptions;
  const checksByKey = new Map<string, HTMLInputElement>();
  for (const [key, label] of choices) {
    const check = node('input');
    check.type = 'checkbox';
    check.checked = defaults[key];
    checksByKey.set(key, check);
    const item = node('label', null, 'km-row-inline');
    if (progress) item.style.margin = '0';
    item.append(check, document.createTextNode(label));
    options.append(item);
    if (key === 'code' && !progress) {
      paths.placeholder = '可选，每行一个实验内的源码相对路径，留空自动选择';
      paths.rows = 2;
      options.append(paths);
      check.onchange = () => {paths.hidden = !check.checked;};
    }
  }
  form.append(options);
  const transfer = node('select'), promote = node('input');
  if (progress) {
    const pending = (local?.chats || []).filter(c => c.experiment === name &&
      c.edition === n && c.state === 'ready' && !Object.keys(c.agents || {}).length);
    const extra = node('details');
    extra.append(node('summary','纠正误建的子目录或计划对话'));
    promote.type = 'checkbox';
    const label = node('label', null, 'km-row-inline');
    label.append(promote, document.createTextNode('提升同名空子目录'));
    extra.append(label);
    promote.onchange = () => {
      for (const key of ['code', 'models', 'outputs']) {
        const control = checksByKey.get(key)!;
        if (promote.checked) control.checked = false;
        control.disabled = promote.checked;
      }
    };
    if (pending.length) {
      transfer.setAttribute('aria-label','转移未启动的计划对话');
      transfer.append(new Option('不转移对话',''));
      pending.forEach((c, i) => transfer.append(new Option((i + 1) + ' · ' + c.note, c.binding)));
      extra.append(transfer);
    }
    form.append(extra);
  }
  if (!progress) form.append(node('small','使用独立目录，保留原终端，不复制 raw。新建对话时可选择引用历史消息。'));
  form.append(row(back,ok));

  while (await showForm(form,title)) {
    if (owner !== state || state.history.revision !== data.revision) throw Error('工作区或主线已变化，请重试。');
    const plan = continuationPlan(data, name, n, false, field.value.trim());
    for (const [key] of continuationOptions) {
      if (checksByKey.has(key)) plan[key] = checksByKey.get(key)!.checked;
    }
    if (plan.code) plan.sources = paths.value.split(/\r?\n/).map(p => p.trim()).filter(Boolean);
    if (progress) Object.assign(plan, {
      relation: 'progress', hypothesis: hypothesis.value.trim(), basis: basis.value.trim(),
      history: false, references: true, purpose: false, environment: checksByKey.get('environment')!.checked,
    });
    if (promote.checked) Object.assign(plan, {promoteEmpty:true});
    const items = choices.filter(([key]) => checksByKey.get(key)!.checked).map(([,label]) => label);
    const question = progress ? '从「' + source + '」推进至「' + plan.label + '」？' : '延续「' + plan.label + '」至主线 ' + head + '？';
    const detail = '新目录 ' + plan.target + '。' + (items.join('、') || '仅保留来源关系') +
      (progress ? '。引用上游科研依据，不复制 raw 或私人对话。' : '。新实验从探索中开始。') +
      (promote.checked ? '将上游同名的空代码和输出目录移到顶层。' : '') +
      (transfer.value ? '将「' + transfer.selectedOptions[0].text + '」及待执行任务移至新实验。' : '');
    if (!await commitLine('inherit', {version:n, experiment:name, target:plan.target, continuations:[plan],
      ...(transfer.value ? {movePending:transfer.value} : {})}, question, detail)) continue;
    if (owner !== state) return;
    state.filterVersion = 0;
    checks.delete(state);
    selectExperiment(plan.target);
    state.exploreTab = {...state.exploreTab, validOnly:false,
      selected:{kind:'leaf', version:head, experiment:plan.target}};
    await show('Explore');
    return;
  }
}
async function resultPicker(n, name = '', cite = false) {
  const { files } = await lineCall('files', { version: String(n), ...(cite ? { action: 'cite' } : {}) });
  const title = cite ? '引用实验成果' : name;
  const candidates = Object.keys(files).sort().filter(path =>
    (!name || path.split('/')[0] === name) &&
    (!cite || /\.(pdf|png|webp|jpe?g|md|markdown|txt|jsonl?|csv|tsv|tex|rst|html?|log|ya?ml|toml|xml|py|rs|cpp|js|ts)$/i.test(path)));
  if (!candidates.length) return info('暂无可用的实验成果。');
  const form = node('form');
  const search = input('筛选成果');
  search.type = 'search';
  search.setAttribute('aria-label', '筛选成果');
  const list = node('select', null, 'picker');
  list.setAttribute('aria-label', '选择成果文件');
  const field = node('label', null, 'km-file-choice');
  field.append(icon('file'), list);
  const cancel = node('button', '取消');
  const next = node('button', cite ? '继续' : '预览', 'accent');
  cancel.type = 'button';
  cancel.onclick = () => form.closest('dialog').close();
  const update = () => {
    next.disabled = !list.value;
    list.title = list.value || '选择成果文件';
    field.firstElementChild.replaceWith(list.value ? fileIcon(list.value) : icon('file'));
  };
  const filter = () => {
    const query = search.value.trim().toLowerCase();
    fillFiles(list, '选择成果文件', candidates.filter(path => path.toLowerCase().includes(query)).map(path => ({
      path, group:path.split('/')[0], label:path.slice(path.indexOf('/')+1) + ' · ' + size(files[path]),
    })), list.value);
    update();
  };
  list.onchange = update;
  search.oninput = filter;
  filter();
  form.onsubmit = e => {
    e.preventDefault();
    if (list.value) form.closest('dialog').close('ok');
  };
  form.append(node('h3', title), search, field, row(cancel, next));
  if (await showForm(form, title)) return 'outputs/' + list.value;
}
async function oldResults(n, name) {
  const path = await resultPicker(n, name);
  if (path) {
    await previewDocument(n, path);
    void participation.visit('e:' + name);
  }
}
async function openSyncReader(version, experiment) {
  const workspace = state;
  const old = version && version < state.versions?.length ? version : 0;
  if ((state.syncTab?.old || 0) !== old) closePreview();
  state.filterVersion = old;
  if (old) {
    state.historySelections ??= {};
    if (experiment) state.historySelections[old] = experiment;
  } else selectExperiment(experiment ?? (state.syncTab?.old ? '' : state.syncTab?.exp || ''));
  await show('Sync', true, true);
  return workspace === state && workspaceBody.classList.contains('syncing');
}
async function previewDocument(n, path, compare = false) {
  const experiment = path.startsWith('outputs/') ? path.split('/')[1] : undefined;
  const workspace = state;
  const scopeDoc = {id:workspace.id, version:String(n), path, ...(compare ? {action:'compare'} : {})};
  if (!experiment && await nativeFirst(scopeDoc, () => state === workspace)) return;
  if (state !== workspace || !(await openSyncReader(n, experiment))) return;
  if (experiment) {
    const owner = state;
    const scope = {id: owner.id, experiment};
    const packet = await call('published_files', {...scope, ...(state.filterVersion ? {version: String(n)} : {})});
    const fresh = () => owner === state && workspaceBody.classList.contains('syncing');
    if (!fresh()) return;
    const file = packet.files.find((f) => f.path === path.slice('outputs/'.length));
    if (!file) throw Error('未找到此成果。');
    await previewOutput({...scope, listing: packet.listing, path: file.path}, file, fresh);
    return;
  }
  const title = docTitles[path] ? '主线 ' + n + ' · ' + docTitles[path] : path.split('/').pop();
  if (activatePreview(scopeDoc)) return;
  const item = openPreview(compare ? title + ' · 对照' : title, scopeDoc);
  item.nativeScope = scopeDoc;
  try {
    const bytes = from64(await readDoc(n, path));
    if (!item.current()) return;
    if (compare && n > 1) {
      const previous = decodeDoc(await readDoc(n - 1, 'mainline.md'));
      if (item.current())
        await renderFile(
          item,
          'comparison.md',
          '# ' +
            title +
            '\n\n' +
            new TextDecoder().decode(bytes) +
            '\n\n---\n\n# 上一版主干（主线 ' +
            (n - 1) +
            '）\n\n' +
            previous,
        );
    } else await renderFile(item, path, bytes);
  } catch (e) {
    if (item.current()) item.body.replaceChildren(node('p', e.message || '暂不支持此格式。', 'error'));
  }
}
async function evidencePages(experiment, version) {
  const owner = state,
    pages = {};
  let remaining = 12 * 1024 * 1024;
  for (const path of owner.history?.leaves?.[experiment]?.evidence || []) {
    if (extOf(path) !== 'pdf' || owner !== state) continue;
    try {
      const data = (await lineCall('read', { version, path, action: 'bound' })).data;
      const images = await pdfPages(data);
      const size = JSON.stringify(images).length + path.length + 8;
      if (size <= remaining) {
        pages[path] = images;
        remaining -= size;
      }
    } catch {
      // The draft lists missing or oversized sources as unavailable.
    }
  }
  return Object.keys(pages).length ? JSON.stringify(pages) : undefined;
}
async function scaledEvidence(bytes: Uint8Array) {
  const image = await createImageBitmap(new Blob([new Uint8Array(bytes)]));
  try {
    const canvas = node('canvas');
    for (let scale = Math.min(1, 4096 / Math.max(image.width, image.height)); scale > 0; scale *= .75) {
      canvas.width = Math.max(1, Math.floor(image.width * scale));
      canvas.height = Math.max(1, Math.floor(image.height * scale));
      const context = canvas.getContext('2d');
      context.imageSmoothingQuality = 'high';
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const data = canvas.toDataURL('image/png').split(',')[1];
      if (data && data.length <= 8 << 20) return data;
      if (canvas.width === 1 && canvas.height === 1) break;
    }
    throw Error('图片缩放失败。');
  } finally { image.close(); }
}
async function citeResult(scope, binding) {
  const owner = state;
  const n = Number(scope.experiment.split('-')[1]);
  const path = await resultPicker(n, '', true);
  if (!path || owner !== state || !(await ask('引用到「' + scope.note + '」？', path))) return;
  const guardWorkspace = () => {
    if (owner !== state) throw Error('工作区已切换，停止后续引用。');
  };
  guardWorkspace();
  const ext = extOf(path);
  const visual = ['pdf','jpg','jpeg','png','webp'].includes(ext);
  const source = {version:String(n),path,action:'cite'};
  const first = await lineCall('read',{...source,...(visual ? {offset:0} : {textInfo:true})});
  guardWorkspace();
  if (!first.revision) throw Error('无法核验文件版本，请刷新。');
  async function send(extra = {}) {
    guardWorkspace();
    const result = await call('chat_cite',{...scope,binding,path,expectedRevision:first.revision,...extra});
    guardWorkspace();
    await chatResult(result,scope,binding);
  }
  if (!visual) {
    const length = first.characters;
    if (!Number.isSafeInteger(length) || !length) throw Error('请选择非空文本。');
    const form = node('form'), start = input('开始字符','1'), end = input('结束字符',String(length));
    const cancel = node('button','取消'), ok = node('button','引用','accent');
    for (const field of [start,end]) {
      field.type = 'number'; field.required = true; field.min = '1'; field.max = String(length);
    }
    cancel.type = 'button';
    cancel.onclick = () => form.closest('dialog').close();
    ok.value = 'ok';
    form.method = 'dialog';
    form.append(node('h3','引用文本选区'),node('p','共 '+length+' 个字符。默认全文，超过 120000 个字符会分批交付。'),
      node('label','开始字符'),start,node('label','结束字符'),end,row(cancel,ok));
    if (!await showForm(form,'引用文本选区')) return;
    const last = Number(end.value);
    if (!Number.isSafeInteger(last) || !Number.isSafeInteger(Number(start.value)) || last < Number(start.value)) throw Error('选区无效。');
    for (let pos = Number(start.value)-1; pos < last; pos += 120000)
      await send({start:pos,end:Math.min(last,pos+120000)});
    return;
  }
  if (ext !== 'pdf' && first.size <= 6 << 20) return send();
  if (first.size > 24 << 20 && !(await ask('分段载入原文件？',Math.ceil(first.size/1048576)+' MiB，将在本机解码。'))) return;
  const data = new Uint8Array(first.size);
  let part = first;
  for (let offset = 0; offset < data.length;) {
    guardWorkspace();
    if (offset) part = await lineCall('read',{...source,offset,sourceStamp:first.sourceStamp});
    if (part.size !== first.size || part.sourceStamp !== first.sourceStamp || !part.data) throw Error('引用文件已变化。');
    const bytes = from64(part.data);
    data.set(bytes,offset);
    offset += bytes.length;
  }
  guardWorkspace();
  if (ext !== 'pdf') return send({resized:await scaledEvidence(data)});
  await pdfPages(data,async total=>{
    const form=node('form'), selection=input('页码或范围','1-'+total);
    const cancel=node('button','取消'),ok=node('button','引用','accent');
    cancel.type='button';cancel.onclick=()=>form.closest('dialog').close();ok.value='ok';
    form.method='dialog';
    form.append(node('h3','选择引用页'),node('p','共 '+total+' 页，多个范围用逗号分隔。长文档会分批交付。'),selection,row(cancel,ok));
    return await showForm(form,'选择引用页')?selection.value:'';
  },(pages,numbers)=>send({images:JSON.stringify(pages),pageNumbers:numbers.map(String)}));
}

export {
  assistInput,
  paintTheory,
  refreshLine,
  conclusionRow,
  citeResult,
  readDoc,
  docTitles,
  lineCall,
  showForm,
  exploreView,
  oldResults,
  inheritExperiment,
};
