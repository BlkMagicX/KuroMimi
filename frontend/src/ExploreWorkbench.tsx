import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { EvolutionModal } from './EvolutionModal';
import { NewExperimentModal } from './NewExperimentModal';
import { NodeInspector } from './NodeInspector';
import { SpineLeafCanvas } from './SpineLeafCanvas';
import {
  ChatItem,
  ExploreState,
  HostBridge,
  PinsState,
  SelectedNode,
} from './types';

export interface ExploreWorkbenchProps {
  bridge: HostBridge;
  initialData: ExploreState;
  initialChats: ChatItem[];
  initialPins: PinsState;
  initialRunning: string[];
  initialExperiment?: string;
}

function TreeDivider({ onCompact }: { onCompact: (compact: boolean) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const divider = ref.current!;
    const split = divider.parentElement!;
    const tree = divider.previousElementSibling!;
    let share = 50;
    const move = (percent: number) => {
      const width = split.clientWidth - divider.offsetWidth;
      if (width <= 0 || !divider.offsetWidth) return;
      const min = Math.max(20, Math.ceil(100 * 270 / width));
      const max = Math.min(80, Math.floor(100 - 100 * 310 / width));
      share = Math.max(min, Math.min(max, percent));
      split.style.setProperty('--tree-share', share + 'fr');
      split.style.setProperty('--detail-share', (100 - share) + 'fr');
      divider.setAttribute('aria-valuemin', String(min));
      divider.setAttribute('aria-valuemax', String(max));
      divider.setAttribute('aria-valuenow', String(Math.round(share)));
    };
    divider.onpointerdown = e => {
      if (e.button !== 0 || !e.isPrimary) return;
      e.preventDefault();
      divider.setPointerCapture(e.pointerId);
    };
    divider.onpointermove = e => {
      if (!divider.hasPointerCapture(e.pointerId)) return;
      const rect = split.getBoundingClientRect();
      move(100 * (e.clientX - rect.left - divider.offsetWidth / 2) / (rect.width - divider.offsetWidth));
    };
    divider.ondblclick = () => move(50);
    divider.onkeydown = e => {
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Home') {
        e.preventDefault();
        move(e.key === 'Home' ? 50 : share + (e.key === 'ArrowLeft' ? -2 : 2));
      }
    };
    const observer = new ResizeObserver(entries => {
      for (const { target, contentRect } of entries) {
        if (!contentRect.width) continue;
        if (target === split) move(share);
        else onCompact(contentRect.width < 640);
      }
    });
    observer.observe(split);
    observer.observe(tree);
    return () => observer.disconnect();
  }, [onCompact]);
  return <div ref={ref} className="km-tree-divider" role="separator" tabIndex={0}
    aria-label="调整树与信息栏宽度" aria-orientation="vertical" />;
}

export function ExploreWorkbench({
  bridge,
  initialData,
  initialChats,
  initialPins,
  initialRunning,
  initialExperiment,
}: ExploreWorkbenchProps) {
  const [data, setData] = useState<ExploreState>(initialData);
  const [chats, setChats] = useState<ChatItem[]>(initialChats);
  const [pins, setPins] = useState<PinsState>(initialPins);
  const [running, setRunning] = useState<string[]>(initialRunning);
  const hostState = bridge.getState();
  const tab = hostState.exploreTab;
  const [validOnly, setValidOnly] = useState<boolean>(tab?.validOnly ?? false);
  const [paneWidth,setPaneWidth] = useState(() => document.getElementById('content')?.clientWidth || window.innerWidth);
  const isNarrow = paneWidth < 680;
  const [compactTree, setCompactTree] = useState(paneWidth < 1300);
  const [viewPreference, setViewPreference] = useState<'tree' | 'list'>(tab?.viewPreference ?? 'tree');
  const [evoModal, setEvoModal] = useState<'publish' | 'baseline' | null>(null);
  const [newExpOpen, setNewExpOpen] = useState(false);
  const occamRef = useRef<HTMLDetailsElement>(null);

  const computeDefaultSelection = (st: ExploreState, expHint?: string): SelectedNode => {
    const head = st.versions.length;
    if (expHint && (st.experiments || []).includes(expHint)) {
      return { kind: 'leaf', experiment: expHint, version: head };
    }
    if (head > 0) {
      return { kind: 'mainline', version: head };
    }
    if ((st.experiments || []).length > 0) {
      return { kind: 'leaf', experiment: st.experiments[0], version: 0 };
    }
    return { kind: 'goal' };
  };

  const [selected, setSelected] = useState<SelectedNode>(() => {
    const last: SelectedNode | undefined = tab?.selected;
    if (last?.kind === 'goal') return last;
    if (last?.kind === 'mainline' && initialData.versions[last.version - 1]) return last;
    if (last?.kind === 'leaf') {
      const edition = initialData.versions[last.version - 1];
      if (last.version === initialData.versions.length
        ? initialData.experiments.includes(last.experiment)
        : edition?.experiments?.includes(last.experiment) && !edition.archived?.includes(last.experiment)) return last;
    }
    return computeDefaultSelection(initialData, initialExperiment);
  });
  useEffect(() => {
    hostState.exploreTab = {selected, viewPreference, validOnly};
  }, [hostState, selected, viewPreference, validOnly]);

  useEffect(() => {
    const pane = document.getElementById('content');
    if(!pane)return;
    const observer=new ResizeObserver(()=>{if(pane.clientWidth)setPaneWidth(pane.clientWidth)});
    observer.observe(pane);
    return ()=>observer.disconnect();
  }, []);

  // Mount Occam background layout check into the toolbar disclosure slot
  useEffect(() => {
    const el = occamRef.current;
    const hostState = bridge.getState();
    if (!el || !hostState.id || hostState.shared) return;
    const timer = setTimeout(() => {
      if (el.isConnected && typeof (globalThis as any).backgroundChecks === 'function') {
        (globalThis as any).backgroundChecks(el);
      }
    }, 350);
    return () => clearTimeout(timer);
  }, [bridge, data.versions.length]);

  const refreshId = useRef(0);
  const reload = useCallback(
    async (silent = false) => {
      const hostState = bridge.getState();
      if (!hostState.id) {
        const res = await bridge.call('list_experiments');
        setData((prev) => ({
          ...prev,
          experiments: res.experiments || [],
          role: res.role || prev.role,
        }));
        setChats(res.chats || []);
        setPins(res.pins || { experiment: [], chat: [] });
        setRunning(res.running || []);
        return;
      }
      const ticket = ++refreshId.current;
      const runLoad = async () => {
        const [nextState, local] = await Promise.all([
          bridge.call('explore_state', { id: hostState.id, action: 'overview' }),
          bridge.call('chat_list'),
        ]);
        if(ticket !== refreshId.current || hostState !== bridge.getState()) return;
        hostState.history = nextState;
        hostState.versions = nextState.versions;
        hostState.experiments = nextState.experiments;
        hostState.pins = local.pins;
        hostState.running = nextState.running || [];
        setData(nextState);
        setChats(local.chats || []);
        setPins(local.pins || { experiment: [], chat: [] });
        setRunning(nextState.running || []);

        setSelected((prev) => {
          const head = nextState.versions.length;
          if (prev.kind === 'mainline') {
            if (prev.version >= 1 && prev.version <= head) return prev;
            return computeDefaultSelection(nextState);
          }
          if (prev.kind === 'leaf') {
            const existsInCurrent = (nextState.experiments || []).includes(prev.experiment);
            if (existsInCurrent) return { ...prev, version: head };
            const histVer = nextState.versions.find(
              (v: any) =>
                v.version < head &&
                (v.experiments || []).includes(prev.experiment) &&
                !(v.archived || []).includes(prev.experiment),
            );
            if (histVer) return { ...prev, version: histVer.version };
            return computeDefaultSelection(nextState);
          }
          return prev;
        });
      };
      if (silent) await runLoad();
      else await bridge.guard(runLoad);
    },
    [bridge],
  );

  // Expose imperative refresh hook for window focus & external mutations
  useEffect(() => {
    (globalThis as any).__kuromimiRefreshWorkbench = () => reload(true).catch(() => {});
    return () => {
      delete (globalThis as any).__kuromimiRefreshWorkbench;
    };
  }, [reload]);

  const isRegistered = Boolean(hostState.id);
  const patchExplore = (update: (prev: ExploreState) => ExploreState) => {
    if (hostState !== bridge.getState()) return;
    setData(prev => {
      const next = update(prev);
      hostState.history = next;
      hostState.versions = next.versions;
      return next;
    });
  };
  const isShared = Boolean(hostState.shared);
  const head = data.versions.length;
  const headEdition = head > 0 ? data.versions[head - 1] : null;
  const canEditMainline = isRegistered && Boolean(data.allowed) && !isShared;
  const canEditExperiment =
    !isShared &&
    (data.role === 'full' || data.role === 'experiment' || (!data.role && !head));

  if (data.role === 'pending') {
    return (
      <div className="km-pending-box">
        <h3>等待工作区管理员授权</h3>
        <p>当前设备尚未获得访问授权，请复制本机公钥发送给工作区管理员。</p>
        <button
          type="button"
          className="accent"
          onClick={() => bridge.guard(() => bridge.showDevice())}
        >
          查看本机公钥
        </button>
      </div>
    );
  }

  // Unregistered workspace graceful view: keeps experiment & chat management functional
  if (!isRegistered) {
    return (
      <div className="km-unregistered">
        <div className="km-unreg-banner">
          <span>工作区未注册，注册后可启用科研树、监控与同步。</span>
          <button
            type="button"
            className="km-btn-subtle"
            onClick={() => bridge.showTab('Settings')}
          >
            前往设置 →
          </button>
        </div>
        <div className="km-workbench-bar">
          <strong>实验列表</strong>
          {canEditExperiment && (
            <button
              type="button"
              className="accent"
              onClick={() => setNewExpOpen(true)}
            >
              + 新建实验
            </button>
          )}
        </div>
        <div className="km-workbench-split is-narrow">
          <div className="km-tree-pane">
            <SpineLeafCanvas
              data={data}
              chats={chats}
              pins={pins}
              running={running}
              validOnly={false}
              viewMode="list"
              selected={selected}
              onSelect={setSelected}
            />
          </div>
          <div className="km-inspector-pane">
            <NodeInspector
              bridge={bridge}
              data={data}
              chats={chats}
              pins={pins}
              running={running}
              selected={selected}
              onSelect={setSelected}
              onReload={reload}
              onPatchExploreState={patchExplore}
              onOpenEvolution={() => {}}
            />
          </div>
        </div>
        {newExpOpen && (
          <NewExperimentModal
            bridge={bridge}
            onClose={() => setNewExpOpen(false)}
            onCreated={async (exp) => {
              await reload(true);
              setSelected({ kind: 'leaf', experiment: exp, version: 0 });
            }}
          />
        )}
      </div>
    );
  }

  const effectiveMode: 'tree' | 'list' = isNarrow ? 'list' : viewPreference;
  const backfillBaseline = head === 1 && !headEdition?.baseline;

  return (
    <div className="km-workbench">
      {/* Top Unified Toolbar */}
      <div className="km-workbench-bar">
        <div className="km-bar-left">
          <button
            type="button"
            className={`km-filter-pill ${validOnly ? 'is-active' : ''}`}
            aria-pressed={validOnly}
            onClick={() => setValidOnly(!validOnly)}
            title="仅显示主线与已纳入上下文的实验"
          >
            仅看已纳入
          </button>

          {!isNarrow && (
            <div className="km-segmented" role="group" aria-label="科研树视图切换">
              <button
                type="button"
                className={viewPreference === 'tree' ? 'is-active' : ''}
                onClick={() => setViewPreference('tree')}
              >
                树
              </button>
              <button
                type="button"
                className={viewPreference === 'list' ? 'is-active' : ''}
                onClick={() => setViewPreference('list')}
              >
                紧凑列表
              </button>
            </div>
          )}

          <details ref={occamRef} className="check-issues" hidden />
        </div>

        <div className="km-bar-right">
          {data.isAdmin && Boolean(data.pendingCount) && (
            <button
              type="button"
              className="km-badge-pink-btn"
              onClick={() => bridge.guard(() => bridge.manageAccess())}
            >
              待审批 {data.pendingCount}
            </button>
          )}

          {head > 0 && data.draft && canEditMainline && (
            <button
              type="button"
              className="km-btn-subtle is-pink"
              onClick={() => bridge.guard(() => bridge.editLine())}
            >
              核对草稿
            </button>
          )}

          {canEditExperiment && (
            <button
              type="button"
              className="km-icon-btn"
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

          {canEditMainline && (
            <button
              type="button"
              className="km-btn-evo"
              onClick={() => setEvoModal(backfillBaseline ? 'baseline' : 'publish')}
            >
              {head === 0 ? '发布主线 1' : backfillBaseline ? '补齐实验底座' : '演进'}
            </button>
          )}

          {canEditExperiment && (
            <button
              type="button"
              className="accent"
              onClick={() => setNewExpOpen(true)}
            >
              + 新建实验
            </button>
          )}
        </div>
      </div>

      <div className={`km-workbench-split ${isNarrow ? 'is-narrow' : ''}`}>
        <div className="km-tree-pane">
          <SpineLeafCanvas
            data={data}
            chats={chats}
            pins={pins}
            running={running}
            validOnly={validOnly}
            viewMode={effectiveMode}
            compact={compactTree}
            selected={selected}
            onSelect={setSelected}
            onCreateFirstMainline={
              canEditMainline ? () => setEvoModal('publish') : undefined
            }
          />
        </div>
        <TreeDivider onCompact={setCompactTree} />
        <div className="km-inspector-pane">
          <NodeInspector
            bridge={bridge}
            data={data}
            chats={chats}
            pins={pins}
            running={running}
            selected={selected}
            onSelect={setSelected}
            onReload={reload}
            onPatchExploreState={patchExplore}
            onOpenEvolution={(m) => setEvoModal(m)}
          />
        </div>
      </div>

      {evoModal && (
        <EvolutionModal
          bridge={bridge}
          data={data}
          mode={evoModal}
          onClose={() => setEvoModal(null)}
          onSuccess={async (ver) => {
            await reload(true);
            setSelected({ kind: 'mainline', version: ver });
          }}
        />
      )}

      {newExpOpen && (
        <NewExperimentModal
          bridge={bridge}
          onClose={() => setNewExpOpen(false)}
          onCreated={async (exp) => {
            await reload(true);
            setSelected({ kind: 'leaf', experiment: exp, version: data.versions.length });
          }}
        />
      )}
    </div>
  );
}
