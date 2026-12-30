import { Focus, createFocus } from './focus';
import { For, batch, onCleanup, createEffect, on, createSignal, createMemo, onMount } from 'solid-js';
import { EvolutionModal } from './EvolutionModal';
import { NewExperimentModal } from './NewExperimentModal';
import { NodeInspector } from './NodeInspector';
import { SpineLeafCanvas } from './SpineLeafCanvas';
import { ChatItem, ExploreState, Plan, HostBridge, PinsState, SelectedNode } from './types';
const planLabels: Record<string, string> = {
  archive_experiment: '归档实验（保留原始数据）',
  restore_experiment: '恢复实验',
  rename_experiment: '重命名实验',
  archive_chat: '归档对话',
  restore_chat: '恢复对话',
  request_history: '授权查阅对话快照（一小时，限授权前的用户与助手消息）',
  propose_attachment: '主线附件变更',
  suggest_continuation: '延续历史实验至当前主线',
  propose_edit: '跨实验修改单个文件',
  goal: '修改研究目标',
  evolution_summary: '修改演进摘要',
  suggest_verdict: '裁决建议',
  next_edition: '下一代主线草稿',
};
export interface ExploreWorkbenchProps {
  bridge: HostBridge;
  initialData: ExploreState;
  initialChats: ChatItem[];
  initialPins: PinsState;
  initialRunning: string[];
  initialExperiment?: string;
}
function TreeDivider({ onCompact }: { onCompact: (compact: boolean) => void }) {
  const ref = {
    current: null as HTMLDivElement | null,
  };
  createEffect(
    on([() => onCompact], () => {
      const divider = ref.current!;
      const split = divider.parentElement!;
      const tree = divider.previousElementSibling!;
      const initial = 69;
      let preferred = initial, share = initial;
      const move = (percent = preferred) => {
        preferred = percent;
        const width = split.clientWidth - divider.offsetWidth;
        if (width <= 0 || !divider.offsetWidth) return;
        const min = Math.max(20, Math.ceil((100 * 270) / width));
        const max = Math.min(80, Math.floor(100 - (100 * 310) / width));
        share = Math.max(min, Math.min(max, percent));
        split.style.setProperty('--tree-share', share + 'fr');
        split.style.setProperty('--detail-share', 100 - share + 'fr');
        divider.setAttribute('aria-valuemin', String(min));
        divider.setAttribute('aria-valuemax', String(max));
        divider.setAttribute('aria-valuenow', String(Math.round(share)));
      };
      divider.onpointerdown = (e) => {
        if (e.button !== 0 || !e.isPrimary) return;
        e.preventDefault();
        divider.setPointerCapture(e.pointerId);
      };
      divider.onpointermove = (e) => {
        if (!divider.hasPointerCapture(e.pointerId)) return;
        const rect = split.getBoundingClientRect();
        move((100 * (e.clientX - rect.left - divider.offsetWidth / 2)) / (rect.width - divider.offsetWidth));
      };
      divider.ondblclick = () => move(initial);
      divider.onkeydown = (e) => {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Home') {
          e.preventDefault();
          move(e.key === 'Home' ? initial : share + (e.key === 'ArrowLeft' ? -2 : 2));
        }
      };
      const observer = new ResizeObserver((entries) => {
        for (const { target, contentRect } of entries) {
          if (!contentRect.width) continue;
          if (target === split) move();
          else onCompact(contentRect.width < 640);
        }
      });
      observer.observe(split);
      observer.observe(tree);
      onCleanup(() => observer.disconnect());
    }),
  );
  return (
    <div
      ref={(el) => {
        ref.current = el;
      }}
      class="km-tree-divider"
      role="separator"
      tabIndex={0}
      aria-label="调整树与信息栏宽度"
      aria-orientation="vertical"
    />
  );
}
// Overview payloads are JSON snapshots. Preserve references for unchanged
// snapshots so passive refreshes leave the viewport, focus and drafts intact.
function snapshot<T>(initial: T) {
  return createSignal<T>(initial, { equals: (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b) });
}

export function ExploreWorkbench({
  bridge,
  initialData,
  initialChats,
  initialPins,
  initialRunning,
  initialExperiment,
}: ExploreWorkbenchProps) {
  const [data, setData] = snapshot<ExploreState>(initialData);
  const [chats, setChats] = snapshot<ChatItem[]>(initialChats);
  const [pins, setPins] = snapshot<PinsState>(initialPins);
  const [running, setRunning] = snapshot<string[]>(initialRunning);
  const hostState = bridge.getState();
  const tab = hostState.exploreTab;
  const focus = createFocus(chats, tab?.focus, !!initialExperiment, data);
  const select = (node: SelectedNode) => {
    if (node.kind==='leaf' && !data().leaves?.[node.experiment]?.included) setValidOnly(false);
    focus.reset(true);
    setSelected(node);
  };
  const [validOnly, setValidOnly] = createSignal<boolean>(tab?.validOnly ?? false);
  const [paneWidth, setPaneWidth] = createSignal(
    (() => document.getElementById('content')?.clientWidth || window.innerWidth)(),
  );
  const isNarrow = createMemo(() => paneWidth() < 680);
  const [compactTree, setCompactTree] = createSignal(paneWidth() < 1300);
  const [viewPreference, setViewPreference] = createSignal<'tree' | 'list'>(tab?.viewPreference ?? 'tree');
  let reviews!: HTMLDialogElement;
  const [proposal, setProposal] = createSignal<Plan>();
  const [evoModal, setEvoModal] = createSignal<'publish' | 'baseline' | null>(null);
  const [newExpOpen, setNewExpOpen] = createSignal(false);
  const occamRef = {
    current: null as HTMLDetailsElement | null,
  };
  const computeDefaultSelection = (st: ExploreState, expHint?: string): SelectedNode => {
    const head = st.versions.length;
    if (expHint && (st.experiments || []).includes(expHint)) {
      return {
        kind: 'leaf',
        experiment: expHint,
        version: head,
      };
    }
    if (head > 0) {
      return {
        kind: 'mainline',
        version: head,
      };
    }
    if ((st.experiments || []).length > 0) {
      return {
        kind: 'leaf',
        experiment: st.experiments[0],
        version: 0,
      };
    }
    return {
      kind: 'goal',
    };
  };
  const [selected, setSelected] = snapshot<SelectedNode>(
    (() => {
      const last: SelectedNode | undefined = tab?.selected;
      if (last?.kind === 'goal') return last;
      if (last?.kind === 'mainline' && initialData.versions[last.version - 1]) return last;
      if (last?.kind === 'leaf') {
        const edition = initialData.versions[last.version - 1];
        if (
          last.version === initialData.versions.length
            ? initialData.experiments.includes(last.experiment)
            : edition?.experiments?.includes(last.experiment) && !edition.archived?.includes(last.experiment)
        )
          return last;
      }
      return computeDefaultSelection(initialData, initialExperiment);
    })(),
  );
  createEffect(
    on(
      [() => hostState, () => selected(), () => viewPreference(), () => validOnly(), () => focus.save()],
      () => {
        hostState.exploreTab = {
          selected: selected(),
          focus: { ...focus.save(), pose: focus.pose },
          viewPreference: viewPreference(),
          validOnly: validOnly(),
        };
      },
    ),
  );
  onMount(() => {
    const pane = document.getElementById('content');
    if (!pane) return;
    const observer = new ResizeObserver(() => {
      if (pane.clientWidth) setPaneWidth(pane.clientWidth);
    });
    observer.observe(pane);
    onCleanup(() => observer.disconnect());
  });

  // Mount Occam background layout check into the toolbar disclosure slot
  createEffect(
    on([() => bridge, () => data().versions.length], () => {
      const el = occamRef.current;
      const hostState = bridge.getState();
      if (!el || !hostState.id || hostState.shared) return;
      const timer = setTimeout(() => {
        if (el.isConnected && typeof (globalThis as any).backgroundChecks === 'function') {
          (globalThis as any).backgroundChecks(el);
        }
      }, 350);
      onCleanup(() => clearTimeout(timer));
    }),
  );
  const refreshId = {
    current: 0,
  };
  const reload = async (silent = false) => {
    const ticket = ++refreshId.current;
    if (hostState !== bridge.getState()) return;
    if (!hostState.id) {
      const res = await bridge.call('list_experiments');
      if (ticket !== refreshId.current || hostState !== bridge.getState()) return;
      batch(() => {
        setData((prev) => ({
          ...prev,
          experiments: res.experiments || [],
          role: res.role || prev.role,
        }));
        setChats(res.chats || []);
        setPins(
          res.pins || {
            experiment: [],
            chat: [],
          },
        );
        setRunning(res.running || []);
      });
      return;
    }
    const runLoad = async () => {
      const [nextState, local] = await Promise.all([
        bridge.call('explore_state', {
          id: hostState.id,
          action: 'overview',
        }),
        bridge.call('chat_list'),
      ]);
      if (ticket !== refreshId.current || hostState !== bridge.getState()) return;
      if (nextState.role) bridge.updateRole?.(nextState.role);
      hostState.history = nextState;
      hostState.versions = nextState.versions;
      hostState.experiments = nextState.experiments;
      hostState.pins = local.pins;
      hostState.running = nextState.running || [];
      batch(() => {
        setData(nextState);
        setChats(local.chats || []);
        setPins(
          local.pins || {
            experiment: [],
            chat: [],
          },
        );
        setRunning(nextState.running || []);
        setSelected((prev) => {
          const head = nextState.versions.length;
          if (prev.kind === 'mainline') {
            if (prev.version >= 1 && prev.version <= head) return prev;
            return computeDefaultSelection(nextState);
          }
          if (prev.kind === 'leaf') {
            const existsInCurrent = (nextState.experiments || []).includes(prev.experiment);
            if (existsInCurrent)
              return {
                ...prev,
                version: head,
              };
            const histVer = nextState.versions.find(
              (v: any) =>
                v.version < head &&
                (v.experiments || []).includes(prev.experiment) &&
                !(v.archived || []).includes(prev.experiment),
            );
            if (histVer)
              return {
                ...prev,
                version: histVer.version,
              };
            return computeDefaultSelection(nextState);
          }
          return prev;
        });
      });
    };
    if (silent) await runLoad();
    else await bridge.guard(runLoad);
  };

  // Expose imperative refresh hook for window focus & external mutations
  createEffect(
    on([() => reload], () => {
      (globalThis as any).__kuromimiRefreshWorkbench = () => reload(true).catch(() => {});
      onCleanup(() => {
        ++refreshId.current;
        delete (globalThis as any).__kuromimiRefreshWorkbench;
      });
    }),
  );
  const review = (plan: Plan, action: 'accept' | 'discard') => bridge.guard(async () => {
    if (hostState !== bridge.getState()) return;
    if (action === 'accept' && (plan.operation === 'propose_edit' || plan.change === 'delete' || plan.change === 'replace')) {
      const verb = plan.change === 'delete' ? '删除' : '覆盖';
      if (!await bridge.ask('确认' + verb + '「' + plan.path + '」？', '此操作将直接修改服务器上的文件。') || hostState !== bridge.getState()) return;
    }
    await bridge.call('theory_review', {id: hostState.id, ticket: plan.ticket, action});
    reviews.close();
    await reload(true);
  });
  const isRegistered = Boolean(hostState.id);
  const patchExplore = (update: (prev: ExploreState) => ExploreState) => {
    if (hostState !== bridge.getState()) return;
    ++refreshId.current;
    setData((prev) => {
      const next = update(prev);
      hostState.history = next;
      hostState.versions = next.versions;
      return next;
    });
  };
  // Sync and Explore can stay mounted simultaneously. Apply the confirmed
  // evidence list immediately, even if a later background refresh is offline.
  onMount(() => {
    hostState.onEvidenceSaved = (name: string, revision: string, leaf: ExploreState['leaves'][string]) => {
      patchExplore(prev => ({
        ...prev, revision,
        leaves: { ...prev.leaves, [name]: { ...leaf, conclusionDeferred: prev.leaves[name]?.conclusionDeferred } },
      }));
    };
    onCleanup(() => { delete hostState.onEvidenceSaved; });
  });
  const isShared = Boolean(hostState.shared);
  const head = createMemo(() => data().versions.length);
  const headEdition = createMemo(() => (head() > 0 ? data().versions[head() - 1] : null));
  const canEditMainline = createMemo(() => isRegistered && Boolean(data().allowed) && !isShared);
  const canEditExperiment = createMemo(
    () => !isShared && (data().role === 'full' || data().role === 'experiment' || (!data().role && !head())),
  );
  const pending = createMemo(() => data().role === 'pending');
  const body = () => {
    if (pending()) {
      return (
        <div class="km-pending-box">
          <h3>等待工作区管理员授权</h3>
          <p>当前设备尚未获得访问授权，请复制本机公钥发送给工作区管理员。</p>
          <button type="button" class="accent" onClick={() => bridge.guard(() => bridge.showDevice())}>
            查看本机公钥
          </button>
        </div>
      );
    }

    // Unregistered workspace graceful view: keeps experiment & chat management functional
    if (!isRegistered) {
      return (
        <div class="km-unregistered">
          <div class="km-unreg-banner">
            <span>工作区未注册，注册后可启用科研树、监控与同步。</span>
            <button type="button" class="km-btn-subtle" onClick={() => bridge.showTab('Settings')}>
              前往设置 →
            </button>
          </div>
          <div class="km-workbench-bar">
            <strong>实验列表</strong>
            {canEditExperiment() && (
              <button type="button" class="accent" onClick={() => setNewExpOpen(true)}>
                + 新建实验
              </button>
            )}
          </div>
          <div class="km-workbench-split is-narrow">
            <div class="km-tree-pane">
              <SpineLeafCanvas
                data={data()}
                chats={chats()}
                pins={pins()}
                running={running()}
                validOnly={false}
                viewMode="list"
                selected={selected()}
                onSelect={select}
              />
            </div>
            <div class="km-inspector-pane">
              <NodeInspector
                bridge={bridge}
                data={data()}
                chats={chats()}
                pins={pins()}
                running={running()}
                selected={selected()}
                onSelect={select}
                onReload={reload}
                onPatchExploreState={patchExplore}
                onOpenEvolution={() => {}}
              />
            </div>
          </div>
          {newExpOpen() && (
            <NewExperimentModal
              bridge={bridge}
              onClose={() => setNewExpOpen(false)}
              onCreated={async (exp) => {
                await reload(true);
                setSelected({
                  kind: 'leaf',
                  experiment: exp,
                  version: 0,
                });
              }}
            />
          )}
        </div>
      );
    }
    const effectiveMode = createMemo((): 'tree' | 'list' => (isNarrow() ? 'list' : viewPreference()));

    return (
      <div class="km-workbench">
        {/* Top Unified Toolbar */}
        <div class="km-workbench-bar">
          <div class="km-bar-left">
            <button
              type="button"
              class={`km-filter-pill ${validOnly() ? 'is-active' : ''}`}
              aria-pressed={validOnly()}
              onClick={() => setValidOnly(!validOnly())}
              title="仅显示主线与已纳入上下文的实验"
            >
              仅看已纳入
            </button>

            {!isNarrow() && (
              <div class="km-segmented" role="group" aria-label="科研树视图切换">
                <button
                  type="button"
                  class={viewPreference() === 'tree' ? 'is-active' : ''}
                  onClick={() => setViewPreference('tree')}
                >
                  树
                </button>
                <button
                  type="button"
                  class={viewPreference() === 'list' ? 'is-active' : ''}
                  onClick={() => setViewPreference('list')}
                >
                  紧凑列表
                </button>
              </div>
            )}

            <details
              ref={(el) => {
                occamRef.current = el;
              }}
              class="check-issues"
              hidden
            />
          </div>

          <div class="km-bar-right">
            {data().isAdmin && Boolean(data().pendingCount) && (
              <button
                type="button"
                class="km-badge-pink-btn"
                onClick={() => bridge.guard(() => bridge.manageAccess())}
              >
                待审批 {data().pendingCount}
              </button>
            )}

            {Boolean(data().plans?.length) && (
              <button type="button" class="km-btn-subtle is-pink" onClick={() => reviews.showModal()}>
                主线提案 {data().plans?.length}
              </button>
            )}
            {head() > 0 && data().draft && canEditMainline() && (
              <button
                type="button"
                class="km-btn-subtle is-pink"
                onClick={() => bridge.guard(() => bridge.editLine())}
              >
                核对草稿
              </button>
            )}

            {canEditExperiment() && (
              <button
                type="button"
                class="km-icon-btn"
                title="已归档的实验"
                aria-label="已归档的实验"
                onClick={() =>
                  bridge.guard(async () => {
                    await bridge.openArchivesDialog();
                    await reload(true);
                  })
                }
              >
                归档箱
              </button>
            )}

            {canEditMainline() && (
              <button
                type="button"
                class="km-btn-evo"
                onClick={() => setEvoModal('publish')}
              >
                {head() === 0 ? '发布主线 1' : '演进'}
              </button>
            )}

            {canEditExperiment() && (
              <button type="button" class="accent" onClick={() => setNewExpOpen(true)}>
                + 新建实验
              </button>
            )}
          </div>
        </div>

        <div class={`km-workbench-split ${isNarrow() ? 'is-narrow' : ''}`}>
          <div class="km-tree-pane">
            <SpineLeafCanvas
              data={data()}
              chats={isShared ? [] : chats()}
              pins={pins()}
              running={running()}
              validOnly={validOnly()}
              viewMode={effectiveMode()}
              compact={compactTree()}
              selected={selected()}
              onSelect={select}
              onProgress={head() > 0 && canEditExperiment()
                ? (version: number, name: string) => void bridge.guard(() => bridge.progressExperiment(version, name))
                : undefined}
              onCreateFirstMainline={canEditMainline() ? () => setEvoModal('publish') : undefined}
            />
          </div>
          <TreeDivider onCompact={setCompactTree} />
          <div class="km-inspector-pane">
            <NodeInspector
              bridge={bridge}
              data={data()}
              chats={chats()}
              pins={pins()}
              running={running()}
              selected={selected()}
              onSelect={select}
              onReload={reload}
              onPatchExploreState={patchExplore}
              onOpenEvolution={(m) => setEvoModal(m)}
            />
          </div>
        </div>

        <dialog ref={reviews} class="km-evo-dialog" aria-label="主线提案">
          <div class="km-evo-form">
            <header class="km-evo-header">
              <h3>主线提案</h3>
              <button class="km-evo-close" aria-label="关闭" onClick={() => reviews.close()}>✕</button>
            </header>
            <For each={data().plans}>{plan => {
              const next = plan.operation === 'next_edition';
              const advice = plan.operation === 'suggest_verdict';
              const stale = () => !!plan.revision && plan.revision !== data().revision;
              return <section class="km-inspector-block">
                <strong>{planLabels[plan.operation]}</strong>
                <div>{[plan.experiment?.replace(/^@mainline-/, '主线 '), plan.note, !plan.path && plan.target].filter(Boolean).join(' · ')}</div>
                {plan.requester && <small>申请方 · {plan.requester}（主线 {plan.edition}）</small>}
                {plan.path && <div style={{'overflow-wrap':'anywhere'}}>{plan.change
                  ? ({add:'添加',replace:'替换',rename:'重命名',delete:'删除'})[plan.change] + '附件 · '
                  : '覆盖文件 · '}{plan.path}{plan.change === 'rename' && ' → ' + plan.target}</div>}
                {plan.reason && <p style={{'white-space':'pre-wrap','overflow-wrap':'anywhere'}}>{plan.reason}</p>}
                {plan.operation === 'suggest_continuation' && <small>新建独立实验并引用来源记录，不复制文件、对话或任务。</small>}
                {plan.content && <p style={{'white-space':'pre-wrap','overflow-wrap':'anywhere'}}>{plan.content}</p>}
                {stale() && !advice && <small>科研树已变化，请重新拟定。</small>}
                <div class="km-evo-submit-group">
                  <button onClick={() => review(plan, 'discard')}>{advice ? '已阅' : '丢弃'}</button>
                  {!advice && !stale() && (next
                    ? <button class="accent" onClick={() => {
                        reviews.close();
                        setProposal(plan);
                        setEvoModal('publish');
                      }}>核对草稿</button>
                    : <button class="accent" onClick={() => review(plan, 'accept')}>
                        {plan.operation === 'request_history' ? '授权一小时' : plan.operation === 'suggest_continuation' ? '确认延续' : '确认'}
                      </button>)}
                </div>
              </section>;
            }}</For>
          </div>
        </dialog>
        {evoModal() && (
          <EvolutionModal
            bridge={bridge}
            data={data()}
            mode={evoModal()!}
            plan={proposal()}
            onClose={() => { setProposal(undefined); setEvoModal(null); }}
            onSuccess={async (ver) => {
              await reload(true);
              setSelected({
                kind: 'mainline',
                version: ver,
              });
            }}
          />
        )}

        {newExpOpen() && (
          <NewExperimentModal
            bridge={bridge}
            onClose={() => setNewExpOpen(false)}
            onCreated={async (exp) => {
              await reload(true);
              setSelected({
                kind: 'leaf',
                experiment: exp,
                version: data().versions.length,
              });
            }}
          />
        )}
      </div>
    );
  };
  return <Focus.Provider value={focus}>{body()}</Focus.Provider>;
}
