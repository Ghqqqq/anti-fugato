// Shape of the state served by the app-only `app_poll_state` tool
// (CodexRuntime.getLiveState in server/lib/codex-runtime.mjs).

export interface PendingQuestion {
  id: string;
  kind: string;
  question: string;
  options?: string[] | null;
  context?: string | null;
  expiresAt?: string | null;
}

export interface AnsweredQuestion extends PendingQuestion {
  answer: string;
  answeredAt?: string;
}

export interface CommandRecord {
  id?: string | null;
  command: string;
  cwd?: string | null;
  exitCode?: number | null;
  status?: string;
  durationMs?: number | null;
  outputSnippet?: string | null;
}

export interface TouchedFile {
  path: string;
  kind: string;
  added?: number;
  removed?: number;
  diffSnippet?: string | null;
}

export interface ActivityEntry {
  seq?: number;
  ts?: string;
  type: string;
  itemId?: string;
  command?: string;
  cwd?: string | null;
  exitCode?: number | null;
  durationMs?: number | null;
  status?: string;
  outputSnippet?: string | null;
  path?: string;
  kind?: string;
  added?: number;
  removed?: number;
  diffSnippet?: string | null;
  text?: string;
  prompt?: string;
  turnNumber?: number;
  questionId?: string;
  question?: string;
  context?: string | null;
  options?: string[] | null;
  answer?: string;
  summary: string;
}

interface Conversation {
  id: string;
  rootId: string;
}

export interface LiveJob {
  id: string;
  conversation?: Conversation | null;
  conversationRoots?: string[] | null;
  workerName: string;
  backend?: string;
  title?: string | null;
  kind?: string;
  status: string;
  role?: string | null;
  model?: string | null;
  effort?: string | null;
  sandbox?: string | null;
  cwd?: string | null;
  threadId?: string | null;
  turnCount?: number;
  /** The runtime writes memberName; member is accepted for older records. */
  roundtable?: { roomId: string; memberName?: string; member?: string } | null;
  prompt?: string;
  summary?: string | null;
  error?: string | null;
  startedAt?: string;
  updatedAt?: string;
  completedAt?: string | null;
  pendingQuestion?: PendingQuestion | null;
  answeredQuestions?: AnsweredQuestion[];
  commandsRan?: CommandRecord[];
  touchedFiles?: TouchedFile[];
  activity?: ActivityEntry[];
  steers?: { ts: string; message: string; id?: string; delivery?: string }[];
  usage?: {
    inputTokens?: number;
    cachedInputTokens?: number;
    outputTokens?: number;
    reasoningOutputTokens?: number;
    totalTokens?: number;
  } | null;
}

export interface RoundtableMember {
  name: string;
  title?: string;
  label?: string;
  backend?: string;
  role?: string;
  effort?: string;
  initialPostedAt?: string | null;
  lastReadSeq?: number;
  jobIds?: string[];
  tokens?: number;
  status?: string;
  latestJobId?: string | null;
}

export interface RoundtablePost {
  seq: number;
  at: string;
  initial?: boolean;
  author: { kind: "chair" | "member"; name: string };
  kind: string;
  thread: number;
  replyTo?: number | null;
  title?: string | null;
  body: string;
  label?: string | null;
  refs?: string[];
  mentions?: string[];
}

export interface LiveRoom {
  roomId: string;
  conversation?: Conversation | null;
  title: string;
  goal: string;
  cwd?: string | null;
  status: "open" | "closed";
  intensity: string;
  createdAt: string;
  updatedAt: string;
  closedAt?: string | null;
  postCount: number;
  activeSeats: number;
  totalTokens: number;
  members: RoundtableMember[];
  timeline?: unknown[];
  posts: RoundtablePost[];
}

export interface JournalEntry {
  id: string;
  conversation?: Conversation | null;
  createdAt: string;
  type: string;
  title: string;
  body: string;
  verdict?: string | null;
  jobIds?: string[];
}

export interface LiveState {
  updatedAt?: string;
  viewer?: { conversationId: string; rootConversationId: string } | null;
  scopedCounts?: { running: number; needsAnswer: number; openRooms: number; total: number } | null;
  focusJobId?: string | null;
  focusRoomId?: string | null;
  counts?: { running: number; needsAnswer: number; openRooms?: number; total: number };
  jobs: LiveJob[];
  rooms?: LiveRoom[];
  journal: JournalEntry[];
}

export type Selection =
  | { kind: "none" }
  | { kind: "job"; id: string }
  | { kind: "room"; id: string }
  | { kind: "journal" };
