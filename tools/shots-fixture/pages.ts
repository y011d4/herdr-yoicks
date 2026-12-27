/** The Desks' HTML pages (GET /api/orchestrators/:name/pages), which a PC's right pane and a phone's topics' sheet list. */
import type { DeskPage } from '../../web/src/types.ts';
import { at } from './time.ts';

const page = (n: number, when: number, title: string): DeskPage => ({ id: `${n}`.padStart(32, '0'), title, at: when });
/** The last updated first: personal's more than half the pane shows, one title longer than a row. The other Desk has none. */
export const pages: Record<string, DeskPage[]> = {
  personal: [
    page(1, at(0, 8, 48), 'Topics pane: three layouts compared'),
    page(2, at(0, 7, 20), 'Test times, before and after'),
    page(3, at(-1, 16), 'Reconnect race: what happens when the socket drops in the middle of a turn'),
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
};
