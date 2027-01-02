/**
 * Shared type definitions for the web PWA client.
 * They mirror the Go bridge's JSON (internal/model/types.go);
 * internal/app/contract_test.go and `pnpm run check:contract` keep the two in step.
 */

import type { ImageAttachment } from './shared/image.ts';
import type { AskQuestion, TimelineItem } from './transcript.ts';

export type AgentStatus = 'idle' | 'working' | 'blocked' | 'done' | 'unknown';

export interface AgentInfo {
  name: string | null;
  displayName: string | null;
  status: AgentStatus;
  sinceUnixMs: number;
  /** herdr's completion_seq: which completion this idle/done status is (null until the bridge fetches it) */
  completionSeq: number | null;
  /** herdr's state_change_seq: herdr's order of status changes, kept across bridge restarts
   *  (null until the bridge fetches it, e.g. right after a change) */
  stateChangeSeq: number | null;
  /** the agent's herdr name (agent.start's), as `[yoicks]` notices name it (null until fetched) */
  herdrName: string | null;
}

export interface PaneNode {
  paneId: string;
  focused: boolean;
  /** where the pane is now (foreground process cwd, else the shell's) — moves with `cd` */
  cwd: string | null;
  /** the pane shell's cwd — where its agent was launched; stable while the agent runs */
  launchCwd: string | null;
  title: string | null;
  agent: AgentInfo | null;
}

export interface TabNode {
  tabId: string;
  label: string;
  panes: PaneNode[];
}

export interface WorktreeInfo {
  /** stable repo identity (path to the shared .git); workspaces sharing this belong to one repo */
  repoKey: string;
  repoName: string;
  repoRoot: string;
  checkoutPath: string;
  /** false = the repo's main checkout; true = a linked git worktree (a branch) */
  isLinkedWorktree: boolean;
  /** current branch (null when detached, or when only herdr's branch-less data is available) */
  branch: string | null;
}

export interface WorkspaceNode {
  workspaceId: string;
  label: string;
  cwd: string | null;
  /** git repo/worktree context, when herdr resolved one for this workspace; else null */
  worktree: WorktreeInfo | null;
  tabs: TabNode[];
}

export interface AppState {
  connected: boolean;
  herdr: {
    version: string | null;
    protocol: number | null;
  };
  focused: {
    workspaceId: string | null;
    tabId: string | null;
    paneId: string | null;
  };
  workspaces: WorkspaceNode[];
  /** the configured orchestrators (config orchestrators), in order: each is shown as a Desk (#/desk/<name>) */
  orchestrators: OrchestratorView[];
  /** the last check of Claude Code's headless mode (scripts/claude-canary.sh); null when none has run */
  claudeCheck: ClaudeCheck | null;
  /** what each worker is for, by pane id: the one line its orchestrator gave (agent_start) */
  purposes: Record<string, string>;
  /** each Claude agent's model, by pane id: Claude Code's id (claude-opus-5-5), its last reply's; a pane not known has none */
  models: Record<string, string>;
  /** this bridge's release ('dev' for a source build) */
  version: string;
  /** the config.json keys whose value in the file isn't the one the bridge runs on (it reads the file at its start):
   *  POST /api/bridge/restart takes them up. [] = none */
  configStale: string[];
  /** whether crit (a diff review tool) is on the bridge's PATH: agents' and PRs' Review diff (POST /api/crit) */
  crit: boolean;
  /** the reviews in crit: those running, then those finished that no one could take (review/Review.tsx) */
  critReviews: CritReview[];
}

/** A review in crit: running (undelivered null), or finished with its message for no one to take. */
export interface CritReview {
  id: string;
  /** an agent's review: its pane; a PR's: its url (the other null) */
  paneId: string | null;
  url: string | null;
  /** its Desk: the to-do list's for a PR, the Desk of the agent's account for an agent ('' for none) */
  desk: string;
  /** its Finish Review's message, when no one could take it (to copy); null while it runs */
  undelivered: string | null;
}

/** GET /api/config: what config.json says (not what the bridge runs on: `restartNeeded` names the keys where the two
 *  differ), with what must not leave the bridge masked. */
export interface ConfigResponse {
  /** config.json's rev ('' = no file) */
  rev: string;
  /** why the app can't edit the file ('' = it can) */
  problem: string;
  restartNeeded: string[];
  /** what the bridge listens on now, and where each came from */
  listen: { host: string; port: number; hostFrom: ConfigFrom; portFrom: ConfigFrom };
  /** '' = none (the connect QR then finds Tailscale by itself) */
  publicUrl: string;
  /** null = none; never the URL (an ntfy topic is a secret): where it goes ('' when it doesn't parse) */
  notifyUrl: { origin: string } | null;
  canary: boolean;
  orchestrators: ConfigDesk[];
  /** builtin: one of the built-in three that config.json doesn't set */
  launchProfiles: { name: string; argv: string[]; builtin: boolean }[];
  /** the PC's time zone, which a schedule without tz runs on */
  timezone: string;
  /** the bridge's home dir: a path under it shows from ~ (the repository picker) */
  home: string;
}

export type ConfigFrom = 'env' | 'config' | 'default';

/** PATCH /api/config's body: the file the form read, then the keys it changes (one left out stays as it is). No other
 *  key can be set from the app. `orchestrators` is every Desk, in order: one not named is taken out of the file (409
 *  `running` while it runs), a new name is added; what else an entry has in the file stays. */
export interface ConfigEdit {
  baseRev: string;
  canary?: boolean;
  /** where the connect QR points ('' = none) */
  publicUrl?: string;
  /** one Desk's schedules, all of them in order: one not in the list is taken out; approve: the user's approval of
   *  the commands a Desk set, by id: each its `pending` (the same command in another schedule waits on) */
  schedules?: { desk: string; list: ScheduleFields[]; approve?: Record<string, string> };
  orchestrators?: Array<
    Pick<ConfigDesk, 'name' | 'label' | 'claudeConfigDir' | 'codexHome'> & {
      /** its color ('' none); left out, it stays as it is */
      color?: string;
      /** changes to its other env variables: a value sets (or replaces) one, null takes one out; one not named stays as
       *  it is. The bridge never sends a value back. */
      env?: Record<string, string | null>;
      /** its usual repositories, all of them in order ([] for none); left out, they stay as they are */
      repos?: string[];
      /** the context, in tokens, past which the bridge compacts its conversation itself (0: never; 150000, the default, is
       *  the key's absence); left out, it stays as it is */
      autoCompact?: number;
    }
  >;
  /** changes to launch_profiles, by name: an argv sets (or replaces) one, null takes it out of the file (a built-in one
   *  is its own again); one not named stays */
  launchProfiles?: Record<string, string[] | null>;
}

/** …its answer: the file's new rev, and the keys the bridge now has to restart for. 409 `conflict`: the file changed
 *  since `baseRev` (read the config again); 409 `not_editable`: `problem`'s reason. */
export interface ConfigSaved {
  ok: true;
  rev: string;
  restartNeeded: string[];
}

/** An entry of config.json's orchestrators, as the bridge reads it. */
export interface ConfigDesk {
  name: string;
  label: string;
  /** its env's two paths ('' = unset: the default account, no Codex home) */
  claudeConfigDir: string;
  codexHome: string;
  /** its env's other names (their values stay in the file) */
  otherEnv: string[];
  /** what its Start would refuse, or what looks wrong ('' = nothing) */
  problem: string;
  /** its schedules, in the file's order */
  schedules: ConfigSchedule[];
  /** its usual repositories, in order: absolute (a leading ~ expanded). Its composer offers them */
  repos: string[];
  /** the context, in tokens, past which the bridge compacts its conversation itself (desk.json's auto_compact; 0: never) */
  autoCompact: number;
  /** its color in the app, one of the palette's (settings/DeskSettings.tsx's DESK_COLORS), '' none */
  color: string;
  /** the built-in schedules its Schedules sheet offers to start from, filled for it */
  templates: ScheduleTemplate[];
}

/** A built-in schedule to start from: its fields, filled for a Desk, edited before they are added like any other's. Its id
 *  is '' where the Desk has one of the template's id already (the app gives it a new one). */
export interface ScheduleTemplate {
  key: string;
  label: string;
  about: string;
  fields: ScheduleFields;
}

/** A schedule as the app edits it: when (at, or every within between; on days; in tz), its check (command, a command or
 *  script the bridge runs with /bin/sh -c or its #! line, and wakeOn) and the instruction its Desk gets (prompt). */
export interface ScheduleFields {
  id: string;
  /** '' = its id */
  label: string;
  enabled: boolean;
  /** HH:MM once a day ('' = every) */
  at: string;
  /** minutes (0 = at) */
  every: number;
  /** mon…sun; empty = every day */
  days: string[];
  /** [from, to] HH:MM, only with every; null = all day */
  between: string[] | null;
  /** an IANA zone; '' = the PC's */
  tz: string;
  /** '' = no check: the instruction goes at its time */
  command: string;
  /** '' = change: the output isn't the one last told; new_lines: the lines not told yet */
  wakeOn: '' | 'change' | 'new_lines';
  prompt: string;
}

/** A schedule as config.json has it, and why it doesn't run ('' = it does). */
export interface ConfigSchedule extends ScheduleFields {
  problem: string;
  /** its command's sha256 when a Desk set it and it waits for the user's approval (it doesn't run till then) */
  pending?: string;
}

export interface ClaudeCheck {
  /** ms */
  at: number;
  version: string;
  ok: boolean;
  /** the live test's items that failed */
  failed: string[];
}

export interface OrchestratorView {
  name: string;
  /** '' = use its name (the default orchestrator's, with nothing configured) */
  label: string;
  /** its color in the app (Settings; style.css's [data-desk-color] shade), '' none: the same on every device */
  color: string;
  /** 'hl:<name>' while its child (the bridge's own claude -p) runs, else null: it has no herdr pane, only a transcript */
  paneId: string | null;
  /** the agent panes of the Claude account it runs under */
  agents: string[];
  /** its state */
  headless: HeadlessView;
  /** the user's to-do list on its Desk, oldest first: what its orchestrator wrote down for the
   *  user to do (ticked off with DELETE /api/orchestrators/:name/todos/:id) */
  todos: TodoItem[];
  /** its schedules' state, in config.json's order (what each is: GET /api/config's orchestrators[].schedules) */
  schedules: ScheduleView[];
  /** where its activity log is (GET /api/orchestrators/:name/activity reads it again when `last` changes) */
  activity: ActivityMark;
  /** moves as one of its HTML pages is made, updated or deleted (GET /api/orchestrators/:name/pages reads them again) */
  pages: number;
}

/** GET /api/orchestrators/:name/pages: the Desk's HTML pages, the last updated first. */
export interface PagesResponse {
  pages: DeskPage[];
}
/** /page/<id> opens it. */
export interface DeskPage {
  id: string;
  title: string;
  /** ms: its last update */
  at: number;
  /** ms: it goes from then on */
  until: number;
  /** the latest first; /page/<id>/<n> opens an older one */
  versions: { n: number; at: number }[];
}

/** A schedule's state: when it runs next and what it did last. */
export interface ScheduleView {
  id: string;
  /** config.json's: one off has neither a next time nor a last run */
  enabled: boolean;
  /** ms; in the past: due and waiting (its Desk stopped, the hourly limit); null: it doesn't (off, a problem, a wake-up on its way) */
  nextAt: number | null;
  last: ScheduleResult | null;
}

export interface ScheduleResult {
  /** ms */
  at: number;
  /** false: it failed (text says why) */
  ok: boolean;
  text: string;
}

/** Where a Desk's activity log is. */
export interface ActivityMark {
  /** its newest event's id; 0 before the first */
  last: number;
  /** the newest the user has seen (POST …/activity/seen {id}), on any device */
  seen: number;
  /** and when (ms); null: never */
  seenAt: number | null;
  /** the last of its chat's posts the user has read, those before it too (POST …/activity/seen {read}); none: never */
  read?: ReadMark;
}

/** A post of a Desk's chat: its time (ms) and its number among the posts of that time (a reply's share one). */
export interface ReadMark {
  at: number;
  n: number;
}

/** What an activity event is (the docs' API page says what each has). */
export type ActivityKind =
  | 'deployed'
  | 'restarted'
  | 'worker_started'
  | 'worker_status'
  | 'worker_ended'
  | 'worker_answered'
  | 'worktree_removed'
  | 'report'
  | 'todo_added'
  | 'todo_done'
  | 'todo_dismissed'
  | 'todo_snoozed'
  | 'todo_cleared'
  | 'pr_merged'
  | 'pr_closed'
  | 'schedule_woke'
  | 'schedule_quiet'
  | 'schedule_failed'
  | 'question_asked'
  | 'question_answered'
  | 'question_deferred'
  | 'question_dismissed'
  | 'auto_compact';

/** One thing that happened on a Desk, as its activity log has it. */
export interface ActivityEvent {
  /** its Desk's own count: a later event has a higher one */
  id: number;
  /** ms */
  at: number;
  kind: ActivityKind;
  /** what it is about: a to-do item's text, a schedule's label, a question, a worker's purpose… */
  text: string;
  /** the worker it is about, its herdr name */
  agent: string | null;
  /** its link (a PR) */
  url: string | null;
  /** more of it: a worker's status, the answer given, a schedule's find or failure, the bridge's version */
  detail: string | null;
  /** todo_snoozed: the new due (ms) */
  due: number | null;
  /** how many times: past 1 only for schedule_quiet, its runs in a row */
  count: number;
  /** schedule_quiet: the first of them (ms) */
  since: number | null;
  /** the [yoicks] line its Desk was woken with for it, as its chat shows it */
  notice: string | null;
  /** the tool_use id of the Desk's call it came from: its chat's post after that call */
  toolUse: string | null;
  /** its topic: a report's post's, a to-do item's own, else the one its worker was under then (a topic line's slug) */
  topic: string | null;
}

/** GET /api/orchestrators/:name/activity[?before=<id>] */
export interface ActivityResponse {
  /** newest first, at most 100 */
  events: ActivityEvent[];
  /** there are older ones: ?before=<the last one's id> */
  more: boolean;
}

/** A topic of a Desk's whole transcript (its chat has only the tail), as the bridge reads its posts' topic lines. */
export interface DeskTopic {
  slug: string;
  /** its latest that has one, '' for none */
  summary: string;
  /** its last post's time (ms) */
  last: number | null;
  /** its posts' workers, the first named first */
  workers: string[];
  /** the topic its posts last said it branched from, as written (transcript/topics.ts's underParents), '' for none */
  parent: string;
}

/** GET /api/orchestrators/:name/topics: the first to come first */
export interface TopicsResponse {
  topics: DeskTopic[];
}

/** GET /api/orchestrators/:name/topics/:slug: its posts, oldest first, each an assistant item (one post) */
export interface TopicPostsResponse {
  items: TimelineItem[];
}

/** One thing for the user to do, as its orchestrator wrote it down. */
export interface TodoItem {
  id: string;
  text: string;
  /** the worker it concerns (its herdr name, as an agent's herdrName) */
  agent: string | null;
  /** an http(s) link for it, e.g. the PR */
  url: string | null;
  /** when it is for (ms): the user is reminded once then; null = now */
  due: number | null;
  /** when it was added, or last reworded by its orchestrator (ms) */
  createdAt: number;
  /** why it is there, or what is to be decided: a line or two, the row's second line; null = none */
  note: string | null;
  /** the topic of the work it belongs to (a topic line's slug): its row opens it (nav.ts's openTopic); null = none */
  topic: string | null;
  /** the tool_use id of the `todo` call that added it: the chat finds the post it came from by it (transcript/conversation.ts's
   *  todoSource); null = none (an item from before) */
  source: string | null;
}

export interface HeadlessView {
  status: 'stopped' | 'idle' | 'working' | 'blocked' | 'done' | 'error';
  /** counts its completed turns (an interrupted one isn't) */
  completionSeq: number;
  /** the question waiting for the user (AskUserQuestion): answered with POST /api/orchestrators/:name/answer and its id.
   *  `permission`: it is a use of one of the Desk's own tools (desk.json's tools) to allow or not, which can't be put off */
  pending: { id: string; questions: AskQuestion[]; permission?: boolean } | null;
  /** the questions put off (the panel's Answer later, or a wake-up that waited behind one), oldest first: its turn went on
   *  without their answer, which the same POST and the id still gives (it goes as a message); `dismiss` drops one */
  deferred: { id: string; questions: AskQuestion[] }[];
  usage: HeadlessUsage | null;
  /** what went wrong, kept until the next start or clear */
  warnings: HeadlessWarning[];
  /** the model chosen here: one of models' values, '' for none; POST /api/orchestrators/:name/model sets it */
  model: string;
  /** the model in effect, Claude Code's id ('' until its child has said): a resumed session keeps the model it last
   *  ran on, so with none chosen it is that one */
  activeModel: string;
  /** the models Claude Code offers the account, as its /model lists them (but its 'default'); [] until a child of this bridge has said */
  models: HeadlessModel[];
  /** its last compaction (/compact: the Desk's Compact, POST /api/orchestrators/:name/compact, or Claude Code's own as
   *  the context fills up), until the next turn ends; null: none */
  compact: HeadlessCompact | null;
  /** what its session's compactions did to its context, by the transcript line marking each (its compact boundary's uuid:
   *  the chat item's id), oldest first, the last 20: the chat's divider there says it */
  compactions: HeadlessCompaction[];
  /** its own rules (local.md) changed since its child read them, at its start: POST /api/orchestrators/:name/reload
   *  starts it again on the same session, which reads them */
  rulesStale: boolean;
  /** the wake-ups its running child hasn't been given yet (written 3 s after the first): scripts/redeploy.sh stops
   *  the bridge only while there are none */
  queued: number;
  /** the user's messages its transcript may not show yet, in the order sent: the chat draws each after the transcript's
   *  items until one of them has its id */
  outbox: HeadlessOutgoing[];
}

/** A message the user sent a headless orchestrator, from its write until Claude Code is done with it. */
export interface HeadlessOutgoing {
  /** its uuid as written: the transcript's user item for it carries it (TimelineItem's id) */
  id: string;
  text: string;
  /** how many images it carries (their data stays in the bridge) */
  images: number;
  /** ms, when it was written */
  at: number;
  /** queued: Claude Code holds it behind the turn running; taken: taken in; undelivered: its child ended (a crash, Stop,
   *  Clear, the bridge's restart) before taking it in: POST /api/orchestrators/:name/undelivered resends or dismisses it */
  state: 'queued' | 'taken' | 'undelivered';
}

interface HeadlessCompact {
  state: 'running' | 'done' | 'failed';
  /** the context before, percent of the window; null: unknown */
  from: number | null;
  /** and after; null until Claude Code has said */
  to: number | null;
  /** why it failed ('' = it didn't) */
  error: string;
}

/** What a compaction did to its Desk's context, percent of the window (null: unknown). */
export interface HeadlessCompaction {
  id: string;
  from: number | null;
  to: number | null;
  /** the bridge made it itself, the context past its Desk's auto_compact (its transcript line says manual) */
  auto: boolean;
}

export interface HeadlessModel {
  /** an alias (opus) or a model id */
  value: string;
  displayName: string;
  description: string;
  /** the model id it stands for now */
  resolvedModel: string;
}

export interface UsageWindow {
  /** 0–1 */
  utilization: number;
  /** ms */
  resetsAt: number;
}

export interface HeadlessUsage {
  fiveHour: UsageWindow | null;
  sevenDay: UsageWindow | null;
  /** the account's per-model weekly limits (Fable's, say), named as the server names the model; null until known */
  scoped: Array<UsageWindow & { name: string }> | null;
  /** percent of the context window; null until a turn has ended */
  contextPct: number | null;
  /** when the rate limits were read (ms); 0 = not yet */
  at: number;
}

interface HeadlessWarning {
  kind: string;
  message: string;
  /** ms */
  since: number;
  /** what the Desk offers for it */
  actions: Array<'interrupt' | 'clear'>;
}

/** POST /api/orchestrators/:name/interrupt: `restore` is the user's last message, as sent (its quote line first),
 *  when its turn hadn't ended: back for the composer. */
export interface InterruptResponse {
  ok: true;
  restore?: { text: string; images?: ImageAttachment[] };
}

// ── REST responses (the wire recordings in contract.gen.ts check them) ──

/** POST /api/panes/:id/rename: the name herdr stored (fitted to its name rule) */
export interface RenameResponse {
  ok: true;
  name: string;
}

/** POST /api/agents/:target/clear: the replacement pane */
export interface ClearResponse {
  ok: true;
  paneId: string;
  name: string;
  closedOld: boolean;
  profile: string;
  oldPaneId: string;
}

/** GET /api/orchestrators/:name/rules: an orchestrator's own rules (local.md) and the bundled ones. */
export interface RulesResponse {
  local: string;
  /** what a save names as the text it edits ('': no file yet) */
  rev: string;
  /** false: local.md isn't a regular file (a symlink, say), so the bridge won't replace it */
  editable: boolean;
  /** the bundled rules as this orchestrator gets them */
  builtin: string;
}

/** PUT /api/orchestrators/:name/rules {text, baseRev}: saved. */
export interface RulesSaved {
  ok: true;
  rev: string;
}

/** …or 409 `conflict`: local.md changed on disk since `baseRev`; what is there now. */
export interface RulesConflict extends ApiErrorResponse {
  local: string;
  rev: string;
}

/** POST /api/panes/:id/scroll (and the other bare acknowledgements) */
export interface OkResponse {
  ok: true;
}

/** GET /api/panes/:id/read: `ansi` for format=ansi, else `text`; appScroll on a visible read
 *  (the decision the WS pane_output push carries) */
export interface ReadResponse {
  ansi?: string | null;
  text?: string | null;
  appScroll?: boolean;
}

/** GET /api/panes/:id/transcript: available=false → no Claude transcript for the pane (the
 *  terminal stays); with ?session=&after= only the items past the cursor, else the tail (reset) */
export interface TranscriptResponse {
  available: boolean;
  sessionId?: string;
  items?: TimelineItem[];
  cursor?: number;
  reset?: boolean;
  truncated?: boolean;
}

/** GET /api/panes/:id/question: a blocked Claude pane's open AskUserQuestion, from its transcript (its
 *  tool_use id and every question); id "" for none (or no transcript of it on this host: read its screen) */
export interface QuestionResponse {
  id: string;
  questions?: AskQuestion[];
}

/** POST /api/panes/:id/answer's 409 `question_changed`: the screen wasn't what the answer expected; step is the
 *  question it stopped at (questions.length: the review) */
export interface AnswerConflict extends ApiErrorResponse {
  step: number;
}

/** Every /api error */
export interface ApiErrorResponse {
  error: { code: string; message: string };
}

export interface WsStateMessage {
  type: 'state';
  state: AppState;
}

export interface WsAgentStatusMessage {
  type: 'agent_status';
  paneId: string;
  agent: string | null;
  from: string;
  to: string;
  workspaceLabel: string | null;
  tabLabel: string | null;
}

/** a headless orchestrator's new warning (once per kind and session); name '' with kind 'canary': a
 *  failed claude check (once) */
export interface WsOrchestratorAlertMessage {
  type: 'orchestrator_alert';
  name: string;
  kind: string;
  message: string;
}

export interface WsPongMessage {
  type: 'pong';
}

export interface WsPaneOutputMessage {
  type: 'pane_output';
  paneId: string;
  ansi: string;
  // server-computed from fresh herdr scroll metadata: true for a full-screen app
  // that should receive forwarded SGR wheel events instead of local scrolling.
  appScroll: boolean;
}

export interface WsPaneGoneMessage {
  type: 'pane_gone';
  paneId: string;
}

// Chat-view transcript push. available=false → not a claude pane (or transcript
// not on this host); the client keeps the terminal view. reset=true replaces the
// log (initial load / new session); reset=false appends new items.
export interface WsTranscriptItemsMessage {
  type: 'transcript_items';
  paneId: string;
  available: boolean;
  sessionId?: string;
  items: TimelineItem[];
  cursor: number;
  reset: boolean;
}

export type WsMessage =
  | WsStateMessage
  | WsAgentStatusMessage
  | WsOrchestratorAlertMessage
  | WsPongMessage
  | WsPaneOutputMessage
  | WsPaneGoneMessage
  | WsTranscriptItemsMessage;
