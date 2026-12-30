export type Verdict = 'active' | 'support' | 'refute' | 'anomaly' | 'pruned';

export interface Claim {
  statement:string;
  conditions:string;
  limitations:string;
  evidenceRefs:{file:string;locator:string;revision:string}[];
}

export interface LeafMeta {
  sourceRevision?:string;
  needsReview?:boolean;
  experimentId?:string;
  displayName?:string;
  lineageId?:string;
  continuedFrom?:string;
  continuation?: {
    source: string;
    version: number;
    history: boolean;
    references: boolean;
    relation?: 'progress' | 'continuation';
    basis?: string;
    environment?: boolean;
    sourceRevision?: string;
  };
  upstreamChanged?: boolean;
  upstreamIndirect?: boolean;
  knowledge?:{claims:Claim[];revision:string};
  evidenceState?:Record<string,{revision:string;status:string;id:string}>;
  verdict: Verdict;
  included: boolean;
  modified?: number;
  summary?: string;
  previousSummary?: string;
  conclusionDeferred?: boolean;
  reviewCard?: {claims:Claim[];revision:string};
  hypothesis: string; // Persisted experiment purpose.
  evidence: string[];
}

export interface EditionInfo {
  version: number;
  date: string;
  updated?: string;
  title?: string;
  summary?: string;
  basis?: string[];
  baseline?: boolean;
  evolution?: boolean;
  experiments: string[];
  archived?: string[];
  attachments: string[];
}

export interface Plan {
  ticket: string;
  requester?: string;
  path?: string;
  reason?: string;
  edition?: number;
  change?: 'add'|'replace'|'rename'|'delete';
  operation: string;
  experiment?: string;
  note?: string;
  target?: string;
  content?: string;
  mainline?: string;
  baseline?: string;
  evolution?: string;
  basis?: string[];
  revision?: string;
}

export interface ExploreState {
  contextSchema?:number;
  plans?: Plan[];
  versions: EditionInfo[];
  contextLimits?: Record<number, { spine: number[]; sources: string[]; byFocus: Record<string, string[]> }>;
  revision: string;
  accessRevision?: string;
  experiments: string[];
  archived: string[];
  goal: string;
  leaves: Record<string, LeafMeta>;
  conclusions: Record<string, string>;
  role: string;
  allowed: boolean;
  isAdmin: boolean;
  draft?: string | null;
  pendingCount?: number;
  device?: string;
  devices?: string[];
  members?: Record<string, { role: string; label?: string }>;
  memberSlots?: Record<string, number>;
}

export interface ContextReference {
  events?:{origin:'agent'|'user';range:string;time:number;revision:string}[];
  source: string;
  kind: 'manual' | 'auto';
  version: string;
  turn: string;
}
export interface SnapshotBudget {
  kind:'experiment'|'mainline';
  used:number;
  limit:number;
  sizes:number[];
  base?:number;
  maximum?:number;
  cause?:'mainline'|'upstream'|'ancestors'|'current'|'catalog'|null;
  hostLimited?:boolean;
  totalBase?:number;
  totalMaximum?:number;
  total?:number;
  totalLimit?:number;
  first?:number[];
  weights?:number[];
  priority?:number[];
  deferred?:boolean;
  experiments?:{loaded:number; partial:number; onDemand:number};
  at?:number;
  seq?:number;
}
export interface ChatItem {
  activityRank?: number;
  edition?: number;
  agents?: Record<string, { budget?:SnapshotBudget; current: ContextReference[]; latest: ContextReference[] }>;
  experiment: string;
  note: string;
  binding: string;
  environment: string;
  state: string;
  title?: string;
  conversationId?: string;
  runState?: string;
}

export interface PinsState {
  experiment: string[];
  chat: string[];
}

export type DocKey = 'mainline.md' | 'baseline.md' | 'evolution.md';

export type SelectedNode =
  | { kind: 'goal' }
  | { kind: 'mainline'; version: number; doc?: DocKey }
  | { kind: 'leaf'; experiment: string; version: number };

export interface VerdictMeta {
  key: Verdict;
  label: string;
  short: string;
  eligible: boolean;
}

export const VERDICT_ORDER: Verdict[] = ['support', 'refute', 'anomaly', 'active', 'pruned'];

export const VERDICT_META: Record<Verdict, VerdictMeta> = {
  support: { key: 'support', label: '证明', short: '证明', eligible: true },
  refute: { key: 'refute', label: '证伪', short: '证伪', eligible: true },
  anomaly: { key: 'anomaly', label: '反常', short: '反常', eligible: true },
  active: { key: 'active', label: '探索中', short: '探索中', eligible: false },
  pruned: { key: 'pruned', label: '剪枝', short: '剪枝', eligible: false },
};

export function normalizeLeaf(raw?: Partial<LeafMeta> | null): LeafMeta {
  const verdict: Verdict =
    raw?.verdict && Object.prototype.hasOwnProperty.call(VERDICT_META, raw.verdict) ? raw.verdict : 'active';
  return {
    ...raw,
    verdict,
    included: VERDICT_META[verdict].eligible && raw?.included === true,
    summary: raw?.summary,
    modified: raw?.modified,
    hypothesis: typeof raw?.hypothesis === 'string' ? raw.hypothesis : '',
    evidence: Array.isArray(raw?.evidence) ? raw.evidence : [],
  };
}

export interface HostBridge {
  agy: boolean;
  clientName: string;
  updateRole?: (role: string) => void;
  getState: () => Record<string, any>;
  getPin: () => { server?: string; workspace?: string };
  call: (name: string, args?: Record<string, any>, scoped?: boolean) => Promise<any>;
  guard: (fn: () => Promise<any>) => Promise<any>;
  info: (text: string, error?: boolean) => void;
  ask: (question: string, detail: string, remove?: boolean) => Promise<boolean>;
  subexperiments: (name: string) => string[];
  unitFor: (path: string) => string;
  showTab: (tab: string) => Promise<any>;
  selectExperiment: (name: string) => void;
  mountInlinePreview: (target: HTMLElement, version: number, path: string, text?: string, locator?:string) => () => void;
  openSyncReader: (version:number,experiment:string)=>Promise<boolean>;
  renderDraft: (target: HTMLElement, path: string, text: string) => Promise<void>;
  evidencePages: (experiment: string, version: string) => Promise<string | undefined>;
  readDocBase64: (version: number, path: string) => Promise<string>;
  decodeBase64Utf8: (b64: string) => string;
  editLine: (path?: string) => Promise<any>;
  editConclusionDialog: (
    experiment: string,
    current: { text: string; revision: string },
  ) => Promise<string | null>;
  createExperimentWithPurpose: (req: { experiment: string; purpose?: string }) => Promise<void>;
  createChatFor: (experiment: string) => Promise<void>;
  openChat: (chat: ChatItem) => Promise<void>;
  renameChat: (chat: ChatItem) => Promise<void>;
  archiveChat: (chat: ChatItem) => Promise<void>;
  deleteChat: (chat: ChatItem) => Promise<void>;
  citeInTheoryChat: (chat: ChatItem) => Promise<void>;
  togglePin: (experiment: string, binding?: string) => Promise<PinsState>;
  renameExperiment: (name: string) => Promise<void>;
  changeExperimentLifecycle: (action: 'archive' | 'recycle' | 'delete', name: string) => Promise<void>;
  openArchivesDialog: () => Promise<void>;
  progressExperiment: (version: number, name: string) => Promise<void>;
  inheritHistoricalExperiment: (version: number, name: string) => Promise<void>;
  openLocalFolder: (experiment: string) => Promise<void>;
  toggleLocalSyncExclusion: (experiment: string) => Promise<void>;
  recheckLayout: () => void;
  manageAccess: () => Promise<void>;
  showDevice: () => Promise<void>;
  visitSubject: (subject: string) => void;
  mountParticipantGroup: (el: HTMLElement | null, subject: string) => void;
}
