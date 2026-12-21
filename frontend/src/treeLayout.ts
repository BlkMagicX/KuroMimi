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
  summary: string;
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
  version: number;
  side: 'left' | 'right';
  verdict: Verdict;
  included: boolean;
  hypothesis: string;
  conclusion: string;
  evidence: string[];
  chatCount: number;
  pinned: boolean;
  running: boolean;
  x: number;
  y: number;
  w: number;
  h: number;
  spineX: number;
  spineY: number;
  bundled: boolean;
}

export interface SpineEdge {
  fromVersion: number;
  toVersion: number | 'goal';
  x: number;
  y1: number; // bottom (earlier)
  y2: number; // top (later)
}

interface BranchStem {
  x: number;
  joint: number;
  center: number;
  branches: PositionedLeaf[];
}

export interface TreeGeometry {
  width: number;
  height: number;
  spineX: number;
  goal: PositionedGoal;
  spines: PositionedSpine[]; // ordered top (Mn) to bottom (M1) for painting, causal links run upward
  leaves: PositionedLeaf[];
  spineEdges: SpineEdge[];
  stems: BranchStem[];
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
  summary: string;
  leaves: Array<{
    name: string;
    meta: LeafMeta;
    conclusion: string;
    chatCount: number;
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
  const chatCounts = new Map<string, number>();
  for (const c of chats) {
    chatCounts.set(c.experiment, (chatCounts.get(c.experiment) || 0) + 1);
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
      leaves.push({
        name,
        meta,
        conclusion: meta.summary || data.conclusions?.[name] || '',
        chatCount: chatCounts.get(name) || 0,
        pinned: pinnedSet.has(name),
        running: isHead && meta.verdict !== 'pruned' && runningSet.has(name),
      });
    }
    groups.push({
      version,
      isHead,
      edition,
      summary: (edition?.summary || '').trim(),
      leaves,
      allNonArchived,
    });
  }
  return groups;
}

export function computeTreeGeometry(
  data: ExploreState,
  chats: ChatItem[],
  pins: PinsState,
  running: string[],
  validOnly: boolean,
  compact = false,
): TreeGeometry {
  const groups = buildEditionGroups(data, chats, pins, running, validOnly);
  const SPINE_W = compact ? 154 : 204;
  const GOAL_W = compact ? 188 : 264;
  const LEAF_W = compact ? 176 : 248;
  const PRUNED_W = compact ? 105 : 168;
  const LEAF_GAP_Y = 10;
  const BAND_GAP_Y = 40;
  const BRANCH_GAP_X = compact ? 34 : 52;
  // Keep the viewport fixed while switching the outer context arcs.
  const padX = groups.some((g) => g.leaves.some((l) => l.meta.evidence.length)) ? 255 : compact ? 48 : 80;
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
      const h = pruned ? 44 : (item.conclusion || item.meta.hypothesis).trim() ? 64 : 48;
      const offset = heights[side] ? heights[side] + LEAF_GAP_Y : 0;
      heights[side] = offset + h;
      extent[side] = Math.max(extent[side], SPINE_W / 2 + BRANCH_GAP_X + w);
      return { item, side, w, h, offset };
    });
    return { group, items, heights };
  });
  const spineX = padX + extent.left;
  const width = spineX + extent.right + padX;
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
  const stems: BranchStem[] = [];

  for (const { group: g, items, heights } of rows) {
    const spineH = g.summary ? 62 : 44;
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
      summary: g.summary,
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
      const bundled = row.length >= 5;
      const startX = bundled ? joint + direction * BRANCH_GAP_X * 0.4 : joint;
      const last = row.length - 1;
      const step = Math.min(10, (spineH - 24) / Math.max(1, last));
      const top = centerY - heights[side] / 2;
      const starts = row.map(({ offset, h }, i) =>
        bundled
          ? top + offset + h / 2 + (i === 0 ? 9 : i === last ? -9 : 0)
          : centerY + (i - last / 2) * step,
      );

      const branches = row.map(({ item, w, h, offset }, i) => ({
        experiment: item.name,
        version: g.version,
        side,
        verdict: item.meta.verdict,
        included: item.meta.included,
        hypothesis: item.meta.hypothesis,
        conclusion: item.conclusion,
        evidence: item.meta.evidence,
        chatCount: item.chatCount,
        pinned: item.pinned,
        running: item.running,
        x: joint + direction * BRANCH_GAP_X - (side === 'left' ? w : 0),
        y: top + offset,
        w,
        h,
        spineX: startX,
        spineY: starts[i],
        bundled,
      }));
      leaves.push(...branches);
      if (bundled) stems.push({ x: startX, joint, center: centerY, branches });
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
    goal,
    spines,
    leaves,
    spineEdges,
    stems,
  };
}

// Route shared history once along the trunk. Peers join the focus on its outer side.
export function contextFlow(
  geo: TreeGeometry,
  data: ExploreState,
  selected: SelectedNode,
  refs?: Map<string, string>,
  global = false,
) {
  const branches = new Set<PositionedLeaf>();
  const arcs: Array<{ source: string; d: string }> = [];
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
    return empty;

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
    if (evolution && leaf.version !== last - 1) continue;
    if (!refs && allowed && !allowed.has(leaf.experiment)) continue;
    if (target && leaf.version === last) peers.push(leaf);
    else {
      branches.add(leaf);
      first = Math.min(first, leaf.version);
    }
  }
  if (target) {
    const sign = target.side === 'right' ? 1 : -1;
    const x = (sign > 0 ? target.x + target.w : target.x) + sign * 4;
    const center = target.y + target.h / 2;
    const span = target.h / 2 - 11;
    const gap = sign > 0 ? geo.width - x : x;
    const max = (gap > 200 ? gap - 184 : gap) * 1.22;
    const above = peers.filter((p) => p.y < target.y).length;
    peers.forEach((peer, i) => {
      const up = i < above;
      const rank = up ? above - i : i - above + 1;
      const count = up ? above : peers.length - above;
      const y = peer.y + peer.h / 2;
      const end = center + ((up ? -1 : 1) * (rank - 0.5) * span) / count;
      const bend =
        x + sign * Math.min(max, 42 + (rank - 1) * Math.min(25, (max - 42) / Math.max(1, count - 1)));
      let d = `M ${x} ${y} C ${bend} ${y}, ${bend} ${end}, ${x} ${end}`;
      // Dense groups share a lane. Only the farthest source draws the return path.
      if (count > 4) {
        const lane = x + sign * 32;
        const step = up ? 14 : -14;
        d = `M ${x} ${y} Q ${lane} ${y} ${lane} ${y + step}`;
        if (rank === count) {
          const join = center - step / 2;
          d += ` V ${join - step} Q ${lane} ${join} ${x} ${join}`;
        }
      }
      arcs.push({ source: peer.experiment, d });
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

// Pack only open evidence in the outer gutters. Trunk, leaves and viewport never move.
export function evidenceLayout(geo: TreeGeometry, expanded: Set<string>, paths: Set<string>) {
  const next = { left: 4, right: 4 };
  return geo.leaves.flatMap((leaf) => {
    if (!leaf.evidence.length || !(expanded.has(leaf.experiment) || leaf.evidence.some((p) => paths.has(p))))
      return [];
    const side = leaf.side,
      sign = side === 'right' ? 1 : -1;
    const start = sign > 0 ? leaf.x + leaf.w : leaf.x;
    const x = sign > 0 ? geo.width - 184 : 14;
    const end = sign > 0 ? x : x + 170;
    const y0 = leaf.y + leaf.h / 2;
    const top = Math.max(
      18,
      next[side],
      Math.min(y0 - 17 * (leaf.evidence.length - 1), geo.height - 18 - 34 * (leaf.evidence.length - 1)),
    );
    next[side] = top + 34 * leaf.evidence.length + 4;
    return leaf.evidence.map((path, i) => {
      const y = top + 34 * i;
      const d = `M ${start} ${y0} C ${start + sign * 22} ${y0} ${end - sign * 18} ${y} ${end} ${y}`;
      return { leaf, path, x, y, d };
    });
  });
}
