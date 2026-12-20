export type Verdict = 'active' | 'support' | 'refute' | 'anomaly' | 'pruned';

export interface LeafMeta {
  verdict: Verdict;
  modified?: number;
  summary?: string;
  hypothesis: string;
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
  experiments: string[];
  archived?: string[];
  attachments: string[];
}

export interface ExploreState {
  versions: EditionInfo[];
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

export interface ChatItem {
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
  oddSide: 'left' | 'right';
  valid: boolean;
}

export const VERDICT_ORDER: Verdict[] = ['support', 'refute', 'anomaly', 'active', 'pruned'];

export const VERDICT_META: Record<Verdict, VerdictMeta> = {
  support: { key: 'support', label: '支持', short: '支持', oddSide: 'right', valid: true },
  refute: { key: 'refute', label: '证伪', short: '证伪', oddSide: 'left', valid: true },
  anomaly: { key: 'anomaly', label: '反常', short: '反常', oddSide: 'left', valid: true },
  active: { key: 'active', label: '探索中', short: '探索中', oddSide: 'right', valid: false },
  pruned: { key: 'pruned', label: '剪枝', short: '剪枝', oddSide: 'left', valid: false },
};

export function normalizeLeaf(raw?: Partial<LeafMeta> | null): LeafMeta {
  const verdict: Verdict =
    raw?.verdict && Object.prototype.hasOwnProperty.call(VERDICT_META, raw.verdict)
      ? raw.verdict
      : 'active';
  return {
    verdict,
    summary: raw?.summary,
    modified: raw?.modified,
    hypothesis: typeof raw?.hypothesis === 'string' ? raw.hypothesis : '',
    evidence: Array.isArray(raw?.evidence) ? raw.evidence : [],
  };
}

export interface HostBridge {
  agy: boolean;
  clientName: string;
  getState: () => Record<string, any>;
  getPin: () => { server?: string; workspace?: string };
  call: (name: string, args?: Record<string, any>, scoped?: boolean) => Promise<any>;
  guard: (fn: () => Promise<any>) => Promise<any>;
  info: (text: string, error?: boolean) => void;
  ask: (question: string, detail: string, remove?: boolean) => Promise<boolean>;
  subexperiments: (name:string) => string[];
  unitFor: (path:string) => string;
  showTab: (tab: string) => Promise<any>;
  selectExperiment: (name: string) => void;
  previewDocument: (version: number, path: string, compare?:boolean) => Promise<void>;
  previewConclusion: (version:number,experiment:string,text:string) => Promise<void>;
  renderDraft: (target:HTMLElement,path:string,text:string)=>Promise<void>;
  readDocBase64: (version: number, path: string) => Promise<string>;
  decodeBase64Utf8: (b64: string) => string;
  editLine: (path?: string) => Promise<any>;
  editConclusionDialog: (experiment: string, current: { text: string; revision: string }) => Promise<string | null>;
  createExperimentWithHypothesis: (req: {
    experiment: string;
    note: string;
    hypothesis?: string;
  }) => Promise<void>;
  createChatFor: (experiment: string) => Promise<void>;
  openChat: (chat: ChatItem) => Promise<void>;
  renameChat: (chat: ChatItem) => Promise<void>;
  archiveChat: (chat: ChatItem) => Promise<void>;
  deleteChat: (chat: ChatItem) => Promise<void>;
  citeInTheoryChat: (chat: ChatItem) => Promise<void>;
  togglePin: (experiment: string, binding?: string) => Promise<PinsState>;
  renameExperiment: (name: string) => Promise<void>;
  changeExperimentLifecycle: (action: 'archive' | 'delete', name: string) => Promise<void>;
  openArchivesDialog: () => Promise<void>;
  inheritHistoricalExperiment: (version: number, name: string) => Promise<void>;
  openHistoricalResults: (version: number, name: string) => Promise<void>;
  openLocalFolder: (experiment: string) => Promise<void>;
  toggleLocalSyncExclusion: (experiment: string) => Promise<void>;
  recheckLayout: () => void;
  manageAccess: () => Promise<void>;
  showDevice: () => Promise<void>;
  visitSubject: (subject: string) => void;
  mountParticipantGroup: (el: HTMLElement | null, subject: string) => void;
}
