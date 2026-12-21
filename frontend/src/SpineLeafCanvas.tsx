import { useFocus } from './focus';
import { createMemo, onCleanup } from 'solid-js';
import { ChatItem, ExploreState, PinsState, SelectedNode, VERDICT_META } from './types';
import {
  buildEditionGroups,
  computeTreeGeometry,
  evidenceLayout,
  nameLines,
  contextFlow,
  type PositionedLeaf,
} from './treeLayout';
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

// Keep gestures local to the canvas so moving it never rerenders the nodes.
function treeViewport() {
  const focus = useFocus();
  const pose = { current: focus.pose };
  return (stage: HTMLDivElement) => {
    const view = pose.current;
    const paint = () => {
      stage.style.setProperty('--pan-x', view.x + 'px');
      stage.style.setProperty('--pan-y', view.y + 'px');
      stage.style.setProperty('--zoom', String(view.zoom));
    };
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? stage.clientHeight : 1;
      const zoom = Math.min(4, Math.max(0.25, view.zoom * Math.exp(-e.deltaY * unit * 0.002)));
      if (zoom === view.zoom) return;
      const rect = stage.getBoundingClientRect();
      const ratio = zoom / view.zoom;
      view.x += (e.clientX - rect.left - rect.width / 2 - view.x) * (1 - ratio);
      view.y += (e.clientY - rect.top - rect.height / 2 - view.y) * (1 - ratio);
      view.zoom = zoom;
      paint();
    };
    let travel = 0;
    let lastX = 0,
      lastY = 0;
    stage.onpointerdown = (e) => {
      if (
        !e.isPrimary ||
        e.button !== 0 ||
        (e.target as Element).closest('[role="treeitem"],[role="button"]')
      )
        return;
      e.preventDefault();
      travel = 0;
      lastX = e.clientX;
      lastY = e.clientY;
      stage.setPointerCapture(e.pointerId);
      stage.classList.add('is-panning');
    };
    stage.onpointermove = (e) => {
      if (!stage.hasPointerCapture(e.pointerId)) return;
      travel += Math.abs(e.clientX - lastX) + Math.abs(e.clientY - lastY);
      view.x += e.clientX - lastX;
      view.y += e.clientY - lastY;
      lastX = e.clientX;
      lastY = e.clientY;
      paint();
    };
    stage.onpointerup = (e) => {
      if (stage.hasPointerCapture(e.pointerId) && travel < 4) focus.reset();
    };
    stage.onlostpointercapture = () => stage.classList.remove('is-panning');
    stage.ondblclick = () => {
      view.x = view.y = 0;
      view.zoom = 1;
      paint();
    };
    stage.addEventListener('wheel', wheel, {
      passive: false,
    });
    paint();
    onCleanup(() => stage.removeEventListener('wheel', wheel));
  };
}
export function SpineLeafCanvas(props: SpineLeafCanvasProps) {
  const viewport = treeViewport();
  const focus = useFocus();
  const expanded = createMemo(() => {
    const open = new Set(focus.expanded());
    const refs = focus.refs();
    if (refs && props.selected.kind !== 'goal') {
      const limit = props.selected.version;
      for (const edition of props.data.versions) {
        if (edition.version > limit) continue;
        for (const name of edition.version === props.data.versions.length ? props.data.experiments : edition.experiments) {
          const leaf = props.data.leaves[name];
          if (leaf?.verdict !== 'pruned' && (edition.version === limit || leaf?.included) &&
              leaf?.evidence?.some(path => refs.has('f:' + path))) open.add(name);
        }
      }
    }
    return open;
  }, new Set<string>(), { equals: (a, b) => a.size === b.size && [...a].every(name => b.has(name)) });
  const layout = createMemo(() =>
    props.viewMode === 'list'
      ? {
          groups: buildEditionGroups(props.data, props.chats, props.pins, props.running, props.validOnly),
        }
      : {
          geo: computeTreeGeometry(
            props.data,
            props.chats,
            props.pins,
            props.running,
            props.validOnly,
            props.compact,
            expanded(),
          ),
        },
  );
  const scene = () => {
    if (layout().groups) {
      const groups = layout().groups!;
      const goalSelected = createMemo(() => focus.focused() && props.selected.kind === 'goal');
      const trimmedGoal = (props.data.goal || '').trim();
      return (
        <div class="km-compact-tree">
          <div class={`km-list-goal-row ${goalSelected() ? 'is-selected' : ''}`}>
            <button
              type="button"
              class="km-list-goal-btn"
              onClick={() => {
                props.onSelect({
                  kind: 'goal',
                });
              }}
            >
              <div class="km-list-goal-body">
                <small>研究目标</small>
                {trimmedGoal && <strong>{trimmedGoal}</strong>}
              </div>
            </button>
          </div>
          {groups.map((g) => {
            const spineSelected = createMemo(
              () => props.selected.kind === 'mainline' && props.selected.version === g.version,
            );
            const theoryKey = `@mainline-${g.version}`;
            const theoryCount = props.chats.filter((c) => c.experiment === theoryKey).length;
            return (
              <section class={`km-list-edition ${g.isHead ? 'is-head' : ''}`}>
                <div class="km-list-spine-wrap">
                  <button
                    type="button"
                    class={`km-list-spine ${spineSelected() ? 'is-selected' : ''} ${g.isHead ? 'is-head' : ''}`}
                    onClick={() =>
                      g.version > 0
                        ? props.onSelect({
                            kind: 'mainline',
                            version: g.version,
                          })
                        : props.onCreateFirstMainline?.()
                    }
                  >
                    <span class={`km-spine-dot ${g.isHead ? 'is-head' : ''}`} />
                    <div class="km-list-spine-text">
                      <div class="km-list-spine-head">
                        <strong>{g.version > 0 ? `主线 ${g.version}` : '未建主线'}</strong>
                        {g.isHead && g.version > 0 && <span class="km-badge-pink">当前</span>}
                        {g.edition?.date && <small>{g.edition.date}</small>}
                        {theoryCount > 0 && <small>{theoryCount} 对话</small>}
                      </div>
                      {g.summary && <span class="km-list-summary">{g.summary}</span>}
                    </div>
                  </button>
                </div>

                {g.leaves.length > 0 && (
                  <div class="km-list-leaves">
                    {g.leaves
                      .filter((item) => item.meta.verdict !== 'pruned')
                      .map((item) => {
                        const vm = VERDICT_META[item.meta.verdict];
                        const isSel = createMemo(
                          () => props.selected.kind === 'leaf' && props.selected.experiment === item.name,
                        );
                        return (
                          <button
                            type="button"
                            class={`km-list-leaf verdict-${item.meta.verdict} ${isSel() ? 'is-selected' : ''}`}
                            onClick={() =>
                              props.onSelect({
                                kind: 'leaf',
                                experiment: item.name,
                                version: g.version,
                              })
                            }
                          >
                            <span class={`km-verdict-tag verdict-${item.meta.verdict}`}>{vm.short}</span>
                            <div class="km-list-leaf-main">
                              <div class="km-list-leaf-title">
                                <strong title={item.name}>{item.name}</strong>
                                {item.running && <span class="km-run-dot" title="任务运行中" />}
                                {item.meta.evidence.length > 0 && (
                                  <span class="km-mini-ev">{item.meta.evidence.length} 证据</span>
                                )}
                                {item.chatCount > 0 && <small>{item.chatCount} 对话</small>}
                              </div>
                            </div>
                          </button>
                        );
                      })}

                    {g.leaves
                      .filter((item) => item.meta.verdict === 'pruned')
                      .map((item) => {
                        const isSel = createMemo(
                          () => props.selected.kind === 'leaf' && props.selected.experiment === item.name,
                        );
                        return (
                          <button
                            type="button"
                            class={`km-list-leaf verdict-pruned ${isSel() ? 'is-selected' : ''}`}
                            onClick={() =>
                              props.onSelect({
                                kind: 'leaf',
                                experiment: item.name,
                                version: g.version,
                              })
                            }
                          >
                            <span class="km-verdict-tag verdict-pruned">剪枝</span>
                            <div class="km-list-leaf-main">
                              <div class="km-list-leaf-title">
                                <strong title={item.name}>{item.name}</strong>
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
    const geo = layout().geo!;
    const flow = createMemo(() =>
      contextFlow(geo, props.data, props.selected, focus.refs(), !focus.focused(), expanded()),
    );
    const limit = () => (props.selected.kind === 'goal' ? 0 : props.selected.version);
    const paths = createMemo(
      () => {
        const found = new Set<string>();
        for (const leaf of geo.leaves) {
          if (
            leaf.verdict === 'pruned' ||
            leaf.version > limit() ||
            (!leaf.included && leaf.version < limit())
          )
            continue;
          for (const path of leaf.evidence) if (focus.refs()?.has('f:' + path)) found.add(path);
        }
        return found;
      },
      new Set<string>(),
      { equals: (a, b) => a.size === b.size && [...a].every((p) => b.has(p)) },
    );
    const files = createMemo(() => evidenceLayout(geo, expanded()));
    const hiding = new Set<string>();
    function collapse(name: string) {
      if (hiding.has(name)) return;
      const visible = focus.expanded().has(name);
      if (visible && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
        const group = [...document.querySelectorAll<SVGGElement>('.km-file')].filter(
          (e) => e.dataset.owner === name,
        );
        hiding.add(name);
        Promise.allSettled(
          group.map(
            (g) => g.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 220, fill: 'forwards' }).finished,
          ),
        ).then(() => {
          hiding.delete(name);
          if (focus.expanded().has(name)) focus.toggle(name);
        });
      } else focus.toggle(name);
    }
    const sourceManual = (n: number) => focus.refs()?.get('v:' + n) === 'manual';
    const routeOnlyManual = createMemo(() => {
      const refs = focus.refs();
      if (!refs) return false;
      const target = props.selected.kind === 'leaf' ? 'e:' + props.selected.experiment : 'v:' + limit();
      return [...refs].every(([k, v]) => k === target || v === 'manual');
    });
    const manual = (name: string) =>
      focus.refs()?.get('e:' + name) === 'manual' ||
      props.data.leaves[name]?.evidence?.some((p) => paths().has(p));
    const related = createMemo(
      () => new Set([...flow().branches].map((b) => b.experiment).concat(flow().arcs.map((a) => a.source))),
    );
    const dim = (version: number, name?: string, pruned = false) => {
      if (!focus.focused() || props.selected.kind === 'goal') return pruned ? 0.65 : 1;
      if (name && props.selected.kind === 'leaf' && name === props.selected.experiment) return 1;
      if (pruned || version > limit()) return 0.15;
      if (name) return related().has(name) ? 1 : version === limit() ? 0.65 : 0.35;
      if (version === limit()) return 1;
      if (evolution()) return version === limit() - 1 ? 0.65 : 0.35;
      const refs = focus.refs();
      return (
        refs
          ? refs.has('v:' + version)
          : (props.data.contextLimits?.[limit()]?.spine.includes(version) ?? true)
      )
        ? 1
        : 0.35;
    };
    function openFile(leaf: PositionedLeaf, path: string) {
      props.onSelect({ kind: 'leaf', version: leaf.version, experiment: leaf.experiment });
      focus.show({ name: leaf.experiment, path });
    }
    const evolution = createMemo(() =>
      focus.focused() &&
      !focus.dialog() &&
      props.selected.kind === 'mainline' &&
      props.selected.doc === 'evolution.md' &&
      props.selected.version > 1
        ? props.data.versions[props.selected.version - 1]
        : undefined,
    );
    const basis = createMemo(() => new Set(evolution()?.basis));
    const highlighted = (leaf: PositionedLeaf) =>
      leaf.included &&
      (!evolution() || (leaf.version === evolution()!.version - 1 && basis().has(leaf.experiment)));
    const goalSelected = createMemo(() => focus.focused() && props.selected.kind === 'goal');
    const hasGoal = Boolean(geo.goal.goal);
    const goalLine = hasGoal ? fitByPx(geo.goal.goal, 14, geo.goal.w - 36) : '';
    const goalRectH = geo.goal.h;
    return (
      <div class="km-svg-stage">
        <div class="km-svg-scroll" ref={viewport}>
          <svg
            class="km-tree-svg"
            viewBox={`0 0 ${geo.width} ${geo.height}`}
            style={{
              'min-width': '0',
              'max-width': geo.width * 0.87 + 'px',
            }}
            role="tree"
            aria-label="科研树"
          >
            <defs>
              <marker
                id="km-link-end"
                markerUnits="userSpaceOnUse"
                orient="auto"
                markerWidth="10"
                markerHeight="10"
                refX="10"
                refY="5"
              >
                <circle cx="5" cy="5" r="3.7" fill="#fff" stroke="#bfc1c8" stroke-width="1.3" />
              </marker>
            </defs>

            {flow().arcs.map(({ source, d }) => (
              <path
                class={`km-flow km-peer-flow${manual(source) ? ' km-manual' : ''}`}
                marker-end="url(#km-link-end)"
                data-source={source}
                d={d}
              />
            ))}
            {geo.stems.map(({ x, joint, center, branches }) => {
              const lit = branches.filter(highlighted);
              const incoming = branches.filter((b) => flow().branches.has(b));
              const focus = flow().target && branches.includes(flow().target!) ? flow().target : undefined;
              const high = Math.min(center, incoming[0]?.spineY ?? center, focus?.spineY ?? center);
              const low = Math.max(center, incoming.at(-1)?.spineY ?? center, focus?.spineY ?? center);
              const stemFlow = focus && incoming.length
                ? 'M ' + x + ' ' + high + ' V ' + focus.spineY + ' M ' + x + ' ' + low + ' V ' + focus.spineY +
                  ' M ' + joint + ' ' + center + ' H ' + x
                : focus
                ? `M ${joint} ${center} H ${x} V ${focus.spineY}`
                : incoming.length
                  ? `M ${x} ${high} V ${center} H ${joint} M ${x} ${low} V ${center}`
                  : '';
              const top = Math.min(center, lit[0]?.spineY ?? center);
              const bottom = Math.max(center, lit.at(-1)?.spineY ?? center);
              return (
                <g>
                  <path
                    class="km-svg-stem"
                    d={`M ${x} ${branches[0].spineY} V ${Math.min(top, high)} M ${x} ${branches.at(-1)!.spineY} V ${Math.max(bottom, low)}`}
                  />
                  <path
                    class={`km-svg-stem ${lit.length ? 'is-highlighted' : ''}`}
                    d={
                      stemFlow
                        ? `M ${x} ${Math.min(top, high)} V ${high} M ${x} ${Math.max(bottom, low)} V ${low}`
                        : `M ${joint} ${center} H ${x} M ${x} ${top} V ${bottom}`
                    }
                  />
                  {stemFlow && <path class="km-flow" d={stemFlow} />}
                </g>
              );
            })}
            {geo.leaves.map((leaf) => {
              const direction = createMemo(() =>
                leaf === flow().target
                  ? ' km-flow'
                  : flow().branches.has(leaf)
                    ? ' km-flow km-reverse' + (manual(leaf.experiment) ? ' km-manual' : '')
                    : '',
              );
              const x1 = leaf.spineX;
              const y1 = leaf.spineY;
              const x2 = leaf.side === 'right' ? leaf.x : leaf.x + leaf.w;
              const y2 = leaf.y + leaf.h / 2;
              const dx = (x2 - x1) * 0.52;
              const d = leaf.bundled
                ? `M ${x1} ${y1} Q ${x1} ${y2} ${x1 + Math.sign(dx) * 9} ${y2} H ${x2}`
                : `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
              return (
                <path
                  d={d}
                  classList={{ 'km-manual': leaf === flow().target && routeOnlyManual() }}
                  class={`km-svg-branch side-${leaf.side} ${highlighted(leaf) ? 'is-highlighted' : leaf.included ? 'is-muted' : ''}${direction()}`}
                  marker-end="url(#km-link-end)"
                />
              );
            })}

            {/* 3. Directed upward Spine edges */}
            {geo.spineEdges.map((edge) => {
              const direction = createMemo(() =>
                edge.toVersion === 'goal'
                  ? flow().goal
                    ? ' km-flow km-reverse'
                    : ''
                  : edge.fromVersion >= flow().first && edge.toVersion <= flow().last
                    ? ' km-flow'
                    : '',
              );
              const midY = (edge.y1 + edge.y2) / 2;
              const isEvolution = typeof edge.toVersion === 'number' && edge.toVersion > 1;
              const targetVer = typeof edge.toVersion === 'number' ? edge.toVersion : 0;
              const isEvoSelected = createMemo(() => evolution()?.version === targetVer);
              const toggleEvolution = () =>
                props.onSelect({
                  kind: 'mainline',
                  version: targetVer,
                  doc: isEvoSelected() ? 'mainline.md' : 'evolution.md',
                });
              return (
                <g>
                  <line
                    x1={edge.x}
                    y1={edge.y1}
                    x2={edge.x}
                    y2={edge.y2}
                    class={`km-svg-spine-line${direction()}${direction() && (sourceManual(edge.fromVersion) || routeOnlyManual()) ? ' km-manual' : ''}`}
                    marker-end="url(#km-link-end)"
                  />
                  {isEvolution && (
                    <g
                      class={`km-svg-evo-pill ${isEvoSelected() ? 'is-selected' : ''}`}
                      transform={`translate(${edge.x}, ${midY})`}
                      onClick={toggleEvolution}
                      aria-pressed={isEvoSelected()}
                      aria-label={`主线 ${edge.fromVersion} 到 ${targetVer} 的演进依据`}
                      role="button"
                      tabindex={0}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          toggleEvolution();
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
              class={`km-svg-goal ${goalSelected() ? 'is-selected' : ''}`}
              opacity={!focus.focused() || goalSelected() || flow().goal ? 1 : 0.35}
              transform={`translate(${geo.goal.x}, ${geo.goal.y})`}
              onClick={() => {
                props.onSelect({
                  kind: 'goal',
                });
              }}
              role="treeitem"
              aria-selected={goalSelected()}
              tabindex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  props.onSelect({
                    kind: 'goal',
                  });
                }
              }}
            >
              <rect width={geo.goal.w} height={goalRectH} rx="12" class="km-node-card" />
              {hasGoal && (
                <text x="16" y={goalRectH / 2 - 9.5} dominant-baseline="central" class="km-goal-caption">
                  研究目标
                </text>
              )}
              <text
                x="16"
                y={goalRectH / 2 + (hasGoal ? 8.5 : 0)}
                dominant-baseline="central"
                class="km-goal-title"
              >
                {hasGoal ? goalLine : '研究目标'}
              </text>
            </g>

            {/* 5. Mainline Spine Nodes */}
            {geo.spines.map((sp) => {
              const isSel = createMemo(
                () =>
                  focus.focused() &&
                  props.selected.kind === 'mainline' &&
                  props.selected.version === sp.version,
              );
              const current = sp.isHead && sp.version > 0;
              const summaryLine = sp.summary ? fitByPx(sp.summary, 13, sp.w - 44) : '';
              const row1Y = sp.h / 2 - (summaryLine ? 9 : 0);
              return (
                <g
                  class={`km-svg-spine-node ${current ? 'is-head' : ''} ${isSel() ? 'is-selected' : ''}`}
                  opacity={dim(sp.version)}
                  aria-current={current ? 'step' : undefined}
                  transform={`translate(${sp.x}, ${sp.y})`}
                  onClick={() =>
                    sp.version > 0
                      ? props.onSelect({
                          kind: 'mainline',
                          version: sp.version,
                        })
                      : props.onCreateFirstMainline?.()
                  }
                  role="treeitem"
                  aria-selected={isSel()}
                  tabindex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      if (sp.version > 0)
                        props.onSelect({
                          kind: 'mainline',
                          version: sp.version,
                        });
                      else props.onCreateFirstMainline?.();
                    }
                  }}
                >
                  <rect width={sp.w} height={sp.h} rx="12" class="km-node-card" />
                  <circle cx="18" cy={row1Y} r="4" class="km-spine-indicator" />
                  <text x="30" y={row1Y} dominant-baseline="central" class="km-node-heading">
                    {sp.version > 0 ? `主线 ${sp.version}` : '发布主线 1'}
                  </text>
                  {!sp.isHead && sp.date && (
                    <text
                      x={sp.w - 14}
                      y={row1Y}
                      text-anchor="end"
                      dominant-baseline="central"
                      class="km-node-meta"
                    >
                      {sp.date.slice(5)}
                    </text>
                  )}
                  {summaryLine && (
                    <text x="30" y={sp.h / 2 + 11} dominant-baseline="central" class="km-node-sub">
                      {summaryLine}
                    </text>
                  )}
                </g>
              );
            })}

            {/* 6. Leaf Nodes */}
            {geo.leaves.map((leaf) => {
              const isSel = createMemo(
                () =>
                  focus.focused() &&
                  props.selected.kind === 'leaf' &&
                  props.selected.experiment === leaf.experiment,
              );
              const vm = VERDICT_META[leaf.verdict];
              const pruned = leaf.verdict === 'pruned';
              const tagW = vm.short.length >= 3 ? 46 : 34;
              const top = (leaf.h - 34 - (leaf.titleLines.length - 1) * 18) / 2;
              const badgeY = top + 8.5;
              const metaText = leaf.evidence.length
                ? `${leaf.evidence.length} 证据`
                : leaf.chatCount && !pruned
                  ? `${leaf.chatCount} 对话`
                  : '';
              const toggle = () => {
                if (!leaf.evidence.some((p) => paths().has(p))) collapse(leaf.experiment);
              };
              return (
                <g
                  class={`km-svg-leaf-node side-${leaf.side} verdict-${leaf.verdict} ${isSel() ? 'is-selected' : ''}`}
                  opacity={dim(leaf.version, leaf.experiment, pruned)}
                  style={{
                    transform: `translate(${leaf.x}px, ${leaf.y}px)`,
                  }}
                  onClick={() =>
                    props.onSelect({
                      kind: 'leaf',
                      experiment: leaf.experiment,
                      version: leaf.version,
                    })
                  }
                  role="treeitem"
                  aria-label={leaf.experiment}
                  aria-selected={isSel()}
                  tabindex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      props.onSelect({
                        kind: 'leaf',
                        experiment: leaf.experiment,
                        version: leaf.version,
                      });
                    }
                  }}
                >
                  <title>{leaf.experiment}</title>
                  <rect width={leaf.w} height={leaf.h} rx="12" class="km-node-card" />
                  <rect
                    x="12"
                    y={top}
                    width={tagW}
                    height="17"
                    rx="8.5"
                    class={`km-svg-verdict-bg verdict-${leaf.verdict}`}
                  />
                  <text
                    x={12 + tagW / 2}
                    y={badgeY}
                    text-anchor="middle"
                    dominant-baseline="central"
                    class={`km-leaf-badge verdict-${leaf.verdict}`}
                  >
                    {vm.short}
                  </text>
                  {leaf.running && <circle cx={leaf.w - 14} cy={badgeY} r="4" class="km-svg-run-dot" />}
                  {metaText && (
                    <text
                      x={leaf.running ? leaf.w - 24 : leaf.w - 12}
                      y={badgeY}
                      text-anchor="end"
                      dominant-baseline="central"
                      class="km-node-meta"
                      role={leaf.evidence.length ? 'button' : undefined}
                      tabindex={leaf.evidence.length ? 0 : undefined}
                      aria-expanded={
                        leaf.evidence.length
                          ? focus.expanded().has(leaf.experiment) || leaf.evidence.some((p) => paths().has(p))
                          : undefined
                      }
                      onClick={(e) => {
                        if (leaf.evidence.length) {
                          e.stopPropagation();
                          toggle();
                        }
                      }}
                      onKeyDown={(e) => {
                        if (leaf.evidence.length && ['Enter', ' '].includes(e.key)) {
                          e.stopPropagation();
                          e.preventDefault();
                          toggle();
                        }
                      }}
                    >
                      {fitByPx(metaText, 12, leaf.w - tagW - (leaf.running ? 40 : 28))}
                    </text>
                  )}
                  {leaf.titleLines.map((line, i) => (
                    <text x="12" y={top + 26.5 + i * 18} dominant-baseline="central" class="km-leaf-title">
                      {line}
                    </text>
                  ))}
                </g>
              );
            })}
            {files().map(({ leaf, path, x, y, d }) => {
              const name = path.split('/').pop() || path;
              const icon = /\.(png|webp|jpe?g)$/i.test(name)
                ? 'M1 12l4-5 3 3 2-2 3 4 M9 4h2'
                : /\.(csv|tsv|xlsx)$/i.test(name)
                  ? 'M1 5H13M1 9H13M6 1V13'
                  : 'M4 5H10M4 8H10';
              const pick = () => openFile(leaf, path);
              return (
                <g
                  class="km-file"
                  data-owner={leaf.experiment}
                  opacity={
                    paths().has(path) ? 1 : dim(leaf.version, leaf.experiment, leaf.verdict === 'pruned')
                  }
                >
                  <path
                    class={paths().has(path) ? 'km-flow km-manual km-reverse' : 'km-file-line'}
                    d={d}
                    marker-end="url(#km-link-end)"
                  />
                  <g
                    role="treeitem"
                    tabindex={0}
                    aria-label={path}
                    transform={`translate(${x},${y - 14})`}
                    classList={{ 'is-selected': focus.preview()?.path === path }}
                    onClick={pick}
                    onKeyDown={(e) => {
                      if (['Enter', ' '].includes(e.key)) {
                        e.preventDefault();
                        pick();
                      }
                    }}
                  >
                    <title>{path}</title>
                    <rect class="km-node-card" width="170" height="28" rx="8" />
                    <path
                      transform="translate(9,7)"
                      d={'M1 1H13V13H1Z ' + icon}
                      fill="none"
                      stroke="var(--sub)"
                      stroke-width="1.2"
                    />
                    <text x="30" y="14" dominant-baseline="central">
                      {nameLines(name, 132, true)[0]}
                    </text>
                  </g>
                </g>
              );
            })}
          </svg>
        </div>
      </div>
    );
  };
  return <>{scene()}</>;
}
