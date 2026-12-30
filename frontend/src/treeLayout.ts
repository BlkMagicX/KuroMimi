import { displayExperiment } from './experimentIdentity';
import {
  ChatItem,
  EditionInfo,
  ExploreState,
  LeafMeta,
  PinsState,
  SelectedNode,
  Verdict,
  normalizeLeaf,
} from './types';

export interface PositionedGoal {
  x: number;
  y: number;
  w: number;
  h: number;
  goal: string;
}

export interface PositionedSpine {
  version: number; // 0 if unversioned workspace
  isHead: boolean;
  date: string;
  recent: string[];
  title: string;
  baseline: boolean;
  totalLeaves: number;
  validCount: number;
  anomalyCount: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PositionedLeaf {
  experiment: string;
  titleLines: string[];
  contentTop: number;
  version: number;
  side: 'left' | 'right';
  verdict: Verdict;
  included: boolean;
  hypothesis: string;
  conclusion: string;
  evidence: string[];
  chatCount: number;
  recent: string[];
  pinned: boolean;
  running: boolean;
  x: number;
  y: number;
  w: number;
  h: number;
  spineX: number;
  spineY: number;
  parent?: string;
  hasChildren: boolean;
  depth: number;
  fileCenter?: number;
}

export interface SpineEdge {
  fromVersion: number;
  toVersion: number | 'goal';
  x: number;
  y1: number; // bottom (earlier)
  y2: number; // top (later)
}

export interface TreeGeometry {
  width: number;
  height: number;
  spineX: number;
  fileWidth: number;
  gutter: number;
  goal: PositionedGoal;
  spines: PositionedSpine[]; // ordered top (Mn) to bottom (M1) for painting, causal links run upward
  leaves: PositionedLeaf[];
  spineEdges: SpineEdge[];
}

export function recentFirst(data: ExploreState, names: string[]) {
  return [...names].sort(
    (a, b) =>
      (data.leaves?.[b]?.modified || 0) - (data.leaves?.[a]?.modified || 0) ||
      a.localeCompare(b, 'zh-CN', { numeric: true }),
  );
}

export interface EditionGroup {
  version: number;
  isHead: boolean;
  edition: EditionInfo | null;
  recent: string[];
  leaves: Array<{
    name: string;
    parent?: string;
    hasChildren: boolean;
    depth: number;
    meta: LeafMeta;
    conclusion: string;
    chatCount: number;
    recent: string[];
    pinned: boolean;
    running: boolean;
  }>;
  allNonArchived: string[];
}

export function buildEditionGroups(
  data: ExploreState,
  chats: ChatItem[],
  pins: PinsState,
  running: string[],
  validOnly: boolean,
  folded = new Set<string>(),
): EditionGroup[] {
  const pinnedSet = new Set(pins?.experiment || []);
  const runningSet = new Set(running || []);
  // Sort a copy so the inspector can keep its own pin order.
  const byExperiment = new Map<string, ChatItem[]>();
  const chatLabel = (c: ChatItem) => (c.note?.trim() || c.title?.trim() || '未命名对话').split(/\r?\n/, 1)[0];
  const visible = chats.filter(c => c.state !== 'archived' && c.state !== 'deleted');
  visible.sort((a, b) => (a.activityRank ?? Number.MAX_SAFE_INTEGER) - (b.activityRank ?? Number.MAX_SAFE_INTEGER));
  for (const chat of visible) {
    const group = byExperiment.get(chat.experiment) ?? [];
    group.push(chat);
    byExperiment.set(chat.experiment, group);
  }

  const versions = data.versions || [];
  const groups: EditionGroup[] = [];
  // Paint from the current edition down to the oldest one.
  for (const edition of versions.length ? [...versions].reverse() : [null]) {
    const version = edition?.version ?? 0;
    const isHead = version === versions.length;
    const source = isHead ? data : edition;
    const archived = new Set(source?.archived || []);
    const allNonArchived = (source?.experiments || []).filter((name) => !archived.has(name));
    const leaves: EditionGroup['leaves'] = [];
    for (const name of recentFirst(data, allNonArchived)) {
      const meta = normalizeLeaf(data.leaves?.[name]);
      if (validOnly && !meta.included) continue;
      const scoped = (byExperiment.get(name) ?? []).filter(c =>
        c.edition == null ? isHead : c.edition === version);
      leaves.push({
        name,
        depth: 0,
        hasChildren: false,
        meta,
        conclusion: meta.summary || data.conclusions?.[name] || '',
        chatCount: scoped.length,
        recent: scoped.map(chatLabel),
        pinned: pinnedSet.has(name),
        running: isHead && meta.verdict !== 'pruned' && runningSet.has(name),
      });
    }
    groups.push({
      version,
      isHead,
      edition,
      recent: (byExperiment.get('@mainline-' + version) ?? [])
        .filter(c => c.edition == null || c.edition === version).map(chatLabel),
      leaves: stageRows(leaves, version, folded),
      allNonArchived,
    });
  }
  return groups;
}

// Both views use one preorder. Only a verified same-edition edge can move a
// card away from the trunk. Missing or filtered parents leave independent roots.
function stageRows(items: EditionGroup['leaves'], version: number, folded: Set<string>) {
  type Row = EditionGroup['leaves'][number];
  const index = new Map(items.map(item => [item.name, item]));
  const next = new Map<string, Row[]>();
  const roots: Row[] = [];
  for (const row of items) {
    const link = row.meta.continuation;
    const parent = link?.relation === 'progress' && link.version === version && index.get(link.source);
    if (!parent || !parent.meta.experimentId || parent.meta.experimentId !== row.meta.continuedFrom || parent === row) {
      roots.push(row);
      continue;
    }
    row.parent = parent.name;
    parent.hasChildren = true;
    if (!next.has(parent.name)) next.set(parent.name, []);
    next.get(parent.name)!.push(row);
  }
  const order: Row[] = [];
  // Avoid recursion so a long chain never consumes the JS call stack.
  const pending = roots.reverse();
  while (pending.length) {
    const row = pending.pop()!;
    order.push(row);
    if (folded.has(row.name)) continue;
    const children = next.get(row.name) || [];
    for (let i = children.length - 1; i >= 0; i--) {
      children[i].depth = row.depth + 1;
      pending.push(children[i]);
    }
  }
  return order;
}

// Preserve literal names and grapheme clusters. Reserve the end for run IDs
// and file extensions when the whole label cannot fit.
const measure = document.createElement('canvas').getContext('2d')!;
const segments = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
export function nameLines(name: string, width: number, file = false): string[] {
  measure.font = (file ? '400 12px ' : '600 14px ') + getComputedStyle(document.documentElement).fontFamily;
  const fits = (s: string) => measure.measureText(s).width <= width - 2;
  if (fits(name)) return [name];
  const parts = Array.from(segments.segment(name), s => s.segment);
  let first = '';
  if (!file) {
    for (const ch of parts) {
      if (!fits(first + ch)) break;
      first += ch;
    }
    // Prefer a separator over cutting through a word, provided the suffix fits.
    const split = Math.max(first.lastIndexOf('_'), first.lastIndexOf('-'), first.lastIndexOf(' ')) + 1;
    if (split && fits(name.slice(split))) return [name.slice(0, split), name.slice(split)];
    if (fits(name.slice(first.length))) return [first, name.slice(first.length)];
  }
  let head = '', tail = '';
  for (let i = 0; i < parts.length; i++) {
    const end = !file || i % 2 === 0;
    const left = end ? head : head + parts[Math.floor(i / 2)];
    const right = end ? parts[parts.length - 1 - (file ? i / 2 : i)] + tail : tail;
    if (!fits(left + '…' + right)) break;
    head = left;
    tail = right;
  }
  const last = head + '…' + tail;
  return file ? [last] : [first, last];
}

const PORT_GAP = 10;
const CARD_CORNER = 6;
const PORT_RESERVE = 2 * (CARD_CORNER + 2 * PORT_GAP);
const FILE_MARGIN = 16;
const FILE_STEP = 40;

export function computeTreeGeometry(
  data: ExploreState,
  chats: ChatItem[],
  pins: PinsState,
  running: string[],
  validOnly: boolean,
  compact = false,
  expanded = new Set<string>(),
  folded = new Set<string>(),
): TreeGeometry {
  const groups = buildEditionGroups(data, chats, pins, running, validOnly, folded);
  const SPINE_W = compact ? 154 : 204;
  const GOAL_W = compact ? 188 : 264;
  const LEAF_W = compact ? 202 : 272;
  const PRUNED_W = compact ? 112 : 172;
  const LEAF_GAP_Y = 12;
  const BAND_GAP_Y = 40;
  const BRANCH_GAP_X = compact ? 48 : 84;
  const fileWidth = compact ? 170 : 242;
  const gutter = compact ? 80 : 120;
  // Reserve file space only on sides that can open, independent of expansion.
  const padding = { left: 24, right: 24 };
  const goalText = (data.goal || '').trim();

  // Alternate the pruned column by edition. Inclusion only changes the branch highlight.
  const extent = { left: GOAL_W / 2, right: GOAL_W / 2 };
  const rows = groups.map((group) => {
    const prunedOnLeft = group.version === 0 || group.version % 2 === 1;
    const heights = { left: 0, right: 0 };
    type Slot = {
      item: EditionGroup['leaves'][number];
      titleLines: string[];
      w: number;
      h: number;
      contentTop: number;
      side: 'left' | 'right';
      distance: number;
      top: number;
      height: number;
      files: number;
      children: Slot[];
    };
    const index = new Map<string, Slot>();
    for (const original of group.leaves) {
      // Cut only the visual edge crossing the spine. Keep the actual ancestry
      // for compact mode, source navigation and chat highlights.
      const pruned = original.meta.verdict === 'pruned';
      const side = pruned === prunedOnLeft ? 'left' : 'right';
      const priorSlot = original.parent ? index.get(original.parent) : undefined;
      const parent = priorSlot?.side === side ? priorSlot : undefined;
      const item = { ...original, parent: parent?.item.name, depth: parent ? parent.item.depth+1 : 0 };
      const w = pruned ? PRUNED_W : LEAF_W;
      const titleLines = nameLines(displayExperiment(data,item.name,group.version), w - 24);
      const fileCount = expanded.has(item.name) ? item.meta.evidence.length : 0;
      const prior = item.meta.continuation && item.meta.continuation.version < group.version;
      const card = (prior ? 20 : 0) + (pruned ? 50 : 56) + item.recent.length * 25 + (titleLines.length - 1) * 18;
      const h = Math.max(card, fileCount ? (fileCount - 1) * PORT_GAP + PORT_RESERVE : 0);
      const distance = (parent ? parent.distance + parent.w : SPINE_W / 2) + BRANCH_GAP_X;
      const slot: Slot = { item, side, w, h, titleLines, contentTop: (h - card) / 2,
        distance, top: 0, height: 0, files: fileCount * FILE_STEP, children: [] };
      index.set(item.name, slot);
      parent?.children.push(slot);
      extent[side] = Math.max(extent[side], distance + w);
      if (item.meta.evidence.length) padding[side] = FILE_MARGIN + fileWidth + gutter;
      else if (!pruned) padding[side] = Math.max(padding[side], compact ? 54 : 80);
    }
    const items = [...index.values()];
    // A stage's files occupy their own slot above its children. Measure
    // subtrees from the outside in, then place them from the trunk out.
    for (let i = items.length - 1; i >= 0; i--) {
      const node = items[i];
      let used = node.files;
      for (const child of node.children) {
        child.top = used ? used + LEAF_GAP_Y : 0;
        used = child.top + child.height;
      }
      node.height = Math.max(node.h, used);
      for (const child of node.children) child.top += (node.height - used) / 2;
    }
    for (const node of items) {
      if (node.item.parent) {
        node.top += index.get(node.item.parent)!.top;
      } else {
        const { side } = node;
        node.top = heights[side] ? heights[side] + LEAF_GAP_Y : 0;
        heights[side] = node.top + node.height;
      }
    }
    return { group, items, heights };
  });
  const spineX = padding.left + extent.left;
  const width = spineX + extent.right + padding.right;
  const GOAL_H = goalText ? 54 : 38;
  const goalY = 20 + GOAL_H / 2;
  const goal: PositionedGoal = {
    x: spineX - GOAL_W / 2,
    y: goalY - GOAL_H / 2,
    w: GOAL_W,
    h: GOAL_H,
    goal: goalText,
  };

  let nextY = goal.y + goal.h + 42;
  const spines: PositionedSpine[] = [];
  const leaves: PositionedLeaf[] = [];

  for (const { group: g, items, heights } of rows) {
    const spineH = 44 + g.recent.length * 25;
    const band = Math.max(spineH, heights.left, heights.right);
    const centerY = nextY + band / 2;
    nextY += band + BAND_GAP_Y;

    let validCount = 0;
    let anomalyCount = 0;
    for (const n of g.allNonArchived) {
      const meta = normalizeLeaf(data.leaves?.[n]);
      if (meta.included) validCount++;
      if (meta.verdict === 'anomaly') anomalyCount++;
    }

    const spineNode: PositionedSpine = {
      version: g.version,
      isHead: g.isHead,
      date: g.edition?.date || '',
      recent: g.recent,
      title: g.edition?.title || '',
      baseline: Boolean(g.edition?.baseline),
      totalLeaves: g.allNonArchived.length,
      validCount,
      anomalyCount,
      x: spineX - SPINE_W / 2,
      y: centerY - spineH / 2,
      w: SPINE_W,
      h: spineH,
    };
    spines.push(spineNode);
    for (const side of ['left', 'right'] as const) {
      const row = items.filter((item) => item.side === side);
      const direction = side === 'right' ? 1 : -1;
      const joint = spineX + (direction * SPINE_W) / 2;
      const top = centerY - heights[side] / 2;
      const parentByName = new Map<string, PositionedLeaf>();
      const roots = row.filter(n => !n.item.parent);
      const parentCount = new Map(row.map(n => [n.item.name, n.children.length]));
      const ports = new Map<string, number>();
      for (const { item, w, h, top: offset, height, distance, titleLines, contentTop, children, files } of row) {
        const parent = item.parent ? parentByName.get(item.parent) : undefined;
        const i = ports.get(item.parent || '') || 0;
        ports.set(item.parent || '', i + 1);
        const last = (parent ? parentCount.get(parent.experiment)! : roots.length) - 1;
        const origin = parent ? parent.y + parent.h / 2 : centerY;
        const gap = (parent?.h ?? spineH) - 14;
        const withFiles = parent?.fileCenter != null;
        const step = Math.min(10, gap / Math.max(1, withFiles ? last * 2 : last));
        const positioned: PositionedLeaf = {
          titleLines, contentTop, version: g.version, side, w, h,
          experiment: item.name,
          parent: item.parent,
          depth: item.depth,
          hasChildren: item.hasChildren,
          verdict: item.meta.verdict,
          included: item.meta.included,
          hypothesis: item.meta.hypothesis,
          conclusion: item.conclusion,
          evidence: item.meta.evidence,
          chatCount: item.chatCount,
          recent: item.recent,
          pinned: item.pinned,
          running: item.running,
          x: spineX + direction * distance - (side === 'left' ? w : 0),
          y: top + offset + (height - h) / 2,
          fileCenter: children.length && files ? top + offset + files / 2 : undefined,
          spineX: parent ? parent.x + (direction > 0 ? parent.w : 0) : joint,
          spineY: origin + (i - (withFiles ? 0 : last / 2)) * step,
        };
        parentByName.set(item.name, positioned);
        leaves.push(positioned);
      }

    }
  }

  // Upward spine edges: M1 -> M2 -> ... -> Mn -> Goal
  const spineEdges: SpineEdge[] = [];
  if (spines.length > 0) {
    const topSpine = spines[0];
    spineEdges.push({
      fromVersion: topSpine.version,
      toVersion: 'goal',
      x: spineX,
      y1: topSpine.y,
      y2: goal.y + goal.h,
    });
    for (let i = spines.length - 1; i > 0; i--) {
      const lower = spines[i];
      const upper = spines[i - 1];
      spineEdges.push({
        fromVersion: lower.version,
        toVersion: upper.version,
        x: spineX,
        y1: lower.y,
        y2: upper.y + upper.h,
      });
    }
  }

  const height = nextY - BAND_GAP_Y + 20;
  return {
    width,
    height,
    spineX,
    fileWidth,
    gutter,
    goal,
    spines,
    leaves,
    spineEdges,
  };
}

// Both layers use the same band of ports. Files take the middle of the
// card and context arcs use the remaining space on either side.
function filePorts(leaf: PositionedLeaf, expanded: Set<string>) {
  const count = expanded.has(leaf.experiment) ? leaf.evidence.length : 0;
  const step = count > 1 ? Math.min(18, (leaf.h - PORT_RESERVE) / (count - 1)) : 0;
  return { step, radius: count ? step * (count - 1) / 2 : 0 };
}

// Route shared history once along the trunk. Peers join the focus on its outer side.
// Resolve identities against the edition membership, not the visible geometry.
// A filtered or folded card must not change the origin of a stage.
export function experimentPath(data: ExploreState, selected: SelectedNode, refs?: Map<string, string>) {
  const path = new Set<string>();
  if (selected.kind !== 'leaf') return path;
  let name = selected.experiment;
  let version = selected.version;
  const visited = new Set<string>();
  while (!visited.has(name)) {
    visited.add(name);
    if (!refs || refs.has('e:' + name)) path.add(name);
    const row = data.leaves[name];
    const link = row?.continuation;
    if (!link || !row.continuedFrom || data.leaves[link.source]?.experimentId !== row.continuedFrom) break;
    if (data.contextSchema === 2) {
      if (!link.references || link.version < 1 || link.version > version ||
          (link.version === version) !== (link.relation === 'progress')) break;
      const group = link.version === data.versions.length ? data : data.versions[link.version - 1];
      if (!group?.experiments?.includes(link.source) || group.archived?.includes(link.source)) break;
    } else if (link.relation !== 'progress' || link.version !== version) break;
    name = link.source;
    version = link.version;
  }
  return path;
}

export function contextFlow(
  geo: TreeGeometry,
  data: ExploreState,
  selected: SelectedNode,
  refs?: Map<string, string>,
  global = false,
  expanded = new Set<string>(),
) {
  const branches = new Set<PositionedLeaf>();
  const forward = new Set<PositionedLeaf>();
  const arcs: Array<{ source: string; d: string; terminal: boolean }> = [];
  const target =
    selected.kind === 'leaf'
      ? geo.leaves.find((l) => l.version === selected.version && l.experiment === selected.experiment)
      : undefined;
  const empty = { branches, forward, arcs, target: undefined, first: Infinity, last: -1, goal: false };
  // Experiment preview combines verified ancestry with available results.
  // A chat instead projects recorded sources only, even for an empty receipt.
  if (!global && target && (data.contextSchema === 2 || target.parent || target.hasChildren)) {
    const path = experimentPath(data, selected, refs);
    for (const leaf of geo.leaves) {
      if (path.has(leaf.experiment) && (leaf !== target || !refs)) forward.add(leaf);
    }
    if (!refs && (data.contextSchema !== 2 || target.verdict === 'pruned'))
      return { ...empty, target, first: target.version, last: target.version,
      goal: !!data.goal && target.version === data.versions.length };
  }
  if (
    global ||
    selected.kind === 'goal' ||
    (selected.kind === 'leaf' && (!target || target.verdict === 'pruned'))
  )
    return !global && target?.verdict === 'pruned' ? { ...empty, target } : empty;

  const last = selected.version;
  const edition = data.versions[last - 1];
  const evolution = !refs && selected.kind === 'mainline' && selected.doc === 'evolution.md' && last > 1;
  // A mainline snapshot's size cap does not constrain on-demand card access.
  const preview = target && data.contextSchema === 2;
  const limit = preview ? undefined : data.contextLimits?.[last];
  const focused = target && limit?.byFocus[target.experiment];
  const names = evolution ? edition?.basis || [] : Array.isArray(focused) ? focused : limit?.sources;
  const allowed = names && new Set(names);
  const inherited =
    refs &&
    [...refs.keys()]
      .filter((k) => k.startsWith('v:'))
      .map((k) => Number(k.slice(2)))
      .filter((n) => n <= last);
  let first = inherited
    ? Math.min(last, ...inherited)
    : evolution
      ? last - 1
      : limit
        ? Math.min(last, ...limit.spine)
        : preview ? last : 1;
  for (const leaf of forward) first = Math.min(first, leaf.version);

  // A stage column blocks the return lane. Use the trunk beyond that row
  // instead of drawing a peer arc over another experiment or its children.
  let aboveBarrier = -Infinity, belowBarrier = Infinity;
  if (target) for (const leaf of geo.leaves) {
    if (leaf.version !== last || leaf.side !== target.side || !leaf.parent) continue;
    if (leaf.y < target.y) aboveBarrier = Math.max(aboveBarrier, leaf.y);
    else belowBarrier = Math.min(belowBarrier, leaf.y);
  }
  const peers: PositionedLeaf[] = [];
  for (const leaf of geo.leaves) {
    if (
      leaf === target || forward.has(leaf) ||
      leaf.verdict === 'pruned' ||
      leaf.version > last ||
      (!leaf.included && leaf.version < last)
    )
      continue;
    if (refs) {
      if (!refs.has('e:' + leaf.experiment) && !leaf.evidence.some((p) => refs.has('f:' + p))) continue;
    } else if (!leaf.included || !data.conclusions?.[leaf.experiment]?.trim()) continue;
    if (evolution && leaf.version >= last) continue;
    // Mainline nodes show membership. Only conversations project delivery receipts.
    if (!refs && (target || evolution) && allowed && !allowed.has(leaf.experiment)) continue;
    if (target && leaf.version === last && leaf.side === target.side &&
        !target.parent && !target.hasChildren && !leaf.parent && !leaf.hasChildren &&
        leaf.y > aboveBarrier && leaf.y < belowBarrier) peers.push(leaf);
    else {
      branches.add(leaf);
      first = Math.min(first, leaf.version);
    }
  }
  if (target) {
    const sign = target.side === 'right' ? 1 : -1;
    const x = (sign > 0 ? target.x + target.w : target.x) + sign * 1.5;
    const center = target.y + target.h / 2;
    const gap = sign > 0 ? geo.width - x : x;
    const maxWidth = Math.min(geo.gutter * 0.56, gap - 8);
    const inner = filePorts(target, expanded).radius + PORT_GAP;
    const outer = target.h / 2 - CARD_CORNER;
    // A shared endpoint is needed only if the available height or width runs out.
    const capacity = Math.max(1, 1 + Math.floor(Math.min(
      (outer - inner) / PORT_GAP, (maxWidth - 28) / 14,
    )));
    const above = peers.filter((p) => p.y < target.y).length;
    peers.forEach((peer, i) => {
      const up = i < above;
      const rank = up ? above - i : i - above + 1;
      const count = up ? above : peers.length - above;
      const side = up ? -1 : 1;
      const offset = expanded.has(peer.experiment) && peer.evidence.length
        ? filePorts(peer, expanded).radius + 15 : 0;
      const y = peer.y + peer.h / 2 - side * offset;
      const ports = Math.min(count, capacity);
      const port = Math.min(rank, ports);
      const pitch = Math.min(16, (outer - inner) / Math.max(1, ports - 1));
      const inset = (inner + outer) / 2 + ((ports + 1) / 2 - port) * pitch;
      const end = center + side * inset;
      const shared = count > ports && port === ports;
      const join = shared ? x + sign * 13 : x;
      const distance = Math.abs(y - end);
      const span = Math.min(maxWidth - 14 * (ports - port), 24 + distance * 0.17 + (rank - 1) * 8);
      const bend = x + sign * span * 4 / 3;
      let d = `M ${x} ${y} C ${bend} ${y}, ${bend} ${end}, ${join} ${end}`;
      if (shared && rank === ports) d += ` H ${x}`;
      arcs.push({ source: peer.experiment, d, terminal: rank <= ports });
    });
  }
  return {
    branches,
    forward,
    arcs,
    target: last && (!refs || inherited?.length || branches.size || forward.size || arcs.length || refs.has('goal') || (target && refs.has('e:' + target.experiment))) ? target : undefined,
    first,
    last,
    goal: (!refs || refs.has('goal')) && !evolution && !!data.goal && last === data.versions.length,
  };
}

// Fan the links out in file order, with separate connection points on the card.
export function evidenceLayout(geo: TreeGeometry, expanded: Set<string>) {
  return geo.leaves.flatMap((leaf) => {
    if (!leaf.evidence.length || !expanded.has(leaf.experiment)) return [];
    const sign = leaf.side === 'right' ? 1 : -1;
    const start = sign > 0 ? leaf.x + leaf.w : leaf.x;
    const x = leaf.fileCenter != null
      ? start + sign * (geo.gutter * 0.65) - (sign < 0 ? geo.fileWidth : 0)
      : sign > 0 ? geo.width - geo.fileWidth - FILE_MARGIN : FILE_MARGIN;
    const end = sign > 0 ? x : x + geo.fileWidth;
    const center = leaf.y + leaf.h / 2;
    const { step } = filePorts(leaf, expanded);
    return leaf.evidence.map((path, i) => {
      const offset = i - (leaf.evidence.length - 1) / 2;
      // Stagger single files slightly within their own slot to show the curve.
      const y = (leaf.fileCenter ?? center) + FILE_STEP * offset + (leaf.fileCenter == null && leaf.evidence.length === 1 ? 12 : 0);
      const port = leaf.fileCenter == null ? center + step * offset
        : center - 10 - Math.min(10, (leaf.h / 2 - 16) / Math.max(1, leaf.evidence.length - 1)) * (leaf.evidence.length - 1 - i);
      // Delay the fan for tall stacks so the outer files clear nearby return arcs.
      const spread = leaf.fileCenter == null ? Math.min(1, Math.abs(y - port) / 70) : 0;
      const fork = start + (end - start) * spread * 0.52;
      const bend = (end - fork) * 0.5;
      // A zero-length initial segment gives a left-facing SVG marker the wrong orientation.
      const lead = fork === start ? '' : ' H ' + fork;
      const d = `M ${start} ${port}${lead} C ${fork + bend} ${port}, ${end - bend} ${y}, ${end} ${y}`;
      return { leaf, path, x, y, d };
    });
  });
}
