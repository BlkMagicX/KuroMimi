import { experimentKey } from '../experimentIdentity';
import {
  views,
  state,
  node,
  input,
  clientName,
  row,
  agy,
  call,
  ask,
  info,
  locked,
  switcher,
  visibleChats,
  invalidatePages,
  show,
  checks,
  selectExperiment,
  icon,
  isPinned,
  content,
  add,
  ordered,
  btn,
  moreButton,
  renamePrompt,
  pinEntry,
} from './panel';
import { participation } from './activity';

// All actions stay scoped to the experiment row. Notes come directly from the user.
const chatName = (name, note) => 'KuroMimi-' + name.replace(/^@mainline-/, '主线') + '-' + note.split('\n')[0].trimEnd();
function noteScope(name) {
  if (name.startsWith('@mainline-')) return { version: Number(name.split('-')[1]) };
  const edition = (state.history?.versions || state.versions || []).find((v) => v.experiments?.includes(name));
  return { experiment: name, version: edition?.version };
}
async function chatPrompt(existing?: string, remove?: string, which = '') {
  const link = existing && !remove && state.history?.leaves?.[existing]?.continuation;
  const owner = state;
  const progress = link?.relation === 'progress' && link.references === true;
  const allowExcerpt = progress || link?.history;
  const previous = link && (allowExcerpt || link.environment !== false) ? (await call('chat_list')).chats.filter(c =>
    c.experiment===link.source && c.edition===link.version && c.state==='ready') : [];
  if (state!==owner) throw Error('工作区已切换。');
  const environment=input('Python 环境',(link?.environment !== false && previous[0]?.environment) || state.environment || 'system');
  const history=node('select');
  history.setAttribute('aria-label',progress ? '引用上游对话' : '引用历史对话');
  history.append(new Option('不引用历史对话',''));
  if (allowExcerpt) for (const [idx,chat] of previous.entries())
    history.append(new Option((idx+1)+' · '+chat.note,chat.binding));
  const dlg = node('dialog', null, 'chat-dialog'),
    form = node('form');
  const theory = existing?.startsWith('@mainline-');
  const title = remove ? '删除对话？' : theory ? '新建主线对话' : existing ? '新建对话' : '新建实验';
  dlg.setAttribute('aria-label', title);
  const name = input('实验名称', existing || ''),
    note = node('textarea'),
    check = input('输入完整对话名');
  note.placeholder='首行为对话标题，后续行填写说明';
  note.rows=2;
  note.setAttribute('aria-label','自定义注释 · 本次要解决的问题');
  for (const el of [name, note, check]) {
    el.autocomplete = 'off';
    el.spellcheck = false;
  }
  const cancel = node('button', '取消'),
    ok = node('button', remove ? '删除' : '创建并打开', remove ? 'accent danger' : 'accent');
  cancel.type = 'button';
  cancel.onclick = () => dlg.close();
  form.append(node('h3', title));
  if (remove) {
    form.append(
      node('p', '将删除统一历史和已绑定的原生对话。离线客户端下次连接时处理。实验文件和运行任务不受影响。'),
      node('strong', remove, 'chat-delete-title'),
      check,
    );
    if (which) check.before(node('small', which));
  } else {
    const fields = node('div', null, 'chat-fields');
    if (!existing) fields.append(name);
    fields.append(note);
    if (link) {
      fields.append(node('small','Python 环境'),environment);
      if (allowExcerpt && previous.length) {
        fields.append(node('small',(progress ? '按需引用上游 ' + link.source : '按需引用主线 '+link.version) + ' 的对话（本机最近 24 条，最多 8000 字）'), history);
        history.onchange=()=>{const selected=previous.find(c=>c.binding===history.value);
          if(selected?.environment) environment.value=selected.environment;};
      }
    }
    if (!existing) views.explore.assistInput(name, 'name', { extra: () => ({ note: note.value }) });
    views.explore.assistInput(
      note,
      'note',
      existing ? noteScope(existing) : { extra: () => ({ experiment: name.value }) },
    );
    form.append(fields);
    if (theory)
      form.append(node('p', '用于梳理思路、数学推导和建立直觉。可规划实验并预置对话任务，运行实验请前往实验对话。'));
  }
  const update = () => {
    ok.disabled = remove ? check.value !== remove : !name.value.trim() || (!!existing && !note.value.trim());
  };
  form.oninput = update;
  update();
  form.append(row(cancel, ok));
  dlg.append(form);
  document.querySelector('main').append(dlg);
  dlg.showModal();
  (remove ? check : existing ? note : name).focus();
  return new Promise<{ experiment: string; note: string; environment?:string; historyBinding?:string }>((done) => {
    form.onsubmit = (e) => {
      e.preventDefault();
      if (!ok.disabled) dlg.close('ok');
    };
    dlg.onclose = () => {
      dlg.remove();
      done(dlg.returnValue === 'ok' ? { experiment: name.value.trim(), note: note.value.trim(),
        ...(link?{environment:environment.value.trim() || 'system'}:{}),
        ...(allowExcerpt && history.value?{historyBinding:history.value}:{}) } : null);
    };
  });
}
// Request the silent desktop binding path on both Antigravity surfaces.
const chatSurface = () => (agy ? { surface: 'global' } : {});
async function chatCommit(action, scope, extra) {
  const {historyBinding, environment, ...identity} = scope;
  const receipt = await call('chat_prepare', { ...identity, ...extra, action,
    ...(environment?{environment}:{}), ...(historyBinding?{historyBinding}:{}) });
  const confirm = chatName(scope.experiment, scope.note);
  if (receipt.title !== confirm) throw Error('名称不一致，请重新打开实验。');
  return call('chat_confirm', { ...identity, ticket: receipt.ticket, confirm, ...chatSurface() });
}
async function chatResult(result, scope, binding?: string) {
  if (result.unavailable) {
    if (!binding) return;
    const action = result.nativeArchived ? 'restore' : result.workspaceChanged ? 'repair' : 'rebuild';
    const confirmed = action === 'restore'
      ? await ask('在 Codex 中恢复已归档的原对话？',
          result.workspaceChanged ? '同时恢复绑定的工作目录，保留原对话和历史。' : '保留原对话和历史。')
      : action === 'repair'
        ? await ask('恢复原对话的工作目录？', '保留原对话和历史，将工作目录恢复到此对话绑定的位置。')
        : await ask('原生对话无法打开，重新建立映射？',
            '保留统一私人历史。若对话已归档，也可以先在宿主中恢复。');
    if (!confirmed) return;
    result = await chatCommit(action, scope, { binding });
    if(result.unavailable) return refreshChats(true);
  }
  if (result.mismatch) {
    if (!binding) throw Error('对话名称异常，请重新打开此对话核对。');
    if (await ask('恢复原对话名称？', clientName + ' 中的名称已变化。仅恢复为「' + result.title + '」。')) {
      result = await chatCommit('restore', scope, { binding });
      if (result.unavailable) return refreshChats(true);
      if (result.mismatch) throw Error('暂时无法恢复名称。');
    } else return;
  }
  if (result.cited && result.deferred) {
    info('已为「' + scope.note + '」暂存引用，等待交付。');
    return;
  }
  if (agy) {
    if (result.cited) {
      const name = result.path?.split('/').pop() || result.path || '成果';
      info('已引用 ' + name + '，将在主线对话下一轮自动注入（只读证据）。');
      void AgyHost.citeEvidence(result, name);
      return;
    }
    if (result.serviceCreated === false && result.binding) {
      const message =
        result.desktopStatus === 'failed'
          ? '创建失败，请重新打开这条对话重试。'
          : result.desktopStatus === 'creating'
            ? '正在绑定，稍后重新打开即可。'
            : '请在 Antigravity 的 Sidecars 中启用「KuroMimi · 全页对话」，再打开这条对话。';
      info(message, true);
      return;
    }
    if (result.conversationId) {
      if (!binding) await refreshChats(true);
      const jumped = await AgyHost.openConversation(result.conversationId);
      if (jumped) {
        info('');
      } else {
        const fullTitle = result.title || chatName(scope.experiment, scope.note);
        await AgyHost.copyText(fullTitle).catch(() => {});
        const shortcut = /Mac|iPhone|iPad/i.test(navigator.platform || '') ? '⌘K' : 'Ctrl+K';
        info('已定位「' + fullTitle + '」（已复制名称，按 ' + shortcut + ' 粘贴或在左侧栏点击即可进入对话）。');
      }
    } else if (result.opened === false) {
      info('对话已保留，请稍后重新打开。', true);
    }
    return;
  }
  if (result.opened === false) info('对话已保留，请检查 Codex 桌面端后重新打开。', true);
  else if (result.indexed === false) info('对话已创建。当前 Codex 未将空对话列入项目，首次发言后再查看侧栏。');
}
// Recheck only local thread metadata when returning from the Codex sidebar.
// Never repaint an unchanged list or replace a different workspace's view.
let checkingChats = null;
async function refreshChats(force = false) {
  if (
    document.querySelector('nav [data-page="Explore"].active') &&
    typeof globalThis.__kuromimiRefreshWorkbench === 'function'
  ) {
    if (
      !force &&
      (locked ||
        checkingChats ||
        switcher.open ||
        document.querySelector('dialog[open],.exp-actions:popover-open') ||
        document.hidden)
    )
      return;
    const req = globalThis.__kuromimiRefreshWorkbench();
    checkingChats = req;
    try {
      await req;
    } finally {
      if (checkingChats === req) checkingChats = null;
    }
    return;
  }
  const view = visibleChats,
    current = state;
  const active = () =>
    view &&
    view === visibleChats &&
    state === current &&
    document.querySelector('nav [data-page="Explore"].active') &&
    !document.hidden;
  if (
    !active() ||
    (!force && (locked || checkingChats || switcher.open || document.querySelector('.exp-actions:popover-open')))
  )
    return;
  const request = call('chat_list');
  checkingChats = request;
  try {
    const { chats, pins } = await request;
    if (!active() || checkingChats !== request || (!force && locked) || !Array.isArray(chats)) return;
    if (
      JSON.stringify(view.chats) !== JSON.stringify(chats) ||
      JSON.stringify(state.pins) !== JSON.stringify(pins)
    ) {
      invalidatePages();
      state.pins = pins;
      if (view.theory) views.explore.paintTheory(chats);
      else await show('Explore');
    }
  } catch (error) {
    if (force) throw error;
  } finally {
    if (checkingChats === request) checkingChats = null;
  }
}

async function createChat(existing?: string) {
  const scope = await chatPrompt(existing);
  if (!scope) return;
  if(!existing)scope.experiment=experimentKey(scope.experiment,state.history?.versions);
  let result;
  try {
    if (!existing && !scope.note) {
      await call('create_experiment', {experiment:scope.experiment});
      checks.delete(state);
      selectExperiment(scope.experiment);
      await show('Explore');
      return;
    }
    result = await chatCommit(existing ? 'add' : 'new', scope, { environment: state.environment });
  } catch (error) {
    if (!existing?.startsWith('@mainline-')) await show('Explore');
    throw error;
  }
  if (!existing) checks.delete(state);
  if (existing?.startsWith('@mainline-')) await refreshChats(true);
  else {
    selectExperiment(scope.experiment);
    await show('Explore');
  }
  await chatResult(result, scope);
}
// Use one state change for pointer, keyboard and sibling collapse. CSS handles
// reversal in flight, and inert keeps collapsed actions out of the tab order.
function foldExperiment(toggle, on) {
  const fold = document.getElementById(toggle.getAttribute('aria-controls'));
  if (!on && fold.contains(document.activeElement)) toggle.focus({ preventScroll: true });
  toggle.setAttribute('aria-expanded', String(on));
  fold.inert = !on;
}
let disclosureId = 0;
function disclosureFold(toggle, detail, expanded) {
  const fold = node('div', null, 'chat-fold');
  fold.id = 'disclosure-' + ++disclosureId;
  fold.append(detail);
  fold.inert = !expanded;
  toggle.setAttribute('aria-controls', fold.id);
  toggle.setAttribute('aria-expanded', String(expanded));
  return fold;
}
function experimentDisclosure(name, expanded, label) {
  const toggle = node('button', null, 'exp-toggle');
  toggle.title = name + ' · ' + label;
  toggle.append(icon('down'), icon('folder'), node('span', state.history?.leaves?.[name]?.displayName || name));
  if (isPinned('experiment', name)) toggle.append(icon('pin'));
  const detail = node('div', null, 'chat-list'),
    fold = disclosureFold(toggle, detail, expanded);
  const line = row(toggle);
  line.className = 'line experiment';
  return { line, toggle, detail, fold };
}
function experimentRow(name, chats, expanded) {
  const { line, toggle, detail, fold } = experimentDisclosure(
    name,
    expanded,
    state.shared ? '查看结论' : '管理对话',
  );
  if (chats.length) toggle.append(node('small', chats.length + ' 条对话'));
  toggle.onclick = () => {
    if (locked) return;
    const on = fold.inert;
    const previous = content.querySelector('.exp-toggle[aria-expanded=true]');
    if (previous && previous !== toggle) foldExperiment(previous, false);
    foldExperiment(toggle, on);
    selectExperiment(on ? name : '');
    if (on) {
      void participation.visit('e:' + name);
      refreshChats();
    }
  };
  // Restoring an archive can make identically named chats visible together.
  // Bind actions to the immutable ID. The relative label is display-only.
  if (state.id) detail.append(views.explore.conclusionRow(name));
  if (!state.shared) chatRows(detail, name, chats);
  if (state.id) line.append(participation.group('e:' + name));
  add(line, fold);
  return line;
}
function chatRows(detail, name, chats) {
  const counts = new Map(),
    seen = new Map();
  for (const { note } of chats) counts.set(note, (counts.get(note) || 0) + 1);
  for (const { note, binding, environment, state: status, title: original } of ordered(
    chats,
    'chat',
    (x) => x.binding,
  )) {
    const scope = { experiment: name, note },
      title = original || chatName(name, note);
    const rank = (seen.get(note) || 0) + 1;
    seen.set(note, rank);
    const which =
      counts.get(note) > 1
        ? rank === 1
          ? '最新'
          : '较早' + (counts.get(note) > 2 ? ' · ' + (rank - 1) : '')
        : '';
    const label = which ? title + '（' + which + '）' : title;
    const open = btn('', async () => {
      const result = await call('chat_open', { ...scope, binding, ...chatSurface() });
      await chatResult(result, scope, binding);
    });
    // The parent already names the experiment. Keep the canonical title for identity and confirmation.
    open.append(node('span', note));
    if (which) open.append(node('small', which));
    open.setAttribute('aria-label', '打开对话 ' + label);
    open.title = label + ' · ' + environment;
    if (status === 'pending') open.append(node('small', agy ? '待绑定' : '核对'));
    if (isPinned('chat', binding)) open.append(icon('pin'));
    const del = moreButton('管理对话 ' + label, (entry) => {
      entry('重命名', 'pencil', async () => {
        const target = await renamePrompt(
          '重命名对话',
          note,
          '只修改自定义注释，' + clientName + ' 中的对话名称会同步更新。',
          '重命名',
          noteScope(name),
        );
        if (!target) return;
        const result = await chatCommit('rename', scope, { binding, target });
        if (result.renamed) await refreshChats(true);
        else await chatResult(result, scope, binding);
      });
      pinEntry(entry, name, binding);
      if (name.startsWith('@mainline-'))
        entry('引用实验成果', 'file', () => views.explore.citeResult(scope, binding));
      entry('归档对话', 'archive', async () => {
        if (
          !(await ask('归档「' + note + '」？', '可在 ' + clientName + ' 的已归档对话中恢复。实验文件不受影响。'))
        )
          return;
        const result = await chatCommit('archive', scope, { binding });
        if (result.archived) await refreshChats(true);
        else await chatResult(result, scope, binding);
      });
      entry('删除对话', 'trash', async () => {
        if (!(await chatPrompt(name, title, which))) return;
        const result = await chatCommit('delete', scope, { binding });
        if (result.deleted) await refreshChats(true);
        else await chatResult(result, scope, binding);
      }).className = 'permanent';
    });
    const entry = row(open, del);
    entry.className = 'chat-entry';
    detail.append(entry);
  }
  detail.append(btn('新建对话', () => createChat(name), false, 'plus'));
}

export {
  foldExperiment,
  experimentDisclosure,
  disclosureFold,
  chatRows,
  chatCommit,
  chatResult,
  chatPrompt,
  chatSurface,
  noteScope,
  chatName,
  createChat,
  experimentRow,
};
