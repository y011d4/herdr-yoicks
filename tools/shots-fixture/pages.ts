/** The Desks' HTML pages (GET /api/orchestrators/:name/pages): a PC's right pane, a phone's topics' sheet and a stopped Desk's
 *  screen (side's) list them. */
import type { DeskPage } from '../../web/src/types.ts';
import { at } from './time.ts';

/** `updated` when, the latest first, each a version */
const page = (n: number, updated: number | number[], title: string): DeskPage => {
  const versions = [updated].flat().map((when, i, all) => ({ n: all.length - i, at: when }));
  const when = versions[0].at;
  return { id: `${n}`.padStart(32, '0'), title, at: when, until: when + 30 * 86_400_000, versions };
};
/** The last updated first: personal's more than half the pane shows, one title longer than a row. */
export const pages: Record<string, DeskPage[]> = {
  personal: [
    page(1, [at(0, 8, 48), at(-1, 18, 5), at(-1, 15)], 'Topics pane: three layouts compared'),
    page(2, at(0, 7, 20), 'Test times, before and after'),
    page(3, [at(-1, 16), at(-2, 9, 30)], 'Reconnect race: what happens when the socket drops in the middle of a turn'),
    page(4, at(-1, 7), 'Release checklist for v0.2'),
    page(5, at(-2, 12), 'Import job: rows per second'),
    page(6, at(-3, 5, 55), 'Icon sizes compared'),
    page(7, at(-4, 5, 18), 'Bundle size by module'),
    page(8, at(-5, 4, 41), 'Keyboard shortcuts, all of them'),
    page(9, at(-6, 4, 4), 'Color contrast of the ten topic colors'),
    page(10, at(-7, 3, 27), 'Schedules: a week on one page'),
    page(11, at(-8, 2, 50), 'Docs search: what people look for'),
    page(12, at(-9, 2, 13), 'Flaky tests of the last month'),
  ],
  work: [
    page(13, at(0, 8, 30), 'Config loader: every old format, and what the new one makes of it'),
    page(14, at(-1, 11, 5), 'Coverage by package'),
  ],
  side: [page(15, [at(-1, 10), at(-2, 14)], 'Landing page: two headers compared'), page(16, at(-3, 9), 'Link check')],
};
