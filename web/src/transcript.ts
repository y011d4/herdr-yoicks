/**
 * transcript.ts — Claude Code's transcript items (TimelineItem), which a pane's or a Desk's chat draws. What is read from
 * them is in transcript/ (pure): markdown.ts, notices.ts, posts.ts, quotes.ts, conversation.ts, topics.ts.
 *
 * TimelineItem mirrors the Go bridge's (internal/model/types.go): the two share
 * only the wire contract (same rule as types.ts). Keep the two in sync.
 */

export interface TodoEntry {
  content: string;
  status: string;
}

export interface AskOption {
  label: string;
  description: string;
  // what the option looks like (code, a layout), as the model wrote it: shown as text, never HTML
  preview?: string;
}

export interface AskQuestion {
  question: string;
  header: string;
  multiSelect: boolean;
  options: AskOption[];
}

export type TimelineItem =
  // images: the ones sent with it, as data: URLs (absent when none); id: its line's uuid (absent when none), a headless
  // orchestrator's outbox entry's; from: of several sent in one turn (conversationItems), the turn's id on the first, '' on the last
  | { kind: 'user'; text: string; images?: string[]; id?: string; from?: string; sidechain: boolean; ts: number | null }
  // suggest: a Desk's post's, what it suggests the user answer it with (conversationItems); refused: the model's safeguards
  // stopped the reply, its text Claude Code's words for it (absent for any other)
  | { kind: 'assistant'; text: string; suggest?: string[]; refused?: boolean; sidechain: boolean; ts: number | null }
  | { kind: 'thinking'; text: string; truncated: boolean; sidechain: boolean; ts: number | null }
  | {
      kind: 'tool_use';
      id: string;
      name: string;
      summary: string;
      todos: TodoEntry[] | null;
      ask: AskQuestion[] | null;
      sidechain: boolean;
      ts: number | null;
    }
  | {
      kind: 'tool_result';
      forId: string | null;
      text: string;
      truncated: boolean;
      isError: boolean;
      sidechain: boolean;
      ts: number | null;
    };
