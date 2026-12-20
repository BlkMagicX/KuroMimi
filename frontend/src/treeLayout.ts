import {
  ChatItem,
  EditionInfo,
  ExploreState,
  LeafMeta,
  PinsState,
  VERDICT_META,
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
  basis: string[];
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
}

export interface SpineEdge {
  fromVersion: number;
  toVersion: number | 'goal';
  x: number;
  y1: number; // bottom (earlier)
  y2: number; // top (later)
  isToHead: boolean;
}

export interface CausalArc {
  fromExperiment: string;
  fromVersion: number;
  toVersion: number;
  verdict: Verdict;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface TreeGeometry {
  width: number;
  height: number;
  spineX: number;
  goal: PositionedGoal;
  spines: PositionedSpine[]; // ordered top (Mn) to bottom (M1) for painting, causal arrows point UP
  leaves: PositionedLeaf[];
  spineEdges: SpineEdge[];
  causalArcs: CausalArc[];
}

export function recentFirst(data: ExploreState, names: string[]) {
  return [...names].sort((a,b) =>
    (data.leaves?.[b]?.modified || 0) - (data.leaves?.[a]?.modified || 0)
    || a.localeCompare(b,'zh-CN',{numeric:true}));
}

export interface EditionGroup {
  version: number;
  isHead: boolean;
  edition: EditionInfo | null;
  summary: string;
  leaves: Array<{ name: string; meta: LeafMeta; conclusion: string; chatCount: number; pinned: boolean; running: boolean }>;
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
    const allNonArchived = (source?.experiments || []).filter(name => !archived.has(name));
    const leaves: EditionGroup['leaves'] = [];
    for (const name of recentFirst(data, allNonArchived)) {
      const meta = normalizeLeaf(data.leaves?.[name]);
      if (validOnly && !VERDICT_META[meta.verdict].valid) continue;
      leaves.push({
        name, meta,
        conclusion: meta.summary || data.conclusions?.[name] || '',
        chatCount: chatCounts.get(name) || 0,
        pinned: pinnedSet.has(name),
        running: isHead && meta.verdict !== 'pruned' && runningSet.has(name),
      });
    }
    groups.push({ version, isHead, edition, summary: (edition?.summary || '').trim(), leaves, allNonArchived });
  }
  return groups;
}

export function computeTreeGeometry(
  data: ExploreState,
  chats: ChatItem[],
  pins: PinsState,
  running: string[],
  validOnly: boolean,
  compact=false,
): TreeGeometry {
  const groups = buildEditionGroups(data, chats, pins, running, validOnly);
  const SPINE_W = compact ? 154 : 204;
  const GOAL_W = compact ? 188 : 264;
  const LEAF_W = compact ? 176 : 248;
  const PRUNED_W = compact ? 105 : 168;
  const LEAF_GAP_Y = 10;
  const BAND_GAP_Y = 40;
  const BRANCH_GAP_X = compact ? 19 : 52;
  const padX = compact ? 8 : 24;
  const goalText = (data.goal || '').trim();

  // Side depends on the published version, never the filter or display order.
  const extent = { left: GOAL_W / 2, right: GOAL_W / 2 };
  const rows = groups.map(group => {
    const flipped = group.version > 0 && group.version % 2 === 0;
    const heights = { left: 0, right: 0 };
    const items = group.leaves.map(item => {
      const { oddSide } = VERDICT_META[item.meta.verdict];
      const side = flipped ? (oddSide === 'left' ? 'right' : 'left') : oddSide;
      const pruned = item.meta.verdict === 'pruned';
      const w = pruned ? PRUNED_W : LEAF_W;
      const h = pruned ? 44 : (item.conclusion || item.meta.hypothesis).trim() ? 64 : 48;
      const offset = heights[side] ? heights[side] + LEAF_GAP_Y : 0;
      heights[side] = offset + h;
      extent[side] = Math.max(extent[side], SPINE_W / 2 + BRANCH_GAP_X + w);
      return { item, side, offset, w, h } as const;
    });
    return { group, heights, items };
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

  const firstY = goal.y + goal.h + 42;
  let nextSpine = firstY;
  const nextLeaf = { left: firstY, right: firstY };
  const spines: PositionedSpine[] = [];
  const leaves: PositionedLeaf[] = [];
  const leafByKey = new Map<string, PositionedLeaf>();

  for (const { group: g, heights, items } of rows) {
    const spineH = g.summary ? 62 : 44;
    // Adjacent editions can share vertical space on opposite sides.
    const centerY = Math.max(
      nextSpine + spineH / 2,
      heights.left ? Math.max(nextLeaf.left, nextSpine - BAND_GAP_Y + LEAF_GAP_Y) + heights.left / 2 : 0,
      heights.right ? Math.max(nextLeaf.right, nextSpine - BAND_GAP_Y + LEAF_GAP_Y) + heights.right / 2 : 0,
    );
    nextSpine = centerY + spineH / 2 + BAND_GAP_Y;
    for (const side of ['left', 'right'] as const) {
      if (heights[side]) nextLeaf[side] = centerY + heights[side] / 2 + BAND_GAP_Y;
    }

    let validCount = 0;
    let anomalyCount = 0;
    for (const n of g.allNonArchived) {
      const v = normalizeLeaf(data.leaves?.[n]).verdict;
      if (VERDICT_META[v].valid) validCount++;
      if (v === 'anomaly') anomalyCount++;
    }

    const spineNode: PositionedSpine = {
      version: g.version,
      isHead: g.isHead,
      date: g.edition?.date || '',
      summary: g.summary,
      title: g.edition?.title || '',
      basis: g.edition?.basis || [],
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
    for (const { item, side, offset, w, h } of items) {
      const direction = side === 'right' ? 1 : -1;
      const joint = spineX + direction * SPINE_W / 2;
      const leaf: PositionedLeaf = {
        experiment: item.name,
        version: g.version,
        side,
        verdict: item.meta.verdict,
        hypothesis: item.meta.hypothesis,
        conclusion: item.conclusion,
        evidence: item.meta.evidence,
        chatCount: item.chatCount,
        pinned: item.pinned,
        running: item.running,
        x: joint + direction * BRANCH_GAP_X - (side === 'left' ? w : 0),
        y: centerY - heights[side] / 2 + offset,
        w, h,
        spineX: joint,
        spineY: centerY,
      };
      leaves.push(leaf);
      if (leaf.verdict !== 'pruned') {
        leafByKey.set(`${g.version}:${item.name}`, leaf);
        leafByKey.set(`any:${item.name}`, leaf);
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
      isToHead: false,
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
        isToHead: upper.isHead,
      });
    }
  }

  // Causal convergence arcs (#C5A3ED): from basis leaves of M_{k-1} upward into M_k
  const causalArcs: CausalArc[] = [];
  for (const sp of spines) {
    if (sp.version <= 1 || !sp.basis?.length) continue;
    for (const expName of sp.basis) {
      const source =
        leafByKey.get(`${sp.version - 1}:${expName}`) || leafByKey.get(`any:${expName}`);
      if (!source || source.version >= sp.version) continue;
      const left = source.side === 'left';
      causalArcs.push({
        fromExperiment: expName,
        fromVersion: source.version,
        toVersion: sp.version,
        verdict: source.verdict,
        x1: left ? source.x + source.w : source.x,
        y1: source.y + 10,
        x2: left ? sp.x : sp.x + sp.w,
        y2: sp.y + sp.h - 10,
      });
    }
  }

  const height = Math.max(nextSpine, nextLeaf.left, nextLeaf.right) - BAND_GAP_Y + 20;
  return {
    width,
    height,
    spineX,
    goal,
    spines,
    leaves,
    spineEdges,
    causalArcs,
  };
}
