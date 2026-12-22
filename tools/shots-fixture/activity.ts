/** The Desks' activity logs (GET /api/orchestrators/:name/activity), which the topics' news dots read. */
import type { ActivityEvent, ActivityResponse } from '../../web/src/types.ts';
import { at, T0 } from './time.ts';

const ev = (
  id: number,
  when: number,
  kind: ActivityEvent['kind'],
  text: string,
  rest: Partial<ActivityEvent> = {},
): ActivityEvent => ({
  id,
  at: when,
  kind,
  text,
  agent: null,
  url: null,
  detail: null,
  due: null,
  count: 1,
  since: null,
  notice: null,
  toolUse: null,
  topic: null,
  ...rest,
});
const PR119 = 'https://github.com/o/herdr-yoicks/pull/119';
/** Newest first: personal's day, its last look at 08:35 (its State's mark: seen 9); work's, its topics' news (review's since
 *  its last look). The other Desk has none yet. */
export const activity: Record<string, ActivityResponse> = {
  personal: {
    more: false,
    events: [
      ev(14, at(0, 8, 58), 'worker_status', 'blocked', {
        agent: 'review',
        notice: '[yoicks] review: working → blocked',
      }),
      ev(13, at(0, 8, 55), 'schedule_quiet', 'Review requests', { count: 3, since: at(0, 8, 25) }),
      ev(12, at(0, 8, 50), 'todo_added', 'Merge PR #119 once its CI is green', { agent: 'review', url: PR119 }),
      ev(11, at(0, 8, 49), 'report', 'opened PR #119: the to-do list, bridge side', { agent: 'review', url: PR119 }),
      ev(10, at(0, 8, 40), 'worker_status', 'done', {
        agent: 'flaky-test',
        notice: '[yoicks] flaky-test: working → done',
      }),
      ev(9, at(0, 8, 31), 'deployed', 'Cq7xT0bA', { detail: 'v0.4.0' }),
      ev(8, at(0, 8, 20), 'schedule_woke', 'Review requests', { detail: 'its check found 1 new line' }),
      ev(7, at(0, 8, 5), 'todo_done', 'Rotate the ntfy token on the PC'),
      ev(6, at(0, 7, 55), 'todo_snoozed', 'Delete ~/backup.tgz', { due: at(1, 9) }),
      ev(5, at(0, 7, 40), 'question_answered', 'Which PR goes first?', { detail: '#119' }),
      ev(4, at(0, 7, 35), 'question_asked', 'Which PR goes first?'),
      ev(3, at(0, 7, 30), 'worker_started', 'Find why the sidebar test flakes on CI', { agent: 'flaky-test' }),
      ev(2, at(-1, 18), 'schedule_woke', 'Evening summary', { detail: 'its instruction' }),
      ev(1, at(-1, 17, 23), 'deployed', 'B4kQ9x2a', { detail: 'v0.3.9' }),
    ],
  },
  work: {
    more: false,
    events: [
      ev(2, T0 - 3 * 60_000, 'worker_status', 'blocked', {
        agent: 'review',
        notice: '[yoicks] review: working → blocked',
      }),
      ev(1, T0 - 23 * 60_000, 'report', 'opened PR #131 with the fix and its test', { agent: 'flaky-test' }),
    ],
  },
};
