import { ContextBudget } from './ContextBudget';
import { displayExperiment, relatives } from './experimentIdentity';
import { readDocument, uploadPublication } from './publicationUpload';
import { MainlineAttachments } from './MainlineAttachments';
import { chooseFiles, controlIcon, showActions } from './controls';
import { useFocus } from './focus';
import { onCleanup, createEffect, on, createSignal, createMemo, createComputed } from 'solid-js';
import { recentFirst } from './treeLayout';
import { AgentFill } from './AgentFill';
import {
  ChatItem,
  DocKey,
  ExploreState,
  HostBridge,
  PinsState,
  SelectedNode,
  VERDICT_META,
  VERDICT_ORDER,
  Verdict,
  normalizeLeaf,
} from './types';
export interface NodeInspectorProps {
  bridge: HostBridge;
  data: ExploreState;
  chats: ChatItem[];
  pins: PinsState;
  running: string[];
  selected: SelectedNode;
  onSelect: (node: SelectedNode) => void;
  onReload: (silent?: boolean) => Promise<void>;
  onPatchExploreState: (updater: (prev: ExploreState) => ExploreState) => void;
  onOpenEvolution: (mode: 'publish' | 'baseline') => void;
}
function evidenceLabels(paths: string[]) {
  const files = paths.map(path => ({path, name: path.split('/').pop() || path}));
  const seen = new Set<string>(), duplicates = new Set<string>();
  for (const {name} of files) {
    if (seen.has(name)) duplicates.add(name);
    seen.add(name);
  }
  return files.map(({path, name}) => ({
    path,
    label: duplicates.has(name) ? path.replace(/^outputs\//, '') : name,
  }));
}

function InlinePreview(props: {
  bridge: HostBridge;
  version: number;
  path: string;
  text?: string;
  updated?: string;
  locator?: string;
}) {
  const ref = {
    current: null as HTMLDivElement | null,
  };
  createEffect(
    on(
      [() => props.bridge, () => props.version, () => props.path, () => props.text, () => props.updated, () => props.locator],
      () => {
        if (ref.current)
          onCleanup(props.bridge.mountInlinePreview(ref.current, props.version, props.path, props.text, props.locator));
      },
    ),
  );
  return (
    <div
      ref={(el) => {
        ref.current = el;
      }}
      class="km-inline-preview"
    />
  );
}
function ParticipantAnchor(props: { bridge: HostBridge; subject: string }) {
  const ref = {
    current: null as HTMLSpanElement | null,
  };
  createEffect(
    on([() => props.bridge, () => props.subject], () => {
      props.bridge.mountParticipantGroup(ref.current, props.subject);
    }),
  );
  return (
    <span
      ref={(el) => {
        ref.current = el;
      }}
      class="km-participant-slot"
    />
  );
}
function ChatListSection({
  bridge,
  scopeKey,
  frozen,
  pruned,
  edition,
  theory,
  chats,
  pins,
  readOnlyShared,
  onReload,
}: {
  bridge: HostBridge;
  scopeKey: string;
  frozen?: boolean;
  pruned?: boolean;
  edition: number;
  theory: boolean;
  chats: ChatItem[];
  pins: PinsState;
  readOnlyShared: boolean;
  onReload: (silent?: boolean) => Promise<void>;
}) {
  const focus = useFocus();
  const [menuBinding, setMenuBinding] = createSignal<string | null>(null);
  if (readOnlyShared) return null;
  const open = async (chat: ChatItem) => {
    if (pruned) throw Error('实验已剪枝，恢复实验后可继续对话。');
    await bridge.openChat(chat);
  };
  const pinnedSet = new Set(pins?.chat || []);
  const scopedChats = chats
    .filter((c) => c.experiment === scopeKey && (c.edition == null || c.edition === edition))
    .sort((a, b) => {
      const pa = pinnedSet.has(a.binding) ? 0 : 1;
      const pb = pinnedSet.has(b.binding) ? 0 : 1;
      return pa - pb;
    });
  const noteCounts = new Map<string, number>();
  for (const c of scopedChats) noteCounts.set(c.note, (noteCounts.get(c.note) || 0) + 1);
  const noteSeen = new Map<string, number>();
  return (
    <div class="km-inspector-block">
      <div class="km-block-head">
        <strong>{theory ? '主线对话' : '实验对话'}</strong>
        {!frozen && !pruned && (
          <button
            type="button"
            class="km-btn-subtle"
            onClick={() =>
              bridge.guard(async () => {
                await bridge.createChatFor(scopeKey);
                await onReload(true);
              })
            }
          >
            + 新建对话
          </button>
        )}
      </div>
      {scopedChats.length > 0 && (
        <div class="km-chat-items">
          {scopedChats.map((chat) => {
            const rank = (noteSeen.get(chat.note) || 0) + 1;
            noteSeen.set(chat.note, rank);
            const dupTag =
              (noteCounts.get(chat.note) || 0) > 1
                ? rank === 1
                  ? '最新'
                  : `较早${(noteCounts.get(chat.note) || 0) > 2 ? ' · ' + (rank - 1) : ''}`
                : '';
            const isPinned = pinnedSet.has(chat.binding);
            const menuOpen = () => menuBinding() === chat.binding;
            return (
              <div class="km-chat-row" classList={{ 'is-focused': focus.dialog()?.id === chat.binding }}>
                <button
                  type="button"
                  class="km-chat-jump"
                  title="查看已交付上下文 · 双击打开对话"
                  aria-pressed={focus.dialog()?.id === chat.binding && !focus.dialog()?.agent}
                  onClick={(e) => {
                    if (e.detail < 2) focus.select(chat.binding);
                  }}
                  onDblClick={() =>
                    bridge.guard(async () => {
                      await open(chat);
                      if (chat.state === 'archived') await onReload(true);
                    })
                  }
                >
                  <span class="km-chat-note">{chat.note}</span>
                  {dupTag && <small>{dupTag}</small>}
                  {chat.state === 'pending' && <small>{bridge.agy ? '待绑定' : '核对'}</small>}
                  {isPinned && (
                    <span class="km-pin-tag" title="已置顶">
                      📌
                    </span>
                  )}
                  {chat.state === 'archived' && <small>已归档</small>}
                </button>
                {Object.keys(chat.agents ?? {}).map((agent) => (
                  <button
                    type="button"
                    class="km-icon-btn km-agent-ref"
                    aria-pressed={focus.dialog()?.id === chat.binding && focus.dialog()?.agent === agent}
                    title={agent === 'codex' ? 'Codex 当前对话引用' : 'Antigravity 当前对话引用'}
                    onClick={() => focus.select(chat.binding, agent)}
                  >
                    {agent === 'codex' ? '◉' : '✦'}
                  </button>
                ))}
                <button
                  type="button"
                  class="km-icon-btn"
                  title={chat.state === 'archived' ? '恢复对话' : '在 ' + bridge.clientName + ' 中打开'}
                  onClick={() =>
                    bridge.guard(async () => {
                      await open(chat);
                      if (chat.state === 'archived') await onReload(true);
                    })
                  }
                >
                  ↗
                </button>
                <div class="km-inline-menu-wrap">
                  <button
                    type="button"
                    class="km-icon-btn"
                    aria-label="管理对话"
                    onClick={() => setMenuBinding(menuOpen() ? null : chat.binding)}
                  >
                    {controlIcon('more')}
                  </button>
                  {menuOpen() && (
                    <div class="menu exp-actions" ref={el => queueMicrotask(() => {
                    if (el.isConnected) showActions(el.previousElementSibling as HTMLElement, el, () => { if (el.isConnected) setMenuBinding(null); });
                  })}>
                      {theory && (
                        <button
                          type="button"
                          onClick={() => {
                            setMenuBinding(null);
                            bridge.guard(() => bridge.citeInTheoryChat(chat));
                          }}
                        >
                          {controlIcon('attach')} 引用实验成果
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setMenuBinding(null);
                          bridge.guard(async () => {
                            await bridge.renameChat(chat);
                            await onReload(true);
                          });
                        }}
                      >
                        重命名注释
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setMenuBinding(null);
                          bridge.guard(async () => {
                            await bridge.togglePin(scopeKey, chat.binding);
                            await onReload(true);
                          });
                        }}
                      >
                        {isPinned ? '取消置顶' : '置顶对话'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setMenuBinding(null);
                          bridge.guard(async () => {
                            if (chat.state === 'archived') await open(chat);
                            else await bridge.archiveChat(chat);
                            await onReload(true);
                          });
                        }}
                      >
                        {chat.state === 'archived' ? '恢复对话' : '归档对话'}
                      </button>
                      <button
                        type="button"
                        class="is-danger"
                        onClick={() => {
                          setMenuBinding(null);
                          bridge.guard(async () => {
                            await bridge.deleteChat(chat);
                            await onReload(true);
                          });
                        }}
                      >
                        删除对话
                      </button>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
export function NodeInspector(props: NodeInspectorProps) {
  const hostState = props.bridge.getState();
  const isShared = Boolean(hostState.shared);
  const canEditMainline = createMemo(() => Boolean(props.data.allowed) && !isShared);
  const canEditLeaf = createMemo(
    () =>
      !isShared &&
      (props.data.role === 'full' ||
        props.data.role === 'experiment' ||
        (!props.data.role && !props.data.versions.length)),
  );
  const head = createMemo(() => props.data.versions.length);

  // Goal editing state
  const [goalDraft, setGoalDraft] = createSignal(props.data.goal || '');
  const [editingGoal, setEditingGoal] = createSignal(false);

  // Mainline doc state
  const [editingSummary, setEditingSummary] = createSignal(false);
  const [summaryDraft, setSummaryDraft] = createSignal('');
  const [mainlineMenuOpen, setMainlineMenuOpen] = createSignal(false);

  // Leaf inspector state
  const [editingPurpose, setEditingPurpose] = createSignal(false);
  const [purposeDraft, setPurposeDraft] = createSignal('');
  const [editingConc, setEditingConc] = createSignal(false);
  const [concDraft, setConcDraft] = createSignal('');
  const [concOrig, setConcOrig] = createSignal('');
  const [concRev, setConcRev] = createSignal('');
  const [concBusy, setConcBusy] = createSignal(false);
  const [confirmClear, setConfirmClear] = createSignal(false);
  const rawPath = (path:string) => path.split('/').slice(2).some(p=>p.toLowerCase()==='raw');
  const [concError, setConcError] = createSignal('');
  const concFileRef = {
    current: null as HTMLInputElement | null,
  };
  const [leafMenuOpen, setLeafMenuOpen] = createSignal(false);
  const [summarizing, setSummarizing] = createSignal<Set<string>>(new Set());
  // Keep the budget expanded when a new overview or a summary remounts the inspector.
  const [budgetOpen, setBudgetOpen] = createSignal(false);
  const toggleBudget = () => setBudgetOpen(value => !value);
  const [flash, setFlash] = createSignal('');
  const scope = createMemo(() =>
    props.selected.kind === 'leaf'
      ? `e:${props.selected.version}:${props.selected.experiment}`
      : props.selected.kind === 'mainline'
        ? `v:${props.selected.version}:${props.selected.doc || 'mainline.md'}`
        : 'goal',
  );
  const activeScope = {
    current: scope(),
  };
  createComputed(() => {
    activeScope.current = scope();
  });
  const [extra, setExtra] = createSignal<{
    scope: string;
    path: string;
    locator?:string;
  } | null>(null);
  const focus = useFocus();
  createEffect(() => {
    const pick = focus.preview(),
      node = props.selected;
    if (pick && node.kind === 'leaf' && node.experiment === pick.name) {
      setExtra({ scope: scope(), path: pick.path });
      queueMicrotask(() =>
        document
          .querySelector('.km-inspector-pane .km-chip-open[aria-expanded=true]')
          ?.scrollIntoView({ block: 'nearest' }),
      );
    }
  });
  createEffect(() => {
    const item = extra(), node = props.selected;
    if (node.kind === 'leaf' && item?.scope === scope() &&
        !props.data.leaves[node.experiment]?.evidence?.includes(item.path)) {
      setExtra(null);
      if (focus.preview()?.path === item.path) focus.show(undefined);
    }
  });
  const preview = createMemo(() => (extra()?.scope === scope() ? extra()!.path : ''));
  const togglePreview = (path: string, locator?:string) => {
    if (locator)queueMicrotask(()=>document.querySelector('.km-inspector .km-chip-open[aria-expanded=true]')?.scrollIntoView({block:'center'}));
    setExtra(
      preview() === path && extra()?.locator===locator
        ? null
        : {
            scope: scope(),
            path, locator,
          },
    );
  };
  createEffect(
    on([() => props.data.goal, () => props.selected.kind], () => {
      setGoalDraft(props.data.goal || '');
      setEditingGoal(false);
    }),
  );
  createEffect(
    on(
      [
        () => props.selected.kind,
        () => (props.selected.kind === 'mainline' ? props.selected.version : ''),
        () => (props.selected.kind === 'leaf' ? props.selected.experiment : ''),
      ],
      () => {
        setMainlineMenuOpen(false);
        setLeafMenuOpen(false);
        setFlash('');
        if (props.selected.kind === 'mainline') {
          const v = props.data.versions[props.selected.version - 1];
          setEditingSummary(false);
          setSummaryDraft(v?.summary || '');
          if (props.selected.version > 0) props.bridge.visitSubject(`v:${props.selected.version}`);
        } else if (props.selected.kind === 'leaf') {
          const meta = normalizeLeaf(props.data.leaves?.[props.selected.experiment]);
          setEditingPurpose(false);
          setPurposeDraft(meta.hypothesis || '');
          setEditingConc(false);
          setConcError('');
          props.bridge.selectExperiment(props.selected.version === head() ? props.selected.experiment : '');
          props.bridge.visitSubject(`e:${props.selected.experiment}`);
        }
      },
    ),
  );
  const inspector = () => {
    const { data, selected, running, chats, pins } = props;
    // ==================== 1. GOAL INSPECTOR ====================
    if (selected.kind === 'goal') {
      const counts: Record<Verdict, number> = {
        anomaly: 0,
        support: 0,
        refute: 0,
        active: 0,
        pruned: 0,
      };
      const included: Array<{
        exp: string;
        ver: number;
      }> = [];
      for (const version of data.versions.length ? data.versions : [null]) {
        const source = !version || version.version === head() ? data : version;
        const archived = new Set(source.archived || []);
        for (const exp of recentFirst(data, source.experiments || [])) {
          if (archived.has(exp)) continue;
          const leaf = normalizeLeaf(data.leaves?.[exp]);
          counts[leaf.verdict]++;
          if (leaf.included)
            included.push({
              exp,
              ver: version?.version ?? 0,
            });
        }
      }
      const saveGoal = async () => {
        await props.bridge.guard(async () => {
          const res = await props.bridge.call('explore_goal_save', {
            id: hostState.id,
            goal: goalDraft().trim(),
          });
          props.onPatchExploreState((prev) => ({
            ...prev,
            goal: res.goal,
            revision: res.revision,
          }));
          setEditingGoal(false);
          props.bridge.info('研究目标已保存。');
        });
      };
      return (
        <aside class="km-inspector" aria-label="研究目标检查器">
          <header class="km-inspector-header">
            <h3>研究目标</h3>
            {canEditMainline() && !editingGoal() && (
              <button
                type="button"
                class="km-btn-subtle"
                onClick={() => {
                  setGoalDraft(data.goal || '');
                  setEditingGoal(true);
                }}
              >
                {data.goal?.trim() ? '编辑' : '+ 填写'}
              </button>
            )}
          </header>

          {(editingGoal() || Boolean(data.goal?.trim())) && (
            <div class="km-inspector-block">
              {editingGoal() ? (
                <div class="km-inline-editor">
                  <AgentFill bridge={props.bridge} field="goal" version={head()}>
                    <textarea
                      rows={3}

                      value={goalDraft()}
                      placeholder="输入研究目标"
                      onInput={(e) => setGoalDraft((e.currentTarget as HTMLTextAreaElement).value)}
                    />
                  </AgentFill>
                  <div class="km-editor-actions">
                    <small>{Array.from(goalDraft()).length} 字符</small>
                    <button type="button" onClick={() => setEditingGoal(false)}>
                      取消
                    </button>
                    <button type="button" class="accent" onClick={saveGoal}>
                      保存
                    </button>
                  </div>
                </div>
              ) : (
                <p class="km-goal-statement">{data.goal?.trim()}</p>
              )}
            </div>
          )}

          <div class="km-inspector-block">
            <strong>实验概览</strong>
            <div class="km-stat-grid">
              <div class="km-stat-card">
                <small>主线版本</small>
                <strong>{head() || '未建'}</strong>
              </div>
              <div class="km-stat-card verdict-support">
                <small>证明</small>
                <strong>{counts.support}</strong>
              </div>
              <div class="km-stat-card">
                <small>证伪</small>
                <strong>{counts.refute}</strong>
              </div>
              <div class="km-stat-card">
                <small>反常</small>
                <strong>{counts.anomaly}</strong>
              </div>
              <div class="km-stat-card">
                <small>探索中</small>
                <strong>{counts.active}</strong>
              </div>
              <div class="km-stat-card">
                <small>剪枝</small>
                <strong>{counts.pruned}</strong>
              </div>
            </div>
          </div>

          {included.length > 0 && (
            <div class="km-inspector-block">
              <strong>已纳入上下文 · {included.length}</strong>
              <div class="km-chip-list">
                {included.map((item) => (
                  <button
                    type="button"
                    class={`km-evidence-chip verdict-${data.leaves[item.exp].verdict}`}
                    onClick={() =>
                      props.onSelect({
                        kind: 'leaf',
                        experiment: item.exp,
                        version: item.ver,
                      })
                    }
                  >
                    {VERDICT_META[data.leaves[item.exp].verdict].label} · {item.exp}{' '}
                    <small>主线 {item.ver}</small>
                  </button>
                ))}
              </div>
            </div>
          )}
        </aside>
      );
    }

    // ==================== 2. MAINLINE INSPECTOR ====================
    if (selected.kind === 'mainline') {
      const version = selected.version;
      const v = data.versions[version - 1];
      if (!v) {
        return (
          <aside class="km-inspector">
            <p class="km-empty-hint">尚未发布主线 1</p>
          </aside>
        );
      }
      const docKey: DocKey =
        selected.doc === 'evolution.md' && (version > 1 || v.evolution)
          ? 'evolution.md'
          : selected.doc === 'baseline.md' && v.baseline
            ? 'baseline.md'
            : 'mainline.md';
      let importPicker!: HTMLInputElement;
      const reimport = (file?: File) => {
        if (!file) return;
        const { bridge } = props;
        const { revision } = data;
        const id = hostState.id;
        const current = () => importPicker.isConnected && bridge.getState() === hostState &&
          hostState.id === id && props.data.revision === revision && version === head() && canEditMainline();
        void bridge.guard(async () => {
          if (!/\.(md|markdown|tex|txt)$/i.test(file.name)) throw Error('请选择 Markdown、LaTeX 或纯文本文件。');
          const text = await readDocument(file).catch(error => {
            if (error instanceof TypeError) throw Error('请使用 UTF-8 编码。');
            throw error;
          });
          if (!text.trim() || text.includes('\0')) throw Error('请选择非空的 UTF-8 文档。');
          const upload = await uploadPublication(new Blob([text]), content => {
            if (!current()) throw Error('主线已变化，请重新选择文件。');
            return bridge.call('explore_prepare', { id, action: 'upload', content });
          });
          if (!current()) throw Error('主线已变化，请重新选择文件。');
          const receipt = await bridge.call('explore_prepare', {
            id, action: 'revise',
            content: JSON.stringify({ version, revision, files: { [docKey]: upload }, draftTickets: [] }),
          });
          if (!current()) {
            if (bridge.getState() === hostState && hostState.id === id)
              await bridge.call('explore_prepare', { id, action: 'cancel', content: receipt.ticket }).catch(() => {});
            throw Error('主线已变化，请重新选择文件。');
          }
          await bridge.call('explore_confirm', { id, ...receipt });
          if (bridge.getState() === hostState && hostState.id === id) await props.onReload(true);
        });
      };
      const setDocKey = (doc: DocKey) => {
        setExtra(null);
        props.onSelect({
          kind: 'mainline',
          version,
          doc,
        });
      };
      const isHead = version === head();
      const backfill = isHead && version === 1 && !v.baseline;
      const saveSummary = async () => {
        await props.bridge.guard(async () => {
          const res = await props.bridge.call('explore_goal_save', {
            id: hostState.id,
            version: String(version),
            summary: summaryDraft().trim(),
          });
          props.onPatchExploreState((prev) => ({
            ...prev,
            revision: res.revision,
            versions: prev.versions.map((item) =>
              item.version === version
                ? {
                    ...item,
                    summary: res.summary,
                  }
                : item,
            ),
          }));
          setEditingSummary(false);
          props.bridge.info('演进摘要已保存。');
        });
      };
      return (
        <aside class="km-inspector" aria-label={`主线 ${version} 检查器`}>
          <header class="km-inspector-header">
            <div class="km-title-group">
              <div class="km-title-line">
                <h3>主线 {version}</h3>
                {isHead ? (
                  <span class="km-badge-pink">当前主线</span>
                ) : (
                  <span class="km-badge-muted">历史只读</span>
                )}
                <small>{v.date}</small>
              </div>
            </div>
            <div class="km-header-actions">
              <ParticipantAnchor bridge={props.bridge} subject={`v:${version}`} />
              {isHead && canEditMainline() && (
                <button
                  type="button"
                  class="accent km-btn-sm"
                  onClick={() => props.onOpenEvolution(backfill ? 'baseline' : 'publish')}
                >
                  {backfill ? '补齐实验底座' : '演进'}
                </button>
              )}
              <div class="km-inline-menu-wrap">
                <button
                  type="button"
                  class="km-icon-btn"
                  aria-label="主线菜单"
                  onClick={() => setMainlineMenuOpen(!mainlineMenuOpen())}
                >
                  {controlIcon('more')}
                </button>
                {mainlineMenuOpen() && (
                  <div class="menu exp-actions" ref={el => queueMicrotask(() => {
                    if (el.isConnected) showActions(el.previousElementSibling as HTMLElement, el, () => { if (el.isConnected) setMainlineMenuOpen(false); });
                  })}>
                    {isHead && canEditMainline() && (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            setMainlineMenuOpen(false);
                            props.bridge.guard(() => props.bridge.editLine('mainline.md'));
                          }}
                        >
                          修改主干
                        </button>
                        {v.baseline && (
                          <button
                            type="button"
                            onClick={() => {
                              setMainlineMenuOpen(false);
                              props.bridge.guard(() => props.bridge.editLine('baseline.md'));
                            }}
                          >
                            修改实验底座
                          </button>
                        )}
                        {(version > 1 || v.evolution) && (
                          <button
                            type="button"
                            onClick={() => {
                              setMainlineMenuOpen(false);
                              props.bridge.guard(() => props.bridge.editLine('evolution.md'));
                            }}
                          >
                            修改演进变量
                          </button>
                        )}
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setMainlineMenuOpen(false);
                        props.bridge.guard(() => props.bridge.showDevice());
                      }}
                    >
                      本机公钥
                    </button>
                    {data.isAdmin && (
                      <button
                        type="button"
                        onClick={() => {
                          setMainlineMenuOpen(false);
                          props.bridge.guard(() => props.bridge.manageAccess());
                        }}
                      >
                        协作权限{data.pendingCount ? ` (${data.pendingCount})` : ''}
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          </header>
          {!isShared && data.contextSchema === 2 && <ContextBudget bridge={props.bridge} chats={props.chats}
            version={version} revision={props.data.revision} expanded={budgetOpen()} toggle={toggleBudget} />}

          {isHead && data.draft && canEditMainline() && (
            <div class="km-draft-banner">
              <span>有待确认的主线草稿</span>
              <button
                type="button"
                class="accent km-btn-sm"
                onClick={() => props.bridge.guard(() => props.bridge.editLine())}
              >
                核对并确认
              </button>
            </div>
          )}

          {/* Evolution Summary */}
          {((isHead && canEditMainline()) || Boolean(v.summary?.trim()) || Boolean(v.basis?.length)) && (
            <div class="km-inspector-block">
              <div class="km-block-head">
                <strong>演进摘要</strong>
                {isHead && canEditMainline() && !editingSummary() && (
                  <button
                    type="button"
                    class="km-btn-subtle"
                    onClick={() => {
                      setSummaryDraft(v.summary || '');
                      setEditingSummary(true);
                    }}
                  >
                    {v.summary?.trim() ? '编辑' : '+ 填写'}
                  </button>
                )}
              </div>
              {editingSummary() ? (
                <div class="km-inline-editor">
                  <AgentFill bridge={props.bridge} field="summary" version={head()}>
                    <textarea
                      rows={2}

                      value={summaryDraft()}
                      placeholder="输入演进摘要"
                      onInput={(e) => setSummaryDraft((e.currentTarget as HTMLTextAreaElement).value)}
                    />
                  </AgentFill>
                  <div class="km-editor-actions">
                    <small>{Array.from(summaryDraft()).length} 字符</small>
                    <button type="button" onClick={() => setEditingSummary(false)}>
                      取消
                    </button>
                    <button type="button" class="accent" onClick={saveSummary}>
                      保存
                    </button>
                  </div>
                </div>
              ) : (
                Boolean(v.summary?.trim()) && <p class="km-summary-text">{v.summary!.trim()}</p>
              )}

              {v.basis && v.basis.length > 0 && (
                <div class="km-basis-row">
                  <small>演进依据</small>
                  <div class="km-chip-list">
                    {v.basis.map((expName) => {
                      const vd = normalizeLeaf(data.leaves?.[expName]).verdict;
                      return (
                        <button
                          type="button"
                          class={`km-evidence-chip verdict-${vd}`}
                          onClick={() =>
                            props.onSelect({
                              kind: 'leaf',
                              experiment: expName,
                              version: data.versions.find(row=>row.version<version && row.experiments.includes(expName))?.version ?? Math.max(1, version - 1),
                            })
                          }
                        >
                          {expName}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Three Mainline Documents Direct Reader */}
          <div class="km-inspector-block">
            <div class="km-doc-tabs">
              <button
                type="button"
                class={docKey === 'mainline.md' ? 'is-active' : ''}
                onClick={() => setDocKey('mainline.md')}
              >
                主干
              </button>
              {v.baseline && (
                <button
                  type="button"
                  class={docKey === 'baseline.md' ? 'is-active' : ''}
                  onClick={() => setDocKey('baseline.md')}
                >
                  实验底座
                </button>
              )}
              {(version > 1 || v.evolution) && (
                <button
                  type="button"
                  class={docKey === 'evolution.md' ? 'is-active' : ''}
                  onClick={() => setDocKey('evolution.md')}
                >
                  演进变量
                </button>
              )}
              <div class="km-doc-actions">
                {version > 1 && docKey === 'evolution.md' && (
                  <button
                    type="button"
                    class="km-btn-subtle"
                    aria-expanded={preview() === 'previous'}
                    onClick={() => togglePreview('previous')}
                  >
                    {preview() === 'previous' ? '收起对照' : '对照上版'}
                  </button>
                )}
                {isHead && canEditMainline() && (
                  <>
                    <input ref={importPicker} type="file" hidden accept=".md,.markdown,.tex,.txt"
                      onChange={e => reimport(e.currentTarget.files?.[0])} />
                    <button type="button" class="km-btn-subtle"
                      title={'选择文件后直接替换主线 ' + version + ' 的 ' + docKey}
                      onClick={() => chooseFiles(importPicker)}>
                      重新导入
                    </button>
                  </>
                )}
              </div>
            </div>

            <InlinePreview bridge={props.bridge} version={version} path={docKey} updated={v.updated} />
            {preview() === 'previous' && version > 1 && docKey === 'evolution.md' && (
              <>
                <strong>上一版主干 · 主线 {version - 1}</strong>
                <InlinePreview bridge={props.bridge} version={version - 1} path="mainline.md" />
              </>
            )}
            {(v.attachments?.length > 0 || (isHead && canEditMainline())) && (
              <MainlineAttachments bridge={props.bridge} names={v.attachments || []} version={version}
                editable={isHead && canEditMainline()} revision={data.revision} preview={preview()}
                pick={path => setExtra(path ? { scope: scope(), path } : null)} reload={() => props.onReload(true)} />
            )}
            {v.attachments?.some((att) => preview() === 'attachments/' + att) && (
              <InlinePreview bridge={props.bridge} version={version} path={preview()} updated={v.updated} />
            )}
          </div>

          {/* Mainline Theory Chats */}
          <ChatListSection
            bridge={props.bridge}
            scopeKey={`@mainline-${version}`}
            edition={version}
            theory={true}
            chats={chats}
            pins={pins}
            readOnlyShared={isShared}
            onReload={props.onReload}
          />
        </aside>
      );
    }

    // ==================== 3. LEAF EXPERIMENT INSPECTOR ====================
    const requestScope = scope();
    const expName = selected.experiment;
    const leafVersion = selected.version;
    const isCurrentLeaf = leafVersion === head();
    const evidenceOpen = () => Boolean(preview()) && !rawPath(preview());
    const leafEditable = isCurrentLeaf && canEditLeaf();
    const meta = normalizeLeaf(data.leaves?.[expName]);
    const related = relatives(data,expName);
    const prior = data.leaves?.[expName]?.continuation;
    const conclusionText = data.conclusions?.[expName] || '';
    const isRunning = isCurrentLeaf && running.includes(expName);
    const isPinned = (pins?.experiment || []).includes(expName);
    const isLocalExcluded = Boolean(hostState.sync?.excluded?.includes(expName));
    const summarize = async () => {
      setSummarizing((prev) => new Set(prev).add(expName));
      try {
        const res = await props.bridge.call('explore_summarize', {
          id: hostState.id,
          experiment: expName,
        });
        if (props.bridge.getState() !== hostState) return;
        props.onPatchExploreState((prev) => ({
          ...prev,
          revision: res.revision,
          leaves: {
            ...prev.leaves,
            [expName]: normalizeLeaf(res.leaf),
          },
        }));
      } catch (err: any) {
        if (props.bridge.getState() === hostState) props.bridge.info(err.message, true);
      } finally {
        setSummarizing((prev) => {
          const next = new Set(prev);
          next.delete(expName);
          return next;
        });
      }
    };
    const saveLeafPatch = async (patch: {
      verdict?: Verdict;
      included?: boolean;
      hypothesis?: string;
    }) => {
      let saved = false;
      await props.bridge.guard(async () => {
        const args = {
          id: hostState.id,
          experiment: expName,
          ...(!isCurrentLeaf ? {version: String(leafVersion), revision: data.revision} : {}),
          ...patch,
        };
        let cascade = {};
        if (patch.verdict === 'pruned') {
          const check = await props.bridge.call('explore_leaf_save', { ...args, prunePreview:true });
          if (!Array.isArray(check.descendants) || check.revision !== data.revision)
            throw Error('实验已变化，请刷新后重新剪枝。');
          const targets: string[] = check.descendants;
          if (targets.length && !await props.bridge.ask('同时剪枝 ' + targets.length + ' 个下游实验？',
            [expName, ...targets].join('、') + '\n这些实验会退出上下文，文件和对话保留，运行中的任务不受影响。恢复上游不会自动恢复下游。')) return;
          if (activeScope.current !== requestScope || props.bridge.getState() !== hostState) return;
          cascade = {revision:check.revision, pruneTargets:targets};
        }
        const res = await props.bridge.call('explore_leaf_save', { ...args, ...cascade });
        if (props.bridge.getState() !== hostState) return;
        props.onPatchExploreState((prev) => ({
          ...prev,
          revision: res.revision,
          leaves: {
            ...prev.leaves,
            [expName]: normalizeLeaf({ ...res.leaf, conclusionDeferred: prev.leaves[expName]?.conclusionDeferred }),
          },
        }));
        saved = true;
        if (res.pruned?.length || related.some(link => !link.prior)) await props.onReload(true);
        if (patch.verdict && patch.included === undefined) setFlash(patch.verdict);
        if (patch.included || (patch.hypothesis !== undefined && res.leaf.included)) void summarize();
      });
      return saved;
    };
    const openEvidence = () => props.bridge.guard(async () => {
      await props.bridge.openSyncReader(leafVersion, expName);
    });
    const loadFullConclusion = () => props.bridge.guard(async () => {
      const current=await props.bridge.call('conclusion_read',{
        id:hostState.id,experiment:expName,...(isCurrentLeaf?{}:{version:String(leafVersion)}),
      });
      if (activeScope.current !== requestScope || props.bridge.getState() !== hostState) return;
      if(current.sourceRevision!==meta.sourceRevision) {
        await props.onReload(true);
        throw new Error('结论已变化，请重新核对。');
      }
      props.onPatchExploreState(prev=>({
        ...prev,conclusions:{...prev.conclusions,[expName]:current.text},
        leaves:{...prev.leaves,[expName]:{...prev.leaves[expName],conclusionDeferred:false}},
      }));
    });
    const openInlineConclusion = async () => {
      await props.bridge.guard(async () => {
        setConcError('');
        const current = await props.bridge.call('conclusion_read', {
          id: hostState.id,
          experiment: expName,
        });
        if (activeScope.current !== requestScope || props.bridge.getState() !== hostState) return;
        const txt = current?.text || '';
        setConfirmClear(false);
        setConcOrig(txt);
        setConcDraft(txt);
        setConcRev(current?.revision || '');
        setEditingConc(true);
      });
    };
    const importConclusionFile = async (file: File | undefined) => {
      if (!file) return;
      setConcError('');
      try {
        const lower = file.name.toLowerCase();
        if (!lower.endsWith('.md') && !lower.endsWith('.txt')) {
          throw new Error('请选择 .md 或 .txt 文件。');
        }
        if (file.size > 24 * 1024 * 1024) {
          throw new Error('文件超过 24 MiB，未替换当前内容。');
        }
        const text = new TextDecoder('utf-8', {
          fatal: true,
        })
          .decode(await file.arrayBuffer())
          .replace(/\r\n?/g, '\n');
        if (!text.trim() || text.includes('\0')) {
          throw new Error('请选择非空的 UTF-8 文档。');
        }
        setConcDraft(text);
      } catch (err: any) {
        setConcError(err instanceof TypeError ? '请使用 UTF-8 编码。' : err?.message || '读取失败。');
      }
    };
    const saveInlineConclusion = async () => {
      const clear = !concDraft().trim();
      if (concBusy() || (clear && !confirmClear()) || concDraft() === concOrig()) return;
      setConcBusy(true);
      setConcError('');
      try {
        const res = await props.bridge.call('conclusion_save', {
          id: hostState.id,
          experiment: expName,
          revision: concRev(),
          content: clear ? '' : concDraft(),
          ...(clear ? {clear:true} : {}),
        });
        props.onPatchExploreState((prev) => ({
          ...prev,
          revision: res.treeRevision || prev.revision,
          conclusions: {
            ...prev.conclusions,
            [expName]: res.text,
          },
          leaves: {
            ...prev.leaves,
            [expName]: {
              ...meta,
              modified: res.modified,
              included: clear ? false : meta.included,
              knowledge: undefined,
              sourceRevision: res.sourceRevision,
              conclusionDeferred: false,
              needsReview: Boolean(meta.knowledge),
              previousSummary: meta.summary || meta.previousSummary,
              summary: undefined,
            },
          },
        }));
        setEditingConc(false);
        await props.onReload(true);
        if (!clear && meta.included) void summarize();
        props.bridge.info('实验结论已保存。');
      } catch (err: any) {
        setConcError(err?.message || '保存失败。');
      } finally {
        setConcBusy(false);
      }
    };
    return (
      <aside class="km-inspector" aria-label={`实验 ${expName} 检查器`}>
        <header class="km-inspector-header">
          <div class="km-title-group">
            <div class="km-title-line">
              <h3 title={expName}>{displayExperiment(data,expName,leafVersion)}</h3>
              {leafVersion > 0 ? (
                <button
                  type="button"
                  class="km-badge-link"
                  onClick={() =>
                    props.onSelect({
                      kind: 'mainline',
                      version: leafVersion,
                    })
                  }
                >
                  主线 {leafVersion}
                </button>
              ) : (
                <span class="km-badge-muted">未建主线</span>
              )}
              {!isCurrentLeaf && <span class="km-badge-muted" title="实验文件和结论已冻结">历史实验</span>}
              {isRunning && (
                <button
                  type="button"
                  class="km-badge-run"
                  onClick={() => props.bridge.showTab('Monitor')}
                  title="点击查看实时 GPU 与 tmux 终端监控"
                >
                  ● 运行中
                </button>
              )}
            </div>
          </div>

          <div class="km-header-actions">
            <ParticipantAnchor bridge={props.bridge} subject={`e:${expName}`} />
            {leafEditable && leafVersion > 0 && (
              <button type="button" class="km-btn-subtle"
                onClick={() => props.bridge.guard(() => props.bridge.progressExperiment(leafVersion, expName))}>
                推进
              </button>
            )}
            <div class="km-inline-menu-wrap">
              <button
                type="button"
                class="km-icon-btn"
                aria-label={`管理实验 ${expName}`}
                onClick={() => setLeafMenuOpen(!leafMenuOpen())}
              >
                {controlIcon('more')}
              </button>
              {leafMenuOpen() && (
                <div class="menu exp-actions" ref={el => queueMicrotask(() => {
                    if (el.isConnected) showActions(el.previousElementSibling as HTMLElement, el, () => { if (el.isConnected) setLeafMenuOpen(false); });
                  })}>
                  {isCurrentLeaf ? (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          setLeafMenuOpen(false);
                          props.bridge.selectExperiment(expName);
                          props.bridge.guard(() => props.bridge.showTab('Sync'));
                        }}
                      >
                        在同步栏浏览全部产物
                      </button>
                      {leafEditable && (
                        <button
                          type="button"
                          onClick={() => {
                            setLeafMenuOpen(false);
                            props.bridge.guard(async () => {
                              await props.bridge.renameExperiment(expName);
                            });
                          }}
                        >
                          重命名实验
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setLeafMenuOpen(false);
                          props.bridge.guard(async () => {
                            await props.bridge.togglePin(expName);
                            await props.onReload(true);
                          });
                        }}
                      >
                        {isPinned ? '取消置顶' : '置顶实验'}
                      </button>
                      {hostState.sync?.supported && !isLocalExcluded && (
                        <button
                          type="button"
                          onClick={() => {
                            setLeafMenuOpen(false);
                            props.bridge.guard(() => props.bridge.openLocalFolder(expName));
                          }}
                        >
                          {hostState.sync?.windows ? '在资源管理器中显示' : '在访达中显示'}
                        </button>
                      )}
                      {hostState.sync?.supported && (
                        <button
                          type="button"
                          onClick={() => {
                            setLeafMenuOpen(false);
                            props.bridge.guard(async () => {
                              await props.bridge.toggleLocalSyncExclusion(expName);
                              await props.onReload(true);
                            });
                          }}
                        >
                          {isLocalExcluded ? '恢复本地同步' : '移除本地副本'}
                        </button>
                      )}
                      {leafEditable && (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              setLeafMenuOpen(false);
                              props.bridge.recheckLayout();
                            }}
                          >
                            检查项目结构
                          </button>
                          <hr />
                          <button
                            type="button"
                            onClick={() => {
                              setLeafMenuOpen(false);
                              props.bridge.guard(() =>
                                props.bridge.changeExperimentLifecycle('archive', expName),
                              );
                            }}
                          >
                            归档实验
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setLeafMenuOpen(false);
                              props.bridge.guard(() =>
                                props.bridge.changeExperimentLifecycle('recycle', expName),
                              );
                            }}
                          >
                            移入服务器回收站
                          </button>
                          <button
                            type="button"
                            class="is-danger"
                            onClick={() => {
                              setLeafMenuOpen(false);
                              props.bridge.guard(() =>
                                props.bridge.changeExperimentLifecycle('delete', expName),
                              );
                            }}
                          >
                            永久删除实验
                          </button>
                        </>
                      )}
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          setLeafMenuOpen(false);
                          void openEvidence();
                        }}
                      >
                        查看历史成果
                      </button>
                      {canEditLeaf() && (
                        <button
                          type="button"
                          onClick={() => {
                            setLeafMenuOpen(false);
                            props.bridge.guard(() =>
                              props.bridge.inheritHistoricalExperiment(leafVersion, expName),
                            );
                          }}
                        >
                          延续至当前主线
                        </button>
                      )}
                    </>
                  )}
                </div>
              )}
            </div>
          </div>
        </header>
          {!isShared && data.contextSchema === 2 && <ContextBudget bridge={props.bridge} chats={props.chats}
            version={leafVersion} experiment={expName} revision={props.data.revision} expanded={budgetOpen()} toggle={toggleBudget} />}

        {related.length>0 && <div class="km-chip-list">
          {related.map(link => <button class="km-badge-link" type="button"
            title={displayExperiment(data,link.name,link.version)}
            onClick={()=>props.onSelect({kind:'leaf',version:link.version,experiment:link.name})}>
            {link.version === leafVersion
              ? (link.prior ? '↖ 上游 · ' : '↗ 后续 · ') + displayExperiment(data, link.name, link.version)
              : (link.prior ? '↖ 延续自主线 ' : '↗ 已延续至主线 ') + link.version}
          </button>)}
        </div>}
        {meta.upstreamChanged && <small role="status" class="km-error-msg">
          {meta.upstreamIndirect ? '间接上游依据已更新，请核验研究前提。' : '上游依据已更新，请核验研究前提。'}
        </small>}
        {prior?.relation === 'progress' && prior.basis && <div class="km-inspector-block">
          <strong>推进依据</strong>
          <div style={{'white-space':'pre-wrap','overflow-wrap':'anywhere'}}>{prior.basis}</div>
        </div>}
        {prior?.references && prior.relation !== 'progress' && related.some(link => link.prior) && <button type="button" class="km-btn-subtle"
          onClick={()=>props.onSelect({kind:'leaf',version:prior.version,experiment:prior.source})}>
          查看原实验结论与关键证据
        </button>}
        {prior?.history && !isShared && chats.some(c=>c.experiment===prior.source && c.edition===prior.version && c.state==='ready') &&
          <details class="km-inspector-block"><summary>历史对话 · 主线 {prior.version}</summary>
            {chats.filter(c=>c.experiment===prior.source && c.edition===prior.version && c.state==='ready')
              .map(c=><button class="km-chat-jump" type="button" onClick={()=>props.bridge.guard(()=>props.bridge.openChat(c))}>{c.note}</button>)}
          </details>}

        {/* 1. 5-State Verdict Capsules */}
        <div class="km-inspector-block">
          <div class="km-block-head">
            <strong>实验裁决</strong>
            {VERDICT_META[meta.verdict].eligible && (
              <label class="km-inclusion" title="加入上下文后共享目的、结论和知识卡。缺少摘要时按预算加载原文。">
                <input
                  type="checkbox"
                  checked={meta.included}
                  disabled={!leafEditable || !conclusionText.trim() || editingConc()}
                  onChange={(event) => {
                    const included = event.currentTarget.checked;
                    event.currentTarget.checked = meta.included;
                    void saveLeafPatch({
                      included,
                    });
                  }}
                />
                加入上下文
              </label>
            )}
          </div>
          <div class="km-verdict-pills" role="radiogroup" aria-label="实验裁决状态">
            <span
              aria-hidden="true"
              class={`km-verdict-marker verdict-${meta.verdict}`}
              style={{
                '--index': VERDICT_ORDER.indexOf(meta.verdict),
              }}
            />
            {VERDICT_ORDER.map((key) => {
              const vm = VERDICT_META[key];
              const active = meta.verdict === key;
              return (
                <button
                  type="button"
                  role="radio"
                  aria-checked={active}
                  disabled={!canEditLeaf()}
                  title={!active && meta.included ? vm.label + '（更改裁决将取消加入上下文）' : vm.label}
                  class={`km-verdict-pill verdict-${key} ${active ? 'is-active' : ''}`}
                  onClick={() => {
                    if (active || !canEditLeaf()) return;
                    void saveLeafPatch({
                      verdict: key,
                    });
                  }}
                >
                  <svg
                    aria-hidden="true"
                    class={flash() === key && active ? 'km-effect' : ''}
                    viewBox="0 0 16 16"
                    onAnimationEnd={() => setFlash('')}
                  >
                    <path
                      pathLength="1"
                      d={
                        {
                          support: 'M2 8l4 4 8-9',
                          refute: 'M3 3l10 10M13 3L3 13',
                          anomaly: 'M8 1Q8 8 15 8Q8 8 8 15Q8 8 1 8Q8 8 8 1Z',
                          active: 'M13 5a6 6 0 1 1-4-3',
                          pruned:
                            'M6 5a2.3 2.3 0 1 1-4.6 0A2.3 2.3 0 0 1 6 5M6 11a2.3 2.3 0 1 1-4.6 0A2.3 2.3 0 0 1 6 11M6 6l8 7M6 10l8-7',
                        }[key]
                      }
                    />
                  </svg>
                  {vm.label}
                </button>
              );
            })}
          </div>
        </div>

        {!meta.hypothesis && !editingPurpose() ? (
          leafEditable && (
            <button
              type="button"
              class="km-btn-subtle km-add-purpose"
              onClick={() => setEditingPurpose(true)}
            >
              ＋ 添加实验目的
            </button>
          )
        ) : (
          <div class="km-inspector-block">
            <div class="km-block-head">
              <strong>实验目的</strong>
              {leafEditable && !editingPurpose() && (
                <button
                  type="button"
                  class="km-btn-subtle"
                  onClick={() => {
                    setPurposeDraft(meta.hypothesis || '');
                    setEditingPurpose(true);
                  }}
                >
                  {meta.hypothesis ? '编辑' : '+ 填写'}
                </button>
              )}
            </div>
            {editingPurpose() ? (
              <div class="km-inline-editor">
                <AgentFill bridge={props.bridge} field="purpose" version={head()} experiment={expName}>
                  <textarea
                    rows={2}

                    value={purposeDraft()}
                    placeholder="输入实验目的"
                    onInput={(e) => setPurposeDraft((e.currentTarget as HTMLTextAreaElement).value)}
                  />
                </AgentFill>
                <div class="km-editor-actions">
                  <small>{Array.from(purposeDraft()).length} 字符</small>
                  <button type="button" onClick={() => setEditingPurpose(false)}>
                    取消
                  </button>
                  <button
                    type="button"
                    class="accent"
                    disabled={purposeDraft().trim() === meta.hypothesis}
                    onClick={async () => {
                      await saveLeafPatch({
                        hypothesis: purposeDraft().trim(),
                      });
                      setEditingPurpose(false);
                    }}
                  >
                    保存
                  </button>
                </div>
              </div>
            ) : (
              Boolean(meta.hypothesis.trim()) && (
                <InlinePreview
                  bridge={props.bridge}
                  version={leafVersion}
                  path="purpose.md"
                  text={meta.hypothesis}
                />
              )
            )}
          </div>
        )}

        {/* 3. Experiment Conclusion (inline in sidebar, preserving file import) */}
        <div class="km-inspector-block">
          <div class="km-block-head">
            <strong>实验结论</strong>
            {leafEditable && !editingConc() && conclusionText.trim() && (
              <button
                type="button"
                class="km-btn-subtle km-summary-trigger"
                aria-label="生成一句话摘要"
                title={meta.summary ? '重新生成摘要' : '生成摘要'}
                disabled={summarizing().has(expName)}
                onClick={() => void summarize()}
              >
                <svg viewBox="0 0 18 18" aria-hidden="true">
                  <path d="M7 3Q7 10 14 10Q7 10 7 17Q7 10 0 10Q7 10 7 3ZM14 1v6M11 4h6" />
                </svg>
              </button>
            )}
            {leafEditable && !editingConc() && (
              <button type="button" class="km-btn-subtle" onClick={openInlineConclusion}>
                {conclusionText ? '编辑' : '+ 填写'}
              </button>
            )}
          </div>
          {editingConc() ? (
            <div class="km-inline-editor">
              <input
                ref={(el) => {
                  concFileRef.current = el;
                }}
                type="file"
                accept=".md,.txt"
                hidden
                onChange={(e) => {
                  const inp = e.currentTarget as HTMLInputElement;
                  void importConclusionFile(inp.files?.[0]);
                  inp.value = '';
                }}
              />
              <AgentFill bridge={props.bridge} field="conclusion" version={head()} experiment={expName}>
                <textarea
                  rows={6}
                  value={concDraft()}
                  readOnly={concBusy()}
                  spellcheck={false}
                  placeholder="输入实验结论"
                  onInput={(e) => {
                    setConcError('');
                    setConfirmClear(false);
                    setConcDraft((e.currentTarget as HTMLTextAreaElement).value);
                  }}
                />
              </AgentFill>
              {concError() && (
                <p class="km-error-msg" role="alert">
                  {concError()}
                </p>
              )}
              <div class="km-editor-actions">
                {concOrig().trim() && !concDraft().trim() && <label>
                  <input type="checkbox" checked={confirmClear()} onChange={e=>setConfirmClear(e.currentTarget.checked)}/>
                  确认清空结论并取消纳入
                </label>}
                <button
                  type="button"
                  class="km-btn-subtle"
                  disabled={concBusy()}
                  title="导入 .md 或 .txt 文件"
                  onClick={() => concFileRef.current && chooseFiles(concFileRef.current)}
                >
                  {controlIcon('upload')} 导入文件
                </button>
                <small >
                  {Array.from(concDraft()).length} 字符
                </small>
                <button
                  type="button"
                  disabled={concBusy()}
                  onClick={() => {
                    setEditingConc(false);
                    setConcError('');
                  }}
                >
                  取消
                </button>
                <button
                  type="button"
                  class="accent"
                  disabled={
                    concBusy() ||
                    (!concDraft().trim() && !confirmClear()) ||
                    concDraft() === concOrig()
                  }
                  onClick={saveInlineConclusion}
                >
                  {concDraft().trim() ? '保存' : '清空结论'}
                </button>
              </div>
            </div>
          ) : (
            <>
              {meta.previousSummary && <details><summary>旧摘要待更新</summary><p>{meta.previousSummary}</p></details>}
              {meta.conclusionDeferred && <button type="button" class="km-btn-subtle" onClick={loadFullConclusion}>加载完整结论</button>}
              {meta.conclusionDeferred ? <p>{conclusionText}</p> : conclusionText.trim() && (
                <InlinePreview
                  bridge={props.bridge}
                  version={leafVersion}
                  path="conclusion.md"
                  text={conclusionText}
                />
              )}
            </>
          )}
        </div>

        {/* 4. Key Evidence Capsules */}
        <div class="km-inspector-block">
          <div class="km-block-head">
            <strong>关键证据</strong>
            <button type="button" class="km-icon-btn" aria-label="在同步页筛选成果"
              title="在同步页筛选成果" onClick={openEvidence}>{controlIcon('plus')}</button>
          </div>
          {meta.evidence.length > 0 && (
            <div class="km-evidence-row">
              <div class="km-chip-list" role="group" aria-label="已绑定的关键证据">
                {evidenceLabels(meta.evidence).map(({path, label}) => (
                  <button type="button" class="km-evidence-chip km-chip-open" title={path}
                    aria-expanded={preview() === path} disabled={rawPath(path)}
                    onClick={() => togglePreview(path)}>
                    {controlIcon('file')}<span>{label}{rawPath(path) ? ' · 仅索引' : ''}</span>
                  </button>
                ))}
              </div>
              {evidenceOpen() && (
                <button type="button" class="km-icon-btn km-collapse-preview" title="收起预览"
                  aria-label="收起预览" onClick={event => {
                    const active = event.currentTarget.parentElement?.querySelector<HTMLButtonElement>('.km-chip-open[aria-expanded=true]');
                    setExtra(null);
                    focus.show(undefined);
                    active?.focus({preventScroll: true});
                  }}>
                  {controlIcon('down')}
                </button>
              )}
            </div>
          )}
          {evidenceOpen() && (
            <InlinePreview bridge={props.bridge} version={leafVersion} path={preview()} locator={extra()?.locator} />
          )}
        </div>

        {/* 5. Experiment Conversations */}
        {(isCurrentLeaf || chats.some((c) => c.experiment === expName && c.edition === leafVersion)) && (
          <ChatListSection
            bridge={props.bridge}
            scopeKey={expName}
            frozen={!isCurrentLeaf}
            pruned={meta.verdict === 'pruned'}
            edition={leafVersion}
            theory={false}
            chats={chats}
            pins={pins}
            readOnlyShared={isShared}
            onReload={props.onReload}
          />
        )}
      </aside>
    );
  };
  return <>{inspector()}</>;
}
