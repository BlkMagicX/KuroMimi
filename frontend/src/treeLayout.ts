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
  isSupport: boolean;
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
  rightLeaves: Array<{ name: string; meta: LeafMeta; conclusion: string; chatCount: number; pinned: boolean; running: boolean }>;
  leftLeaves: Array<{ name: string; meta: LeafMeta; conclusion: string; chatCount: number; pinned: boolean; running: boolean }>;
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

  const sortLeaves = (names: string[]) => recentFirst(data,names);

  const versions = data.versions || [];
  const head = versions.length;

  if (head === 0) {
    const activeNames = sortLeaves(data.experiments || []);
    const rightLeaves: EditionGroup['rightLeaves'] = [];
    const leftLeaves: EditionGroup['leftLeaves'] = [];
    for (const name of activeNames) {
      const meta = normalizeLeaf(data.leaves?.[name]);
      if (validOnly && !VERDICT_META[meta.verdict].valid) continue;
      const item = {
        name,
        meta,
        conclusion: meta.summary || data.conclusions?.[name] || '',
        chatCount: chatCounts.get(name) || 0,
        pinned: pinnedSet.has(name),
        running: runningSet.has(name),
      };
      if (meta.verdict === 'pruned') leftLeaves.push(item);
      else rightLeaves.push(item);
    }
    return [
      {
        version: 0,
        isHead: true,
        edition: null,
        summary: '',
        rightLeaves,
        leftLeaves,
        allNonArchived: activeNames,
      },
    ];
  }

  // Build from top (Mn) down to bottom (M1)
  const groups: EditionGroup[] = [];
  for (let idx = head - 1; idx >= 0; idx--) {
    const v = versions[idx];
    const isHead = v.version === head;
    const archivedSet = new Set(isHead ? data.archived || [] : v.archived || []);
    const rawExps = (isHead ? data.experiments || [] : v.experiments || []).filter(
      (n) => !archivedSet.has(n),
    );
    const ordered = sortLeaves(rawExps);
    const rightLeaves: EditionGroup['rightLeaves'] = [];
    const leftLeaves: EditionGroup['leftLeaves'] = [];
    for (const name of ordered) {
      const meta = normalizeLeaf(data.leaves?.[name]);
      if (validOnly && !VERDICT_META[meta.verdict].valid) continue;
      const item = {
        name,
        meta,
        conclusion: meta.summary || data.conclusions?.[name] || '',
        chatCount: chatCounts.get(name) || 0,
        pinned: pinnedSet.has(name),
        running: isHead && runningSet.has(name),
      };
      if (meta.verdict === 'pruned') leftLeaves.push(item);
      else rightLeaves.push(item);
    }
    groups.push({
      version: v.version,
      isHead,
      edition: v,
      summary: (v.summary || '').trim(),
      rightLeaves,
      leftLeaves,
      allNonArchived: ordered,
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
  compact=false,
): TreeGeometry {
  const groups = buildEditionGroups(data, chats, pins, running, validOnly);
  const hasAnyLeft = !validOnly && groups.some((g) => g.leftLeaves.length > 0);

  // Deterministic dimensions (no physics, zero drift!)
  const SPINE_W = compact ? 154 : 204;
  const SPINE_H_COMPACT = 44;
  const SPINE_H_WITH_SUB = 62;
  const RIGHT_W = compact ? 176 : 248;
  const RIGHT_H_COMPACT = 48;
  const RIGHT_H_WITH_SUB = 64;
  const LEFT_W = compact ? 105 : 168;
  const LEFT_H = 44;
  const LEAF_GAP_Y = 10;
  const BAND_GAP_Y = 40;
  const BRANCH_GAP_X = compact ? 19 : 52;

  const padX = compact ? 8 : 24;
  const spineX = hasAnyLeft ? padX + LEFT_W + BRANCH_GAP_X + SPINE_W / 2 : padX + 20 + SPINE_W / 2;
  const rightX = spineX + SPINE_W / 2 + BRANCH_GAP_X;
  const leftX = spineX - SPINE_W / 2 - BRANCH_GAP_X - LEFT_W;
  const width = rightX + RIGHT_W + padX + 12;

  const goalText = (data.goal || '').trim();
  const GOAL_W = compact ? 188 : 264;
  const GOAL_H = goalText ? 54 : 38;
  const goalY = 20 + GOAL_H / 2;
  const goal: PositionedGoal = {
    x: spineX - GOAL_W / 2,
    y: goalY - GOAL_H / 2,
    w: GOAL_W,
    h: GOAL_H,
    goal: goalText,
  };

  let cursorY = goalY + GOAL_H / 2 + 42;
  const spines: PositionedSpine[] = [];
  const leaves: PositionedLeaf[] = [];
  const leafByKey = new Map<string, PositionedLeaf>();
  const spineByVersion = new Map<number, PositionedSpine>();

  const leafHeightOf = (item: EditionGroup['rightLeaves'][number]) =>
    (item.conclusion || item.meta.hypothesis || '').trim() ? RIGHT_H_WITH_SUB : RIGHT_H_COMPACT;

  for (const g of groups) {
    const spineH = g.summary ? SPINE_H_WITH_SUB : SPINE_H_COMPACT;
    const rightHeights = g.rightLeaves.map(leafHeightOf);
    const rightStackH =
      rightHeights.length > 0
        ? rightHeights.reduce((acc, h) => acc + h, 0) + (rightHeights.length - 1) * LEAF_GAP_Y
        : 0;
    const leftStackH =
      g.leftLeaves.length > 0
        ? g.leftLeaves.length * LEFT_H + (g.leftLeaves.length - 1) * LEAF_GAP_Y
        : 0;
    const bandH = Math.max(spineH, rightStackH, leftStackH);
    const centerY = cursorY + bandH / 2;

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
    spineByVersion.set(g.version, spineNode);

    // Position Right leaves centered around centerY
    let rightCursorY = centerY - rightStackH / 2;
    g.rightLeaves.forEach((item, i) => {
      const lh = rightHeights[i];
      const ly = rightCursorY;
      rightCursorY += lh + LEAF_GAP_Y;
      const leafNode: PositionedLeaf = {
        experiment: item.name,
        version: g.version,
        side: 'right',
        verdict: item.meta.verdict,
        hypothesis: item.meta.hypothesis,
        conclusion: item.conclusion,
        evidence: item.meta.evidence,
        chatCount: item.chatCount,
        pinned: item.pinned,
        running: item.running,
        x: rightX,
        y: ly,
        w: RIGHT_W,
        h: lh,
        spineX: spineX + SPINE_W / 2,
        spineY: centerY,
      };
      leaves.push(leafNode);
      leafByKey.set(`${g.version}:${item.name}`, leafNode);
      leafByKey.set(`any:${item.name}`, leafNode);
    });

    // Position Left pruned leaves centered around centerY
    const leftStartY = centerY - leftStackH / 2;
    g.leftLeaves.forEach((item, i) => {
      const ly = leftStartY + i * (LEFT_H + LEAF_GAP_Y);
      const leafNode: PositionedLeaf = {
        experiment: item.name,
        version: g.version,
        side: 'left',
        verdict: item.meta.verdict,
        hypothesis: item.meta.hypothesis,
        conclusion: item.conclusion,
        evidence: item.meta.evidence,
        chatCount: item.chatCount,
        pinned: item.pinned,
        running: false,
        x: leftX,
        y: ly,
        w: LEFT_W,
        h: LEFT_H,
        spineX: spineX - SPINE_W / 2,
        spineY: centerY,
      };
      leaves.push(leafNode);
    });

    cursorY += bandH + BAND_GAP_Y;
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
      if (!source || source.side !== 'right') continue;
      causalArcs.push({
        fromExperiment: expName,
        fromVersion: source.version,
        toVersion: sp.version,
        isSupport: source.verdict === 'support',
        x1: source.x + 26,
        y1: source.y,
        x2: sp.x + sp.w - 14,
        y2: sp.y + sp.h - 6,
      });
    }
  }

  const height = cursorY - BAND_GAP_Y + 20;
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
