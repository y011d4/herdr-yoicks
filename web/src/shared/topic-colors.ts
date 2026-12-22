/** shared/topic-colors.ts — a topic's color, one of theme.ts's TOPIC_COLORS (Mantine's names): the one this browser gave it
 *  as a Desk's chat showed it (colorTopics), else its slug's hash's. */
import { TOPIC_COLORS } from '../theme.ts';
import { stored } from './storage.ts';

const KEY = 'herdr_topic_colors';
const KEEP = 300; // ponytail: the latest given; an older topic shown again gets one afresh (one of the chat on show stays)
let kept: Record<string, string> = stored(KEY, {});

// FNV-1a: the slug's own color, where none was given (and where a pick starts)
const hashed = (slug: string): number => {
  let h = 0x811c9dc5;
  for (let i = 0; i < slug.length; i++) h = Math.imul(h ^ slug.charCodeAt(i), 0x01000193);
  return (h >>> 0) % TOPIC_COLORS.length;
};
const given = (slug: string): number => TOPIC_COLORS.indexOf(kept[slug] as (typeof TOPIC_COLORS)[number]); // -1: none (or a color no longer in the palette)

/** Topic `slug`'s color, Mantine's name for it (`teal.8`). */
export const topicColor = (slug: string): string => TOPIC_COLORS[given(slug) < 0 ? hashed(slug) : given(slug)];
/** Topic `slug`'s color as CSS. */
export const topicCss = (slug: string): string => `var(--mantine-color-${topicColor(slug).replace('.', '-')})`;

/** A Desk's chat shows topics `slugs`, in the order they came: each with no color yet gets the one fewest of them have
 *  (a tie: the first from its hash's on), and this browser keeps it. So topics shown together differ while there are
 *  colors to go round, a topic keeps its color, and the same chat gives the same colors seen at once or topic by topic. */
export function colorTopics(slugs: string[]): void {
  if (slugs.every((s) => given(s) >= 0)) return;
  kept = { ...stored(KEY, {}), ...kept }; // another tab's too
  const n = TOPIC_COLORS.map((_, c) => slugs.filter((s) => given(s) === c).length);
  for (const s of slugs) {
    if (given(s) >= 0) continue;
    const h = hashed(s);
    let pick = h;
    for (let k = 1; k < n.length; k++) if (n[(h + k) % n.length] < n[pick]) pick = (h + k) % n.length;
    n[pick]++;
    kept[s] = TOPIC_COLORS[pick];
  }
  const all = Object.keys(kept); // the oldest first: past KEEP, those of no topic of this chat go first
  for (const s of all.sort((a, b) => +slugs.includes(a) - +slugs.includes(b)).slice(0, all.length - KEEP))
    delete kept[s];
  try {
    localStorage.setItem(KEY, JSON.stringify(kept));
  } catch {
    /* this page's only */
  }
}
