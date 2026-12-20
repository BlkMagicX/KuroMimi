import { recentFirst } from './treeLayout';
import { AgentFill } from './AgentFill';
import { useEffect, useRef, useState } from 'preact/hooks';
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

function ParticipantAnchor({ bridge, subject }: { bridge: HostBridge; subject: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    bridge.mountParticipantGroup(ref.current, subject);
  }, [bridge, subject]);
  return <span ref={ref} className="km-participant-slot" />;
}

function ChatListSection({
  bridge,
  scopeKey,
  theory,
  chats,
  pins,
  readOnlyShared,
  onReload,
}: {
  bridge: HostBridge;
  scopeKey: string;
  theory: boolean;
  chats: ChatItem[];
  pins: PinsState;
  readOnlyShared: boolean;
  onReload: (silent?: boolean) => Promise<void>;
}) {
  const [menuBinding, setMenuBinding] = useState<string | null>(null);
  if (readOnlyShared) return null;

  const pinnedSet = new Set(pins?.chat || []);
  const scopedChats = chats
    .filter((c) => c.experiment === scopeKey)
    .sort((a, b) => {
      const pa = pinnedSet.has(a.binding) ? 0 : 1;
      const pb = pinnedSet.has(b.binding) ? 0 : 1;
      return pa - pb;
    });

  const noteCounts = new Map<string, number>();
  for (const c of scopedChats) noteCounts.set(c.note, (noteCounts.get(c.note) || 0) + 1);
  const noteSeen = new Map<string, number>();

  return (
    <div className="km-inspector-block">
      <div className="km-block-head">
        <strong>{theory ? '主线对话' : '实验对话'}</strong>
        <button
          type="button"
          className="km-btn-subtle"
          onClick={() => bridge.guard(async () => {
            await bridge.createChatFor(scopeKey);
            await onReload(true);
          })}
        >
          + 新建对话
        </button>
      </div>
      {scopedChats.length > 0 && (
        <div className="km-chat-items">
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
            const menuOpen = menuBinding === chat.binding;
            return (
              <div key={chat.binding} className="km-chat-row">
                <button
                  type="button"
                  className="km-chat-jump"
                  title={`在 ${bridge.clientName} 中打开对话 · ${chat.note}`}
                  onClick={() =>
                    bridge.guard(async () => {
                      await bridge.openChat(chat);
                    })
                  }
                >
                  <span className="km-chat-note">{chat.note}</span>
                  {dupTag && <small>{dupTag}</small>}
                  {chat.state === 'pending' && <small>{bridge.agy ? '待绑定' : '核对'}</small>}
                  {isPinned && <span className="km-pin-tag" title="已置顶">📌</span>}
                  <span className="km-jump-arrow" aria-hidden="true">↗</span>
                </button>
                <div className="km-inline-menu-wrap">
                  <button
                    type="button"
                    className="km-icon-btn"
                    aria-label="管理对话"
                    onClick={() => setMenuBinding(menuOpen ? null : chat.binding)}
                  >
                    ⋯
                  </button>
                  {menuOpen && (
                    <div className="km-pop-menu" onMouseLeave={() => setMenuBinding(null)}>
                      {theory && (
                        <button
                          type="button"
                          onClick={() => {
                            setMenuBinding(null);
                            bridge.guard(() => bridge.citeInTheoryChat(chat));
                          }}
                        >
                          引用实验成果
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
                            await bridge.archiveChat(chat);
                            await onReload(true);
                          });
                        }}
                      >
                        归档对话
                      </button>
                      <button
                        type="button"
                        className="is-danger"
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

export function NodeInspector({
  bridge,
  data,
  chats,
  pins,
  running,
  selected,
  onSelect,
  onReload,
  onPatchExploreState,
  onOpenEvolution,
}: NodeInspectorProps) {
  const hostState = bridge.getState();
  const isShared = Boolean(hostState.shared);
  const canEditMainline = Boolean(data.allowed) && !isShared;
  const canEditLeaf =
    !isShared && (data.role === 'full' || data.role === 'experiment' || (!data.role && !data.versions.length));
  const head = data.versions.length;

  // Goal editing state
  const [goalDraft, setGoalDraft] = useState(data.goal || '');
  const [editingGoal, setEditingGoal] = useState(false);

  // Mainline doc state
  const [docKey, setDocKey] = useState<DocKey>('mainline.md');
  const [editingSummary, setEditingSummary] = useState(false);
  const [summaryDraft, setSummaryDraft] = useState('');
  const [mainlineMenuOpen, setMainlineMenuOpen] = useState(false);

  // Leaf inspector state
  const [editingHyp, setEditingHyp] = useState(false);
  const [hypDraft, setHypDraft] = useState('');
  const [editingConc, setEditingConc] = useState(false);
  const [concDraft, setConcDraft] = useState('');
  const [concOrig, setConcOrig] = useState('');
  const [concRev, setConcRev] = useState('');
  const [concBusy, setConcBusy] = useState(false);
  const [concError, setConcError] = useState('');
  const concFileRef = useRef<HTMLInputElement>(null);
  const [leafMenuOpen, setLeafMenuOpen] = useState(false);
  const [summarizing,setSummarizing]=useState<Set<string>>(new Set());
  const [flash,setFlash]=useState('');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerFiles, setPickerFiles] = useState<string[]>([]);
  const [pickerSelection, setPickerSelection] = useState<Set<string>>(new Set());
  const [pickerFilter, setPickerFilter] = useState('');

  useEffect(() => {
    setGoalDraft(data.goal || '');
    setEditingGoal(false);
  }, [data.goal, selected.kind]);

  // Sync docKey when selecting a mainline node (or clicking "演进" edge)
  useEffect(() => {
    setMainlineMenuOpen(false);
    setLeafMenuOpen(false);
    setPickerOpen(false);
    setFlash('');
    if (selected.kind === 'mainline') {
      const v = data.versions[selected.version - 1];
      const requested = selected.doc || 'mainline.md';
      const validDoc: DocKey =
        requested === 'evolution.md' && selected.version === 1
          ? 'mainline.md'
          : requested === 'baseline.md' && !v?.baseline
          ? 'mainline.md'
          : requested;
      setDocKey(validDoc);
      setEditingSummary(false);
      setSummaryDraft(v?.summary || '');
      if (selected.version > 0) bridge.visitSubject(`v:${selected.version}`);
    } else if (selected.kind === 'leaf') {
      const meta = normalizeLeaf(data.leaves?.[selected.experiment]);
      setEditingHyp(false);
      setHypDraft(meta.hypothesis || '');
      setEditingConc(false);
      setConcError('');
      bridge.selectExperiment(selected.version === head ? selected.experiment : '');
      bridge.visitSubject(`e:${selected.experiment}`);
    }
  }, [
    selected.kind,
    selected.kind === 'mainline' ? selected.version : '',
    selected.kind === 'mainline' ? selected.doc : '',
    selected.kind === 'leaf' ? selected.experiment : '',
  ]);

  // ==================== 1. GOAL INSPECTOR ====================
  if (selected.kind === 'goal') {
    const counts: Record<Verdict, number> = {
      anomaly: 0,
      support: 0,
      refute: 0,
      active: 0,
      pruned: 0,
    };
    const included: Array<{ exp: string; ver: number }> = [];
    for (const version of data.versions.length ? data.versions : [null]) {
      const source = !version || version.version === head ? data : version;
      const archived = new Set(source.archived || []);
      for (const exp of recentFirst(data, source.experiments || [])) {
        if (archived.has(exp)) continue;
        const leaf = normalizeLeaf(data.leaves?.[exp]);
        counts[leaf.verdict]++;
        if (leaf.included) included.push({ exp, ver: version?.version ?? 0 });
      }
    }

    const saveGoal = async () => {
      await bridge.guard(async () => {
        const res = await bridge.call('explore_goal_save', {
          id: hostState.id,
          goal: goalDraft.trim(),
        });
        onPatchExploreState((prev) => ({
          ...prev,
          goal: res.goal,
          revision: res.revision,
        }));
        setEditingGoal(false);
        bridge.info('研究目标已保存。');
      });
    };

    return (
      <aside className="km-inspector" aria-label="研究目标检查器">
        <header className="km-inspector-header">
          <h3>研究目标</h3>
          {canEditMainline && !editingGoal && (
            <button
              type="button"
              className="km-btn-subtle"
              onClick={() => {
                setGoalDraft(data.goal || '');
                setEditingGoal(true);
              }}
            >
              {data.goal?.trim() ? '编辑' : '+ 填写'}
            </button>
          )}
        </header>

        {(editingGoal || Boolean(data.goal?.trim())) && (
          <div className="km-inspector-block">
            {editingGoal ? (
              <div className="km-inline-editor">
                <AgentFill bridge={bridge} field="goal" version={head}>
                  <textarea
                    rows={3}
                    maxLength={300}
                    value={goalDraft}
                    placeholder="输入研究目标"
                    onInput={(e) => setGoalDraft((e.currentTarget as HTMLTextAreaElement).value)}
                  />
                </AgentFill>
                <div className="km-editor-actions">
                  <small>{Array.from(goalDraft).length} / 300</small>
                  <button type="button" onClick={() => setEditingGoal(false)}>
                    取消
                  </button>
                  <button type="button" className="accent" onClick={saveGoal}>
                    保存
                  </button>
                </div>
              </div>
            ) : (
              <p className="km-goal-statement">{data.goal?.trim()}</p>
            )}
          </div>
        )}

        <div className="km-inspector-block">
          <strong>实验概览</strong>
          <div className="km-stat-grid">
            <div className="km-stat-card">
              <small>主线版本</small>
              <strong>{head || '未建'}</strong>
            </div>
            <div className="km-stat-card is-pink">
              <small>证明</small>
              <strong>{counts.support}</strong>
            </div>
            <div className="km-stat-card">
              <small>证伪</small>
              <strong>{counts.refute}</strong>
            </div>
            <div className="km-stat-card">
              <small>反常</small>
              <strong>{counts.anomaly}</strong>
            </div>
            <div className="km-stat-card">
              <small>探索中</small>
              <strong>{counts.active}</strong>
            </div>
            <div className="km-stat-card">
              <small>剪枝</small>
              <strong>{counts.pruned}</strong>
            </div>
          </div>
        </div>

        {included.length > 0 && (
          <div className="km-inspector-block">
            <strong>有效证据 · {included.length}</strong>
            <div className="km-chip-list">
              {included.map((item) => (
                <button
                  key={item.exp}
                  type="button"
                  className={`km-evidence-chip verdict-${data.leaves[item.exp].verdict}`}
                  onClick={() =>
                    onSelect({ kind: 'leaf', experiment: item.exp, version: item.ver })
                  }
                >
                  {VERDICT_META[data.leaves[item.exp].verdict].label} · {item.exp} <small>主线 {item.ver}</small>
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
        <aside className="km-inspector">
          <p className="km-empty-hint">尚未发布主线 1</p>
        </aside>
      );
    }
    const isHead = version === head;
    const backfill = isHead && version === 1 && !v.baseline;

    const saveSummary = async () => {
      await bridge.guard(async () => {
        const res = await bridge.call('explore_goal_save', {
          id: hostState.id,
          version: String(version),
          summary: summaryDraft.trim(),
        });
        onPatchExploreState((prev) => ({
          ...prev,
          revision: res.revision,
          versions: prev.versions.map((item) =>
            item.version === version ? { ...item, summary: res.summary } : item,
          ),
        }));
        setEditingSummary(false);
        bridge.info('演进摘要已保存。');
      });
    };

    return (
      <aside className="km-inspector" aria-label={`主线 ${version} 检查器`}>
        <header className="km-inspector-header">
          <div className="km-title-group">
            <div className="km-title-line">
              <h3>主线 {version}</h3>
              {isHead ? (
                <span className="km-badge-pink">当前主线</span>
              ) : (
                <span className="km-badge-muted">历史只读</span>
              )}
              <small>{v.date}</small>
            </div>
          </div>
          <div className="km-header-actions">
            <ParticipantAnchor bridge={bridge} subject={`v:${version}`} />
            {isHead && canEditMainline && (
              <button
                type="button"
                className="accent km-btn-sm"
                onClick={() => onOpenEvolution(backfill ? 'baseline' : 'publish')}
              >
                {backfill ? '补齐实验底座' : '演进'}
              </button>
            )}
            <div className="km-inline-menu-wrap">
              <button
                type="button"
                className="km-icon-btn"
                aria-label="主线菜单"
                onClick={() => setMainlineMenuOpen(!mainlineMenuOpen)}
              >
                ⋯
              </button>
              {mainlineMenuOpen && (
                <div className="km-pop-menu" onMouseLeave={() => setMainlineMenuOpen(false)}>
                  {isHead && canEditMainline && (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          setMainlineMenuOpen(false);
                          bridge.guard(() => bridge.editLine('mainline.md'));
                        }}
                      >
                        修改主干
                      </button>
                      {v.baseline && (
                        <button
                          type="button"
                          onClick={() => {
                            setMainlineMenuOpen(false);
                            bridge.guard(() => bridge.editLine('baseline.md'));
                          }}
                        >
                          修改实验底座
                        </button>
                      )}
                      {version > 1 && (
                        <button
                          type="button"
                          onClick={() => {
                            setMainlineMenuOpen(false);
                            bridge.guard(() => bridge.editLine('evolution.md'));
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
                      bridge.guard(() => bridge.showDevice());
                    }}
                  >
                    本机公钥
                  </button>
                  {data.isAdmin && (
                    <button
                      type="button"
                      onClick={() => {
                        setMainlineMenuOpen(false);
                        bridge.guard(() => bridge.manageAccess());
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

        {isHead && data.draft && canEditMainline && (
          <div className="km-draft-banner">
            <span>有待确认的主线草稿</span>
            <button
              type="button"
              className="accent km-btn-sm"
              onClick={() => bridge.guard(() => bridge.editLine())}
            >
              核对并确认
            </button>
          </div>
        )}

        {/* Evolution Summary */}
        {(isHead && canEditMainline || Boolean(v.summary?.trim()) || Boolean(v.basis?.length)) && (
          <div className="km-inspector-block">
            <div className="km-block-head">
              <strong>演进摘要</strong>
              {isHead && canEditMainline && !editingSummary && (
                <button
                  type="button"
                  className="km-btn-subtle"
                  onClick={() => {
                    setSummaryDraft(v.summary || '');
                    setEditingSummary(true);
                  }}
                >
                  {v.summary?.trim() ? '编辑' : '+ 填写'}
                </button>
              )}
            </div>
            {editingSummary ? (
              <div className="km-inline-editor">
                <AgentFill bridge={bridge} field="summary" version={head}>
                  <textarea
                    rows={2}
                    maxLength={400}
                    value={summaryDraft}
                    placeholder="输入演进摘要"
                    onInput={(e) => setSummaryDraft((e.currentTarget as HTMLTextAreaElement).value)}
                  />
                </AgentFill>
                <div className="km-editor-actions">
                  <small>{Array.from(summaryDraft).length} / 400</small>
                  <button type="button" onClick={() => setEditingSummary(false)}>
                    取消
                  </button>
                  <button type="button" className="accent" onClick={saveSummary}>
                    保存
                  </button>
                </div>
              </div>
            ) : (
              Boolean(v.summary?.trim()) && (
                <p className="km-summary-text">{v.summary!.trim()}</p>
              )
            )}

            {v.basis && v.basis.length > 0 && (
              <div className="km-basis-row">
                <small>演进实验依据：</small>
                <div className="km-chip-list">
                  {v.basis.map((expName) => {
                    const vd = normalizeLeaf(data.leaves?.[expName]).verdict;
                    return (
                      <button
                        key={expName}
                        type="button"
                        className={`km-evidence-chip ${vd === 'support' ? 'is-pink' : 'is-purple'}`}
                        onClick={() =>
                          onSelect({
                            kind: 'leaf',
                            experiment: expName,
                            version: Math.max(1, version - 1),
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
        <div className="km-inspector-block">
          <div className="km-doc-tabs">
            <button
              type="button"
              className={docKey === 'mainline.md' ? 'is-active' : ''}
              onClick={()=>setDocKey('mainline.md')}
            >
              主干
            </button>
            {v.baseline && (
              <button
                type="button"
                className={docKey === 'baseline.md' ? 'is-active' : ''}
                onClick={()=>setDocKey('baseline.md')}
              >
                实验底座
              </button>
            )}
            {version > 1 && (
              <button
                type="button"
                className={docKey === 'evolution.md' ? 'is-active' : ''}
                onClick={()=>setDocKey('evolution.md')}
              >
                演进变量
              </button>
            )}
            <div className="km-doc-actions">
              <button type="button" className="km-btn-subtle" title="在同步页阅读"
                onClick={() => bridge.guard(() => bridge.previewDocument(version, docKey))}>阅读</button>
              {version > 1 && docKey === 'evolution.md' && (
                <button type="button" className="km-btn-subtle" onClick={()=>bridge.guard(() => bridge.previewDocument(version,docKey,true))}>
                  对照上版
                </button>
              )}
              {isHead && canEditMainline && (
                <button
                  type="button"
                  className="km-btn-subtle"
                  onClick={() => bridge.guard(() => bridge.editLine(docKey))}
                >
                  修改
                </button>
              )}
            </div>
          </div>

          {v.attachments?.length > 0 && (
            <div className="km-chip-list km-attachments-row">
              {v.attachments.map((att) => (
                <button
                  key={att}
                  type="button"
                  className="km-evidence-chip"
                  onClick={() =>
                    bridge.guard(() => bridge.previewDocument(version, 'attachments/' + att))
                  }
                >
                  📄 {att}
                </button>
              ))}
            </div>
          )}

        </div>

        {/* Mainline Theory Chats */}
        <ChatListSection
          bridge={bridge}
          scopeKey={`@mainline-${version}`}
          theory={true}
          chats={chats}
          pins={pins}
          readOnlyShared={isShared}
          onReload={onReload}
        />
      </aside>
    );
  }

  // ==================== 3. LEAF EXPERIMENT INSPECTOR ====================
  const expName = selected.experiment;
  const leafVersion = selected.version;
  const isCurrentLeaf = leafVersion === head;
  const leafEditable = isCurrentLeaf && canEditLeaf;
  const meta = normalizeLeaf(data.leaves?.[expName]);
  const conclusionText = data.conclusions?.[expName] || '';
  const isRunning = isCurrentLeaf && running.includes(expName);
  const isPinned = (pins?.experiment || []).includes(expName);
  const isLocalExcluded = Boolean(hostState.sync?.excluded?.includes(expName));

  const summarize = async () => {
    setSummarizing(prev=>new Set(prev).add(expName));
    try {
      const res = await bridge.call('explore_summarize',{id:hostState.id, experiment:expName});
      if (bridge.getState()!==hostState) return;
      onPatchExploreState(prev=>({...prev, revision:res.revision,
        leaves:{...prev.leaves,[expName]:normalizeLeaf(res.leaf)}}));
    } catch (err:any) {
      if (bridge.getState()===hostState) bridge.info(err.message,true);
    } finally {
      setSummarizing(prev=>{const next=new Set(prev);next.delete(expName);return next});
    }
  };

  const saveLeafPatch = async (patch: {
    verdict?: Verdict;
    included?: boolean;
    hypothesis?: string;
    evidence?: string[];
  }) => {
    await bridge.guard(async () => {
      const res = await bridge.call('explore_leaf_save', {
        id: hostState.id,
        experiment: expName,
        ...patch,
      });
      onPatchExploreState((prev) => ({
        ...prev,
        revision: res.revision,
        leaves: {
          ...prev.leaves,
          [expName]: normalizeLeaf(res.leaf),
        },
      }));
      if (patch.verdict && patch.included === undefined) setFlash(patch.verdict);
      if (patch.included) void summarize();
    });
  };

  const openEvidencePicker = async () => {
    await bridge.guard(async () => {
      const packet = await bridge.call('published_files', {
        id: hostState.id,
        experiment: expName,
        ...(!isCurrentLeaf?{version:String(leafVersion)}:{}),
      });
      const files: string[] = (packet.files || [])
        .map((f: { path: string }) => 'outputs/' + f.path)
        .sort();
      setPickerFiles(files);
      setPickerSelection(new Set(meta.evidence));
      setPickerFilter('');
      setPickerOpen(true);
    });
  };

  const openInlineConclusion = async () => {
    await bridge.guard(async () => {
      setConcError('');
      const scope = { id: hostState.id, experiment: expName };
      const current = await bridge.call('conclusion_read', scope);
      const txt = current?.text || '';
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
      if (file.size > 4 * 1500 + 3) {
        throw new Error('文件超过 1500 个字符，未替换当前内容。');
      }
      const text = new TextDecoder('utf-8', { fatal: true })
        .decode(await file.arrayBuffer())
        .replace(/\r\n?/g, '\n');
      if (!text.trim() || text.includes('\0')) {
        throw new Error('请选择非空的 UTF-8 文档。');
      }
      if (Array.from(text).length > 1500) {
        throw new Error('文件超过 1500 个字符，未替换当前内容。');
      }
      setConcDraft(text);
    } catch (err: any) {
      setConcError(err instanceof TypeError ? '请使用 UTF-8 编码。' : err?.message || '读取失败。');
    }
  };

  const saveInlineConclusion = async () => {
    const len = Array.from(concDraft).length;
    if (concBusy || len > 1500 || !concDraft.trim() || concDraft === concOrig) return;
    setConcBusy(true);
    setConcError('');
    try {
      const res = await bridge.call('conclusion_save', {
        id: hostState.id,
        experiment: expName,
        revision: concRev,
        content: concDraft,
      });
      onPatchExploreState((prev) => ({
        ...prev,
        conclusions: { ...prev.conclusions, [expName]: res.text },
        leaves: {...prev.leaves,[expName]:{...meta,modified:res.modified,summary:undefined}},
      }));
      setEditingConc(false);
      if(meta.included) void summarize();
      bridge.info('实验结论已保存。');
    } catch (err: any) {
      setConcError(err?.message || '保存失败。');
    } finally {
      setConcBusy(false);
    }
  };

  const previewEvidence = async (evPath: string) => {
    await bridge.guard(async () => {
      const rel = evPath.startsWith('outputs/') ? evPath.slice(8) : evPath;
      if (leafVersion > 0) {
        await bridge.previewDocument(leafVersion, 'outputs/' + rel);
        return;
      }
      // Unversioned workspace fallback: open via Sync tab
      bridge.selectExperiment(expName);
      await bridge.showTab('Sync');
    });
  };

  return (
    <aside className="km-inspector" aria-label={`实验 ${expName} 检查器`}>
      <header className="km-inspector-header">
        <div className="km-title-group">
          <div className="km-title-line">
            <h3>{expName}</h3>
            {leafVersion > 0 ? (
              <button
                type="button"
                className="km-badge-link"
                onClick={() => onSelect({ kind: 'mainline', version: leafVersion })}
              >
                主线 {leafVersion}
              </button>
            ) : (
              <span className="km-badge-muted">未建主线</span>
            )}
            {!isCurrentLeaf && <span className="km-badge-muted">历史冻结</span>}
            {isRunning && (
              <button
                type="button"
                className="km-badge-run"
                onClick={() => bridge.showTab('Monitor')}
                title="点击查看实时 GPU 与 tmux 终端监控"
              >
                ● 运行中
              </button>
            )}
          </div>
        </div>

        <div className="km-header-actions">
          <ParticipantAnchor bridge={bridge} subject={`e:${expName}`} />
          <div className="km-inline-menu-wrap">
            <button
              type="button"
              className="km-icon-btn"
              aria-label={`管理实验 ${expName}`}
              onClick={() => setLeafMenuOpen(!leafMenuOpen)}
            >
              ⋯
            </button>
            {leafMenuOpen && (
              <div className="km-pop-menu" onMouseLeave={() => setLeafMenuOpen(false)}>
                {isCurrentLeaf ? (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setLeafMenuOpen(false);
                        bridge.selectExperiment(expName);
                        bridge.guard(() => bridge.showTab('Sync'));
                      }}
                    >
                      在同步栏浏览全部产物
                    </button>
                    {leafEditable && (
                      <button
                        type="button"
                        onClick={() => {
                          setLeafMenuOpen(false);
                          bridge.guard(async () => {
                            await bridge.renameExperiment(expName);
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
                        bridge.guard(async () => {
                          await bridge.togglePin(expName);
                          await onReload(true);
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
                          bridge.guard(() => bridge.openLocalFolder(expName));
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
                          bridge.guard(async () => {
                            await bridge.toggleLocalSyncExclusion(expName);
                            await onReload(true);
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
                            bridge.recheckLayout();
                          }}
                        >
                          检查项目结构
                        </button>
                        <hr />
                        <button
                          type="button"
                          onClick={() => {
                            setLeafMenuOpen(false);
                            bridge.guard(() => bridge.changeExperimentLifecycle('archive', expName));
                          }}
                        >
                          归档实验
                        </button>
                        <button
                          type="button"
                          className="is-danger"
                          onClick={() => {
                            setLeafMenuOpen(false);
                            bridge.guard(() => bridge.changeExperimentLifecycle('delete', expName));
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
                        bridge.guard(() => bridge.openHistoricalResults(leafVersion, expName));
                      }}
                    >
                      查看历史成果
                    </button>
                    {canEditLeaf && (
                      <button
                        type="button"
                        onClick={() => {
                          setLeafMenuOpen(false);
                          bridge.guard(() =>
                            bridge.inheritHistoricalExperiment(leafVersion, expName),
                          );
                        }}
                      >
                        继承代码为新实验
                      </button>
                    )}
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      </header>

      {/* 1. 5-State Verdict Capsules */}
      <div className="km-inspector-block">
        <div className="km-block-head">
          <strong>实验裁决</strong>
          {VERDICT_META[meta.verdict].eligible && (
            <label className="km-inclusion">
              <input type="checkbox" checked={meta.included}
                disabled={!leafEditable || !conclusionText.trim() || editingConc}
                onChange={event => {
                  const included = event.currentTarget.checked;
                  event.currentTarget.checked = meta.included;
                  void saveLeafPatch({ verdict: meta.verdict, included });
                }} />
              纳入有效
            </label>
          )}
        </div>
        <div className="km-verdict-pills" role="radiogroup" aria-label="实验裁决状态">
          <span aria-hidden="true" className={`km-verdict-marker verdict-${meta.verdict}`}
            style={{'--index':VERDICT_ORDER.indexOf(meta.verdict)}}/>
          {VERDICT_ORDER.map((key) => {
            const vm = VERDICT_META[key];
            const active = meta.verdict === key;
            return (
              <button
                key={key}
                type="button"
                role="radio"
                aria-checked={active}
                disabled={!leafEditable}
                title={vm.eligible&&!conclusionText.trim()?'请先填写实验结论':vm.label}
                className={`km-verdict-pill verdict-${key} ${active ? 'is-active' : ''}`}
                onClick={() => {
                  if (active || !leafEditable) return;
                  if (vm.eligible && !conclusionText.trim()) { void openInlineConclusion(); return; }
                  void saveLeafPatch({ verdict: key });
                }}
              >
                <svg aria-hidden="true" className={flash===key&&active?'km-effect':''} viewBox="0 0 16 16"
                  onAnimationEnd={()=>setFlash('')}>
                  <path pathLength="1" d={({support:'M2 8l4 4 8-9', refute:'M3 3l10 10M13 3L3 13',
                    anomaly:'M8 1Q8 8 15 8Q8 8 8 15Q8 8 1 8Q8 8 8 1Z',
                    active:'M13 5a6 6 0 1 1-4-3',
                    pruned:'M6 5a2.3 2.3 0 1 1-4.6 0A2.3 2.3 0 0 1 6 5M6 11a2.3 2.3 0 1 1-4.6 0A2.3 2.3 0 0 1 6 11M6 6l8 7M6 10l8-7'})[key]}/>
                </svg>{vm.label}
              </button>
            );
          })}
        </div>
      </div>

      {!meta.hypothesis && !editingHyp ? leafEditable && (
        <button type="button" className="km-btn-subtle km-add-hyp" onClick={()=>setEditingHyp(true)}>＋ 添加假设</button>
      ) : <div className="km-inspector-block">
        <div className="km-block-head">
          <strong>实验假设</strong>
          {leafEditable && !editingHyp && (
            <button
              type="button"
              className="km-btn-subtle"
              onClick={() => {
                setHypDraft(meta.hypothesis || '');
                setEditingHyp(true);
              }}
            >
              {meta.hypothesis ? '编辑' : '+ 填写'}
            </button>
          )}
        </div>
        {editingHyp ? (
          <div className="km-inline-editor">
            <AgentFill bridge={bridge} field="hypothesis" version={head} experiment={expName} key={expName}>
              <textarea
                rows={2}
                maxLength={500}
                value={hypDraft}
                placeholder="输入实验假设"
                onInput={(e) => setHypDraft((e.currentTarget as HTMLTextAreaElement).value)}
              />
            </AgentFill>
            <div className="km-editor-actions">
              <small>{Array.from(hypDraft).length} / 500</small>
              <button type="button" onClick={() => setEditingHyp(false)}>
                取消
              </button>
              <button
                type="button"
                className="accent"
                onClick={async () => {
                  await saveLeafPatch({ hypothesis: hypDraft.trim() });
                  setEditingHyp(false);
                }}
              >
                保存
              </button>
            </div>
          </div>
        ) : (
          Boolean(meta.hypothesis.trim()) && (
            <p className="km-hypothesis-text">{meta.hypothesis}</p>
          )
        )}
      </div>}

      {/* 3. Experiment Conclusion (inline in sidebar, preserving file import & 1500-char validation) */}
      <div className="km-inspector-block">
        <div className="km-block-head">
          <strong>实验结论</strong>
          {!editingConc && conclusionText && (
            <button type="button" className="km-btn-subtle"
              title="在同步页阅读" onClick={()=>bridge.guard(()=>bridge.previewConclusion(leafVersion,expName,conclusionText))}>阅读</button>
          )}
          {leafEditable && !editingConc && meta.included && conclusionText.trim() && (
            <button type="button" className="km-btn-subtle km-summary-trigger"
              aria-label="生成一句话摘要" title={meta.summary?'重新生成摘要':'生成摘要'}
              disabled={summarizing.has(expName)} onClick={()=>void summarize()}>
              <svg viewBox="0 0 18 18" aria-hidden="true"><path d="M7 3Q7 10 14 10Q7 10 7 17Q7 10 0 10Q7 10 7 3ZM14 1v6M11 4h6"/></svg>
            </button>
          )}
          {leafEditable && !editingConc && (
            <button type="button" className="km-btn-subtle" onClick={openInlineConclusion}>
              {conclusionText ? '编辑' : '+ 填写'}
            </button>
          )}
        </div>
        {editingConc ? (
          <div className="km-inline-editor">
            <input
              ref={concFileRef}
              type="file"
              accept=".md,.txt"
              hidden
              onChange={(e) => {
                const inp = e.currentTarget as HTMLInputElement;
                void importConclusionFile(inp.files?.[0]);
                inp.value = '';
              }}
            />
            <AgentFill bridge={bridge} field="conclusion" version={head} experiment={expName} key={expName}>
              <textarea
                rows={6}
                value={concDraft}
                readOnly={concBusy}
                spellcheck={false}
                placeholder="输入实验结论"
                onInput={(e) => {
                  setConcError('');
                  setConcDraft((e.currentTarget as HTMLTextAreaElement).value);
                }}
              />
            </AgentFill>
            {concError && (
              <p className="km-error-msg" role="alert">
                {concError}
              </p>
            )}
            <div className="km-editor-actions">
              <button
                type="button"
                className="km-btn-subtle"
                disabled={concBusy}
                title="导入 .md 或 .txt 文件"
                onClick={() => concFileRef.current?.click()}
              >
                导入文件
              </button>
              <small className={Array.from(concDraft).length > 1500 ? 'km-count-over' : ''}>
                {Array.from(concDraft).length} / 1500
              </small>
              <button
                type="button"
                disabled={concBusy}
                onClick={() => {
                  setEditingConc(false);
                  setConcError('');
                }}
              >
                取消
              </button>
              <button
                type="button"
                className="accent"
                disabled={
                  concBusy ||
                  Array.from(concDraft).length > 1500 ||
                  !concDraft.trim() ||
                  concDraft === concOrig
                }
                onClick={saveInlineConclusion}
              >
                保存
              </button>
            </div>
          </div>
        ) : (
          <>
            {meta.summary && meta.summary!==conclusionText.trim() && <p className="km-abstract">{meta.summary}</p>}

          </>
        )}
      </div>

      {/* 4. Key Evidence Capsules */}
      <div className="km-inspector-block">
        <div className="km-block-head">
          <strong>关键证据</strong>
          <div className="km-row-inline">
            <button type="button" className="km-btn-subtle" aria-expanded={pickerOpen}
              onClick={()=>pickerOpen?setPickerOpen(false):openEvidencePicker()}>
              {pickerOpen?'收起':'查看成果'}
            </button>
          </div>
        </div>

        {meta.evidence.length > 0 && (
          <div className="km-chip-list">
            {meta.evidence.map((ev) => {
              const shortLabel = ev.replace(`outputs/${expName}/`, '');
              return (
                <span key={ev} className="km-evidence-chip">
                  <button
                    type="button"
                    className="km-chip-open"
                    title={ev}
                    onClick={() => previewEvidence(ev)}
                  >
                    {shortLabel}
                  </button>
                  {leafEditable && (
                    <button
                      type="button"
                      className="km-chip-remove"
                      aria-label={`解绑 ${shortLabel}`}
                      onClick={() =>
                        saveLeafPatch({
                          evidence: meta.evidence.filter((item) => item !== ev),
                        })
                      }
                    >
                      ×
                    </button>
                  )}
                </span>
              );
            })}
          </div>
        )}

        {pickerOpen && (
          <div className="km-evidence-picker">
            <input
              type="search"
              placeholder="筛选成果"
              value={pickerFilter}
              onInput={(e) => setPickerFilter((e.currentTarget as HTMLInputElement).value)}
            />
            {pickerFiles.length === 0 ? (
              <p className="km-empty-hint">暂无可选证据</p>
            ) : (
              <div className="km-picker-list">
                {(() => {
                  const groups = new Map<string,string[]>(bridge.subexperiments(expName).map(k=>[k,[]]));
                  groups.set(expName,[]);
                  for (const path of pickerFiles) {
                    if (!path.toLowerCase().includes(pickerFilter.toLowerCase())) continue;
                    const key=bridge.unitFor(path.slice(8));
                    (groups.get(key)||groups.get(expName)!).push(path);
                  }
                  return Array.from(groups,([key,files])=>{
                    if(!files.length && (pickerFilter || key===expName)) return null;
                    const rows=files.map(fullPath=>{
                    const checked = pickerSelection.has(fullPath);
                    const rel = fullPath.replace(`outputs/${expName}/`, '');
                    return (
                      <label key={fullPath} className="km-picker-option">
                        {leafEditable && <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            const next = new Set(pickerSelection);
                            if ((e.currentTarget as HTMLInputElement).checked) {
                              if (next.size >= 16) {
                                bridge.info('最多绑定 16 项关键证据。', true);
                                return;
                              }
                              next.add(fullPath);
                            } else {
                              next.delete(fullPath);
                            }
                            setPickerSelection(next);
                          }}
                        />}
                        <button type="button" className="km-btn-subtle" title={rel}
                          onClick={(e)=>{e.preventDefault();void previewEvidence(fullPath)}}>{rel.split('/').pop()}</button>
                      </label>
                    );
                    });
                    if(key===expName)return rows;
                    return <details key={key} open={Boolean(pickerFilter)}>
                      <summary>{key.slice(expName.length+1)} · {files.length}</summary>{rows}
                    </details>
                  });
                })()}
              </div>
            )}
            <div className="km-editor-actions">
              {isCurrentLeaf && <button type="button" className="km-btn-subtle"
                onClick={()=>{bridge.selectExperiment(expName);bridge.guard(()=>bridge.showTab('Sync'))}}>同步 ↗</button>}
              {leafEditable && <><small>已选 {pickerSelection.size} / 16</small>
              <button type="button" onClick={() => setPickerOpen(false)}>
                取消
              </button>
              <button
                type="button"
                className="accent"
                onClick={async () => {
                  await saveLeafPatch({ evidence: [...pickerSelection] });
                  setPickerOpen(false);
                }}
              >
                应用绑定
              </button></>}
            </div>
          </div>
        )}
      </div>

      {/* 5. Experiment Conversations */}
      {isCurrentLeaf && (
        <ChatListSection
          bridge={bridge}
          scopeKey={expName}
          theory={false}
          chats={chats}
          pins={pins}
          readOnlyShared={isShared}
          onReload={onReload}
        />
      )}
    </aside>
  );
}
