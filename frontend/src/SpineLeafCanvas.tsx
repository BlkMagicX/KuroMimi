import { useMemo } from 'preact/hooks';
import {
  ChatItem,
  ExploreState,
  PinsState,
  SelectedNode,
  VERDICT_META,
} from './types';
import { buildEditionGroups, computeTreeGeometry } from './treeLayout';

export interface SpineLeafCanvasProps {
  data: ExploreState;
  chats: ChatItem[];
  pins: PinsState;
  running: string[];
  validOnly: boolean;
  viewMode: 'tree' | 'list';
  compact?: boolean;
  selected: SelectedNode;
  onSelect: (node: SelectedNode) => void;
  onCreateFirstMainline?: () => void;
}

function cleanSingleLine(text: string): string {
  return (text || '')
    .replace(/^#+\s*/gm, '')
    .replace(/[*_`~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function fitByPx(raw: string, fontSize: number, maxPx: number): string {
  const clean = cleanSingleLine(raw);
  if (!clean) return '';
  const chars = Array.from(clean);
  const charWidth = (ch: string) => (ch.charCodeAt(0) > 0xff ? fontSize * 1.03 : fontSize * 0.58);
  let total = 0;
  for (const ch of chars) total += charWidth(ch);
  if (total <= maxPx) return clean;
  const budget = Math.max(fontSize, maxPx - fontSize * 1.1);
  let used = 0;
  const out: string[] = [];
  for (const ch of chars) {
    const w = charWidth(ch);
    if (used + w > budget) break;
    out.push(ch);
    used += w;
  }
  return out.join('') + '…';
}

export function SpineLeafCanvas({
  data,
  chats,
  pins,
  running,
  validOnly,
  viewMode,
  compact=false,
  selected,
  onSelect,
  onCreateFirstMainline,
}: SpineLeafCanvasProps) {
  const layout = useMemo(() => viewMode === 'list'
    ? { groups: buildEditionGroups(data, chats, pins, running, validOnly) }
    : { geo: computeTreeGeometry(data, chats, pins, running, validOnly, compact) },
    [viewMode, data, chats, pins, running, validOnly,compact]);
  if (layout.groups) {
    const groups = layout.groups;
    const goalSelected = selected.kind === 'goal';
    const trimmedGoal = (data.goal || '').trim();
    return (
      <div className="km-compact-tree">
          <div className={`km-list-goal-row ${goalSelected ? 'is-selected' : ''}`}>
            <button
              type="button"
              className="km-list-goal-btn"
              onClick={() => {
                onSelect({ kind: 'goal' });
              }}
            >
              <div className="km-list-goal-body">
                <small>研究目标</small>
                {trimmedGoal && <strong>{trimmedGoal}</strong>}
              </div>
            </button>
          </div>
        {groups.map((g) => {
          const spineSelected =
            selected.kind === 'mainline' && selected.version === g.version;
          const theoryKey = `@mainline-${g.version}`;
          const theoryCount = chats.filter((c) => c.experiment === theoryKey).length;
          return (
            <section
              key={`m-${g.version}`}
              className={`km-list-edition ${g.isHead ? 'is-head' : ''}`}
            >
              <div className="km-list-spine-wrap">
                <button
                  type="button"
                  className={`km-list-spine ${spineSelected ? 'is-selected' : ''} ${
                    g.isHead ? 'is-head' : ''
                  }`}
                  onClick={() =>
                    g.version > 0
                      ? onSelect({ kind: 'mainline', version: g.version })
                      : onCreateFirstMainline?.()
                  }
                >
                  <span className={`km-spine-dot ${g.isHead ? 'is-head' : ''}`} />
                  <div className="km-list-spine-text">
                    <div className="km-list-spine-head">
                      <strong>{g.version > 0 ? `主线 ${g.version}` : '未建主线'}</strong>
                      {g.isHead && g.version > 0 && <span className="km-badge-pink">当前</span>}
                      {g.edition?.date && <small>{g.edition.date}</small>}
                      {theoryCount > 0 && <small>{theoryCount} 对话</small>}
                    </div>
                    {g.summary && <span className="km-list-summary">{g.summary}</span>}
                  </div>
                </button>
              </div>

              {(g.rightLeaves.length > 0 || g.leftLeaves.length > 0) && (
                <div className="km-list-leaves">
                  {g.rightLeaves.map((item) => {
                    const vm = VERDICT_META[item.meta.verdict];
                    const isSel =
                      selected.kind === 'leaf' && selected.experiment === item.name;
                    const sub = fitByPx(item.conclusion || item.meta.hypothesis, 11.5, 240);
                    return (
                      <button
                        key={item.name}
                        type="button"
                        className={`km-list-leaf verdict-${item.meta.verdict} ${
                          isSel ? 'is-selected' : ''
                        }`}
                        onClick={() =>
                          onSelect({
                            kind: 'leaf',
                            experiment: item.name,
                            version: g.version,
                          })
                        }
                      >
                        <span className={`km-verdict-tag verdict-${item.meta.verdict}`}>
                          {vm.short}
                        </span>
                        <div className="km-list-leaf-main">
                          <div className="km-list-leaf-title">
                            <strong>{item.name}</strong>
                            {item.running && <span className="km-run-dot" title="任务运行中" />}
                            {item.meta.evidence.length > 0 && (
                              <span className="km-mini-ev">{item.meta.evidence.length} 证据</span>
                            )}
                            {item.chatCount > 0 && <small>{item.chatCount} 对话</small>}
                          </div>
                          {sub && <span className="km-list-leaf-sub">{sub}</span>}
                        </div>
                      </button>
                    );
                  })}

                  {g.leftLeaves.map((item) => {
                    const isSel =
                      selected.kind === 'leaf' && selected.experiment === item.name;
                    return (
                      <button
                        key={item.name}
                        type="button"
                        className={`km-list-leaf verdict-pruned ${
                          isSel ? 'is-selected' : ''
                        }`}
                        onClick={() =>
                          onSelect({
                            kind: 'leaf',
                            experiment: item.name,
                            version: g.version,
                          })
                        }
                      >
                        <span className="km-verdict-tag verdict-pruned">剪枝</span>
                        <div className="km-list-leaf-main">
                          <div className="km-list-leaf-title">
                            <strong>{item.name}</strong>
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </section>
          );
        })}
      </div>
    );
  }

  const geo = layout.geo!;
  const goalSelected = selected.kind === 'goal';
  const hasGoal = Boolean(geo.goal.goal);
  const goalLine = hasGoal ? fitByPx(geo.goal.goal, 12.5, geo.goal.w - 36) : '';
  const goalRectH = geo.goal.h;

  return (
    <div className="km-svg-stage">
      <div className="km-svg-scroll">
        <svg
          key={compact ? "compact" : "wide"}
          className="km-tree-svg"
          viewBox={`0 0 ${geo.width} ${geo.height}`}
          style={{ minWidth: 0, maxWidth: `clamp(${geo.width}px, ${100 * geo.width / geo.height}cqh, ${geo.width * 1.45}px)` }}
          role="tree"
          aria-label="科研树"
        >
          <defs>
            <marker
              id="km-arrow-spine"
              viewBox="0 0 10 10"
              refX="7"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M1 1.5 L8 5 L1 8.5" fill="none" stroke="var(--sub)" stroke-width="1.6" />
            </marker>
            <marker
              id="km-arrow-pink"
              viewBox="0 0 10 10"
              refX="7"
              refY="5"
              markerWidth="6.5"
              markerHeight="6.5"
              orient="auto-start-reverse"
            >
              <path d="M1 1.5 L8 5 L1 8.5" fill="none" stroke="#FF85B4" stroke-width="1.8" />
            </marker>
            <marker
              id="km-arrow-causal"
              viewBox="0 0 10 10"
              refX="7"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M1 1.5 L8 5 L1 8.5" fill="none" stroke="#C5A3ED" stroke-width="1.7" />
            </marker>
          </defs>

          {/* 1. Causal convergence arcs (#C5A3ED) */}
          {geo.causalArcs.map((arc) => {
            const dy = Math.max(28, Math.abs(arc.y1 - arc.y2) * 0.55);
            const d = `M ${arc.x1} ${arc.y1} C ${arc.x1 - 12} ${arc.y1 - dy}, ${arc.x2 + 34} ${
              arc.y2 + dy * 0.45
            }, ${arc.x2} ${arc.y2}`;
            return (
              <path
                key={`basis-${arc.toVersion}-${arc.fromExperiment}`}
                d={d}
                className={`km-svg-causal-arc ${arc.isSupport ? 'is-support' : ''}`}
                marker-end="url(#km-arrow-causal)"
              />
            );
          })}

          {/* 2. Branch curves from Spine outward to Left & Right leaves */}
          {geo.leaves.map((leaf) => {
            const x1 = leaf.spineX;
            const y1 = leaf.spineY;
            const x2 = leaf.side === 'right' ? leaf.x : leaf.x + leaf.w;
            const y2 = leaf.y + leaf.h / 2;
            const dx = (x2 - x1) * 0.52;
            const d = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
            return (
              <path
                key={`branch-${leaf.version}-${leaf.experiment}`}
                d={d}
                className={`km-svg-branch side-${leaf.side} verdict-${leaf.verdict}`}
              />
            );
          })}

          {/* 3. Directed upward Spine edges */}
          {geo.spineEdges.map((edge) => {
            const midY = (edge.y1 + edge.y2) / 2;
            const isEvolution = typeof edge.toVersion === 'number' && edge.toVersion > 1;
            const targetVer = typeof edge.toVersion === 'number' ? edge.toVersion : 0;
            const isEvoSelected =
              isEvolution &&
              selected.kind === 'mainline' &&
              selected.version === targetVer &&
              selected.doc === 'evolution.md';
            return (
              <g key={`edge-${edge.fromVersion}-${String(edge.toVersion)}`}>
                <line
                  x1={edge.x}
                  y1={edge.y1 - 2}
                  x2={edge.x}
                  y2={edge.y2 + 5}
                  className={`km-svg-spine-line ${edge.isToHead ? 'is-head' : ''}`}
                  marker-end={edge.isToHead ? 'url(#km-arrow-pink)' : 'url(#km-arrow-spine)'}
                />
                {isEvolution && (
                  <g
                    className={`km-svg-evo-pill ${isEvoSelected ? 'is-selected' : ''}`}
                    transform={`translate(${edge.x}, ${midY})`}
                    onClick={() =>
                      onSelect({
                        kind: 'mainline',
                        version: targetVer,
                        doc: 'evolution.md',
                      })
                    }
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onSelect({
                          kind: 'mainline',
                          version: targetVer,
                          doc: 'evolution.md',
                        });
                      }
                    }}
                  >
                    <rect x="-24" y="-10" width="48" height="20" rx="10" />
                    <text x="0" y="0" text-anchor="middle" dominant-baseline="central">
                      演进
                    </text>
                  </g>
                )}
              </g>
            );
          })}

          {/* 4. Top Research Goal Node */}
          <g
            className={`km-svg-goal ${goalSelected ? 'is-selected' : ''}`}
            transform={`translate(${geo.goal.x}, ${geo.goal.y})`}
            onClick={() => {
              onSelect({ kind: 'goal' });
            }}
            role="treeitem"
            aria-selected={goalSelected}
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onSelect({ kind: 'goal' });
              }
            }}
          >
            <rect width={geo.goal.w} height={goalRectH} rx="12" className="km-node-card" />
            {hasGoal && (
              <text x="16" y={goalRectH / 2 - 9.5} dominant-baseline="central" className="km-goal-caption">
                研究目标
              </text>
            )}
            <text x="16" y={goalRectH / 2 + (hasGoal ? 8.5 : 0)}
              dominant-baseline="central" className="km-goal-title">
              {hasGoal ? goalLine : '研究目标'}
            </text>
          </g>

          {/* 5. Mainline Spine Nodes */}
          {geo.spines.map((sp) => {
            const isSel = selected.kind === 'mainline' && selected.version === sp.version;
            const summaryLine = sp.summary ? fitByPx(sp.summary, 11.5, sp.w - 44) : '';
            const row1Y = sp.h / 2 - (summaryLine ? 9 : 0);
            return (
              <g
                key={`spine-${sp.version}`}
                className={`km-svg-spine-node ${sp.isHead ? 'is-head' : ''} ${
                  isSel ? 'is-selected' : ''
                }`}
                transform={`translate(${sp.x}, ${sp.y})`}
                onClick={() =>
                  sp.version > 0
                    ? onSelect({ kind: 'mainline', version: sp.version })
                    : onCreateFirstMainline?.()
                }
                role="treeitem"
                aria-selected={isSel}
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    if (sp.version > 0) onSelect({ kind: 'mainline', version: sp.version });
                    else onCreateFirstMainline?.();
                  }
                }}
              >
                <rect width={sp.w} height={sp.h} rx="12" className="km-node-card" />
                <circle
                  cx="18"
                  cy={row1Y}
                  r="4"
                  className={`km-spine-indicator ${sp.isHead ? 'is-head' : ''}`}
                />
                <text
                  x="30"
                  y={row1Y}
                  dominant-baseline="central"
                  className="km-node-heading"
                >
                  {sp.version > 0 ? `主线 ${sp.version}` : '发布主线 1'}
                </text>
                {sp.isHead && sp.version > 0 && (
                  <g transform={`translate(${sp.w - 50}, ${row1Y - 9})`}>
                    <rect width="38" height="18" rx="9" className="km-pill-pink" />
                    <text
                      x="19"
                      y="9"
                      text-anchor="middle"
                      dominant-baseline="central"
                      className="km-pill-pink-text"
                    >
                      当前
                    </text>
                  </g>
                )}
                {!sp.isHead && sp.date && (
                  <text
                    x={sp.w - 14}
                    y={row1Y}
                    text-anchor="end"
                    dominant-baseline="central"
                    className="km-node-meta"
                  >
                    {sp.date.slice(5)}
                  </text>
                )}
                {summaryLine && (
                  <text x="30" y={sp.h / 2 + 11} dominant-baseline="central" className="km-node-sub">
                    {summaryLine}
                  </text>
                )}
              </g>
            );
          })}

          {/* 6. Leaf Nodes (Right valid/active + Left pruned) */}
          {geo.leaves.map((leaf) => {
            const isSel =
              selected.kind === 'leaf' && selected.experiment === leaf.experiment;
            const vm = VERDICT_META[leaf.verdict];
            const isLeft = leaf.side === 'left';
            const tagW = vm.short.length >= 3 ? 46 : 34;
            const titleText = fitByPx(leaf.experiment, 13, leaf.w - 24);
            const snippet = isLeft
              ? ''
              : fitByPx(leaf.conclusion || leaf.hypothesis, 11.5, leaf.w - 24);
            // Center the badge, name and optional summary as one block.
            const top = (leaf.h - (snippet ? 50 : 34)) / 2;
            const badgeY = top + 8.5;
            const metaText = isLeft
              ? ''
              : [
                  leaf.evidence.length ? `${leaf.evidence.length} 证据` : '',
                  leaf.chatCount ? `${leaf.chatCount} 对话` : '',
                ]
                  .filter(Boolean)
                  .join(' · ');

            return (
              <g
                key={`leaf-${leaf.version}-${leaf.experiment}`}
                className={`km-svg-leaf-node side-${leaf.side} verdict-${leaf.verdict} ${
                  isSel ? 'is-selected' : ''
                }`}
                style={{ transform: `translate(${leaf.x}px, ${leaf.y}px)` }}
                onClick={() =>
                  onSelect({
                    kind: 'leaf',
                    experiment: leaf.experiment,
                    version: leaf.version,
                  })
                }
                role="treeitem"
                aria-selected={isSel}
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelect({
                      kind: 'leaf',
                      experiment: leaf.experiment,
                      version: leaf.version,
                    });
                  }
                }}
              >
                <rect width={leaf.w} height={leaf.h} rx="12" className="km-node-card" />
                <rect
                  x="12"
                  y={top}
                  width={tagW}
                  height="17"
                  rx="8.5"
                  className={`km-svg-verdict-bg verdict-${leaf.verdict}`}
                />
                <text
                  x={12 + tagW / 2}
                  y={badgeY}
                  text-anchor="middle"
                  dominant-baseline="central"
                  className={`km-leaf-badge verdict-${leaf.verdict}`}
                >
                  {vm.short}
                </text>
                {leaf.running && (
                  <circle cx={leaf.w - 14} cy={badgeY} r="4" className="km-svg-run-dot" />
                )}
                {metaText && (
                  <text
                    x={leaf.running ? leaf.w - 24 : leaf.w - 12}
                    y={badgeY}
                    text-anchor="end"
                    dominant-baseline="central"
                    className="km-node-meta"
                  >
                    {fitByPx(metaText,10.5,leaf.w-tagW-(leaf.running?40:28))}
                  </text>
                )}
                <text
                  x="12"
                  y={top + 26.5}
                  dominant-baseline="central"
                  className="km-leaf-title"
                >
                  {titleText}
                </text>
                {snippet && (
                  <text x="12" y={top + 43} dominant-baseline="central" className="km-node-sub">
                    {snippet}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}
