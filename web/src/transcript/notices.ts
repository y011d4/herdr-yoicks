/** transcript/notices.ts — the bridge's `[yoicks] …` lines in a user turn (splitNotices, lastBlocked), and an interrupt's
 *  and a compaction's lines (isInterrupt, cuts, COMPACTION), a reply the safeguards stopped (stoppedReply). */
import type { TimelineItem } from '../transcript.ts';

// the bridge writes each of its lines at a line's start: an indented one is the user's (a list item's, a quote's)
const YOICKS_NOTICE = /^\[yoicks\] /;
// a notice about a worker, named as herdr names agents: its status change (`<name>: <from> → <to>`), start
// (`started <name> (pane …`) or task (`sent to <name>: …`, `not sent to <name>: …`); the name is a button that
// opens it (chat/Workers.tsx's Notice): [1] what comes before it, [2] the name, [3] the rest
export const WORKER_NOTICE =
  /^(\[yoicks\] (?:started |(?:not )?sent to )?)([a-z][a-z0-9_-]{0,31})((?:: | \(pane ).*)$/s;
// what is one notice over several lines, drawn folded: a schedule's wake-up's instruction of the user's
// (internal/schedule/schedule.go's message), each later line of it a `[yoicks] | …`, and a Clear's handover [1]
// (internal/app/headless_handover.go), each of its records a `[yoicks] > …`
export const FOLDED =
  /^\[yoicks\] (?:the user's instruction for it|(handover from the conversation before this Clear)): /;
const FOLDED_MORE = /^\[yoicks\] (?:\||(>))(?: |$)/;

// the user items conversationItems makes from a tool's result (a notice, an answer): no turn of their own
export const fromTool = new WeakSet<TimelineItem>();
export const made = (it: TimelineItem): TimelineItem => {
  fromTool.add(it);
  return it;
};

// The user turn Claude Code writes where a turn was interrupted (■, Esc): never the user's words
const INTERRUPTED = /^\[Request interrupted by user(?: for tool use)?\]$/;
/** Whether `it` is that turn (those very words as an image's caption, or as a question's answer, are the user's). */
export const isInterrupt = (it: TimelineItem): boolean =>
  it.kind === 'user' && !it.images?.length && !fromTool.has(it) && INTERRUPTED.test(it.text.trim());
// where a compaction cut the conversation, or a /compact failed (the bridge's lines at the transcript's own: chat/ChatItem.tsx's
// divider): Claude Code's own, mid-turn, is no turn's start
export const COMPACTION =
  /^\[yoicks\] (?:compacted(?<auto> automatically)?|compaction (?<failed>failed)(?:: (?<why>[\s\S]*))?)$/;

/** The place in `items` of the reply the model's safeguards stopped, while it is the last one and no compaction has worked
 *  since; -1: none. */
export function stoppedReply(items: TimelineItem[]): number {
  for (let i = items.length; i--; ) {
    const it = items[i];
    // (a question or a worker's start is a reply that came through too)
    if (it.kind !== 'user' || fromTool.has(it)) return it.kind === 'assistant' && it.refused ? i : -1;
    const compacted = !it.images?.length && COMPACTION.exec(it.text);
    if (compacted && !compacted.groups!.failed) return -1;
  }
  return -1;
}

/** What an interrupt did to a chat's item: 'sent', the user's message it cut short; 'reply', the last thing said in
 *  answer to it; 'mark', the interrupt's own line when the item right over it says so already. */
export type Cut = 'sent' | 'reply' | 'mark';

/**
 * What each interrupt in `items` (a chat's, as it shows them) cut short, by index. Going back from the interrupt:
 * the last thing the assistant said is the reply cut off, and the first message of the user's own is the one
 * interrupted (the one a Desk's ■ gives back to the composer), past whatever the turn did in between (tools, a
 * line made from a tool's result, a compaction's). That message ends the search: a [yoicks] line that began the turn
 * (a wake-up), a turn Claude Code wrote itself (a background task's event) or an earlier interrupt ends it with no message. The interrupt's own line is kept only where the item right
 * over it carries neither mark (a turn's tools between them, or nothing marked).
 */
export function cuts(items: TimelineItem[]): Map<number, Cut> {
  const out = new Map<number, Cut>();
  items.forEach((it, i) => {
    if (!isInterrupt(it)) return;
    let said = false;
    for (let j = i - 1; j >= 0; j--) {
      const p = items[j];
      if (p.sidechain) continue;
      if (p.kind === 'assistant' && !said) out.set(j, 'reply');
      said ||= p.kind === 'assistant';
      if (p.kind !== 'user' || fromTool.has(p)) continue;
      const pictured = !!p.images?.length; // its words are a caption then: the user's, whatever they say
      if (!pictured && COMPACTION.test(p.text)) continue;
      if (pictured || (!isInterrupt(p) && !INJECTED_USER_TURN.test(p.text) && splitNotices(p.text).body))
        out.set(j, 'sent');
      break;
    }
    const over = out.get(i - 1);
    if (over === 'sent' || over === 'reply') out.set(i, 'mark');
  });
  return out;
}

/**
 * A user turn's leading and trailing `[yoicks] …` lines (the bridge's own word to a headless
 * orchestrator: a worker's status change or start, a restart), apart from the user's own words
 * between them: one turn can hold both (a notice pasted into a message, say). A schedule's instruction and a Clear's
 * handover are one notice each, their lines without the bridge's marks (FOLDED).
 */
export function splitNotices(text: string): { before: string[]; body: string; after: string[] } {
  const lines = text.split('\n');
  const edge = (l: string): boolean => YOICKS_NOTICE.test(l) || !l.trim();
  let a = 0;
  let b = lines.length;
  while (a < b && edge(lines[a])) a++;
  while (b > a && edge(lines[b - 1])) b--;
  const notices = (ls: string[]): string[] =>
    ls
      .filter((l) => YOICKS_NOTICE.test(l))
      .map((l) => l.trim())
      .reduce<string[]>((out, l) => {
        const more = FOLDED_MORE.exec(l);
        const head = more && FOLDED.exec(out.at(-1) ?? '');
        if (head && !head[1] === !more[1]) out[out.length - 1] += `\n${l.slice(more[0].length)}`;
        else out.push(l);
        return out;
      }, []);
  return { before: notices(lines.slice(0, a)), body: lines.slice(a, b).join('\n'), after: notices(lines.slice(b)) };
}

// a worker's status change, as the bridge wakes its Desk with it (headless_wakeups.go's watchStep): `[yoicks] <name>: <from> → <to>`
export const STATUS_NOTICE = /^\[yoicks\] ([a-z][a-z0-9_-]{0,31}): [a-z]+ → ([a-z]+)/;

/**
 * Where a Desk's chat (`items`) last told each worker's status, for those it last told turned blocked: by item index, the
 * positions of those lines among its notices (splitNotices' before, then after). The chat's card of what the worker
 * waits on goes under that line alone (chat/Workers.tsx's WorkerAsks), not under an earlier wait's.
 */
export function lastBlocked(items: TimelineItem[]): Map<number, number[]> {
  const last = new Map<string, [number, number] | null>();
  items.forEach((it, i) => {
    if (it.kind !== 'user') return;
    const { before, after } = splitNotices(it.text);
    [...before, ...after].forEach((l, j) => {
      const m = STATUS_NOTICE.exec(l);
      if (m) last.set(m[1], m[2] === 'blocked' ? [i, j] : null);
    });
  });
  const out = new Map<number, number[]>();
  for (const at of last.values()) if (at) out.set(at[0], [...(out.get(at[0]) ?? []), at[1]]);
  return out;
}

// User turns Claude Code writes itself: background-task wakeups, reminders, slash
// commands and their output, `!` shell runs. (`<pasted_content>` is the user's
// own paste, so it stays.)
export const INJECTED_USER_TURN =
  /^\s*<(task-notification|system-reminder|local-command-[\w-]+|command-(name|message|args)|bash-(input|stdout|stderr))>/;
