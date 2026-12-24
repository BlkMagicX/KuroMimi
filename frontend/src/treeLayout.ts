import { experimentKey } from './experimentIdentity';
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
      leaves,
      allNonArchived,
    });
  }
  return groups;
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
): TreeGeometry {
  const groups = buildEditionGroups(data, chats, pins, running, validOnly);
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
    const items = group.leaves.map((item) => {
      const pruned = item.meta.verdict === 'pruned';
      const side = pruned === prunedOnLeft ? 'left' : 'right';
      const w = pruned ? PRUNED_W : LEAF_W;
      const priorLabel=item.name.replace(/--KM[0-9]+$/, '');
      const visible=experimentKey(priorLabel,data.versions.slice(0,group.version))===item.name ? priorLabel : item.name;
      const titleLines = nameLines(visible, w - 24);
      const fileCount = expanded.has(item.name) ? item.meta.evidence.length : 0;
      const card = (pruned ? 50 : 56) + item.recent.length * 25 + (titleLines.length - 1) * 18;
      // Reserve distinct file ports and room for two returns above and below them.
      const h = Math.max(card, fileCount ? (fileCount - 1) * PORT_GAP + PORT_RESERVE : 0);
      if (item.meta.evidence.length) padding[side] = FILE_MARGIN + fileWidth + gutter;
      else if (!pruned) padding[side] = Math.max(padding[side], compact ? 54 : 80);
      const offset = heights[side] ? heights[side] + LEAF_GAP_Y : 0;
      // An open evidence stack owns its full vertical interval, including the side gutters.
      const slot = Math.max(h, fileCount * FILE_STEP);
      heights[side] = offset + slot;
      extent[side] = Math.max(extent[side], SPINE_W / 2 + BRANCH_GAP_X + w);
      return { item, side, w, h, titleLines, contentTop: (h - card) / 2, offset: offset + (slot - h) / 2 };
    });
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
      const last = row.length - 1;
      const step = Math.min(10, (spineH - 14) / Math.max(1, last));
      const top = centerY - heights[side] / 2;
      const branches = row.map(({ item, w, h, offset, titleLines, contentTop }, i) => ({
        titleLines,
        contentTop,
        experiment: item.name,
        version: g.version,
        side,
        verdict: item.meta.verdict,
        included: item.meta.included,
        hypothesis: item.meta.hypothesis,
        conclusion: item.conclusion,
        evidence: item.meta.evidence,
        chatCount: item.chatCount,
        recent: item.recent,
        pinned: item.pinned,
        running: item.running,
        x: joint + direction * BRANCH_GAP_X - (side === 'left' ? w : 0),
        y: top + offset,
        w,
        h,
        spineX: joint,
        spineY: centerY + (i - last / 2) * step,
      }));
      leaves.push(...branches);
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
export function contextFlow(
  geo: TreeGeometry,
  data: ExploreState,
  selected: SelectedNode,
  refs?: Map<string, string>,
  global = false,
  expanded = new Set<string>(),
) {
  const branches = new Set<PositionedLeaf>();
  const arcs: Array<{ source: string; d: string; terminal: boolean }> = [];
  const target =
    selected.kind === 'leaf'
      ? geo.leaves.find((l) => l.version === selected.version && l.experiment === selected.experiment)
      : undefined;
  const empty = { branches, arcs, target: undefined, first: Infinity, last: -1, goal: false };
  if (
    global ||
    selected.kind === 'goal' ||
    (selected.kind === 'leaf' && (!target || target.verdict === 'pruned'))
  )
    return !global && target?.verdict === 'pruned' ? { ...empty, target } : empty;

  const last = selected.version;
  const edition = data.versions[last - 1];
  const evolution = !refs && selected.kind === 'mainline' && selected.doc === 'evolution.md' && last > 1;
  const limit = data.contextLimits?.[last];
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
        : 1;
  const peers: PositionedLeaf[] = [];
  for (const leaf of geo.leaves) {
    if (
      leaf === target ||
      leaf.verdict === 'pruned' ||
      leaf.version > last ||
      (!leaf.included && leaf.version < last)
    )
      continue;
    if (refs) {
      if (!refs.has('e:' + leaf.experiment) && !leaf.evidence.some((p) => refs.has('f:' + p))) continue;
    } else if (!leaf.included || !data.conclusions?.[leaf.experiment]?.trim()) continue;
    if (evolution && leaf.version >= last) continue;
    if (!refs && allowed && !allowed.has(leaf.experiment)) continue;
    if (target && leaf.version === last) peers.push(leaf);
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
    arcs,
    target: last && (!refs || inherited?.length || branches.size || refs.has('goal')) ? target : undefined,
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
    const x = sign > 0 ? geo.width - geo.fileWidth - FILE_MARGIN : FILE_MARGIN;
    const end = sign > 0 ? x : x + geo.fileWidth;
    const center = leaf.y + leaf.h / 2;
    const { step } = filePorts(leaf, expanded);
    return leaf.evidence.map((path, i) => {
      const offset = i - (leaf.evidence.length - 1) / 2;
      // Stagger single files slightly within their own slot to show the curve.
      const y = center + FILE_STEP * offset + (leaf.evidence.length === 1 ? 12 : 0);
      const port = center + step * offset;
      // Delay the fan for tall stacks so the outer files clear nearby return arcs.
      const spread = Math.min(1, Math.abs(y - port) / 70);
      const fork = start + (end - start) * spread * 0.52;
      const bend = (end - fork) * 0.5;
      // A zero-length initial segment gives a left-facing SVG marker the wrong orientation.
      const lead = fork === start ? '' : ' H ' + fork;
      const d = `M ${start} ${port}${lead} C ${fork + bend} ${port}, ${end - bend} ${y}, ${end} ${y}`;
      return { leaf, path, x, y, d };
    });
  });
}
