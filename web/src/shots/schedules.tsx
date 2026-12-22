/** A Desk's Schedules sheet and a schedule's editor. */
import { openSchedules, SchedulesSheet } from '../schedules/SchedulesSheet.tsx';
import { WIDE_QUERY } from '../theme.ts';
import { $, type Shot, shown, tap, until } from './kit.tsx';

/** a check written as a script (made up) */
const CHECK_SCRIPT = `#!/usr/bin/env python3
import json, subprocess

out = subprocess.run(["gh", "search", "prs", "--review-requested=@me", "--state=open", "--json", "url,title"], capture_output=True, text=True, check=True)
for pr in json.loads(out.stdout):
    print(pr["url"], pr["title"])
`;

export const schedulesShots: Shot[] = [
  // a Desk's Schedules sheet (personal: one that ran, one whose check fails, one turned off whose command waits for
  // approval), a schedule's editor (the failing one: every, between, days, its check), a new one's (at a time) and one
  // from the To-do watch template: Add from template…'s menu open, and the editor it fills
  {
    name: 'schedules',
    sizes: ['phone', 'pc'],
    before: () => openSchedules('personal'),
    draw: () => <SchedulesSheet />,
    act: () => shown('.schedules-sheet [data-schedule]'),
    clip: () => $('.schedules-sheet'),
  },
  {
    name: 'schedule-edit',
    before: () => openSchedules('personal'),
    draw: () => <SchedulesSheet />,
    clip: () => $('.schedules-sheet'),
    act: () => tap('[data-schedule=reviews] [data-action=schedule-open]', '[data-schedule-editor=reviews]'),
  },
  // one whose check command its Desk set: shown whole over Approve, Run now off
  {
    name: 'schedule-approve',
    before: () => openSchedules('personal'),
    draw: () => <SchedulesSheet />,
    clip: () => $('.schedules-sheet'),
    act: () =>
      tap(
        '[data-schedule=backup] [data-action=schedule-open]',
        '[data-schedule-editor=backup] [data-action=schedule-approve]',
      ),
  },
  {
    name: 'schedule-new',
    before: () => openSchedules('personal'),
    draw: () => <SchedulesSheet />,
    clip: () => $('.schedules-sheet'),
    act: () =>
      tap('.schedules-sheet [data-action=schedule-add]', '.schedules-sheet [data-schedule-editor] [data-field=at]'),
  },
  {
    name: 'schedule-templates',
    before: () => openSchedules('personal'),
    draw: () => <SchedulesSheet />,
    clip: () => $('.schedules-sheet'),
    act: () =>
      tap('.schedules-sheet [data-action=schedule-from-template]', '[data-templates] [data-template=todo-watch]'),
  },
  {
    name: 'schedule-template',
    before: () => openSchedules('personal'),
    draw: () => <SchedulesSheet />,
    clip: () => $('.schedules-sheet'),
    act: async () => {
      await tap('.schedules-sheet [data-action=schedule-from-template]', '[data-templates] [data-template=todo-watch]');
      await tap(
        '[data-templates] [data-template=todo-watch]',
        '.schedules-sheet [data-schedule-editor=todo-watch] [data-field=every]',
      );
    },
  },
  // the check opened over the whole screen (⤢), a script in it: unwrapped, its long line past the edge; a PC's in focus
  {
    name: 'schedule-check',
    sizes: ['phone', 'pc'],
    before: () => openSchedules('personal'),
    draw: () => <SchedulesSheet />,
    clip: () => $('[data-check-editor]'),
    act: async () => {
      await tap('[data-schedule=reviews] [data-action=schedule-open]', '[data-schedule-editor=reviews]');
      await tap('[data-action=check-expand]', '[data-check-editor] textarea');
      const t = $<HTMLTextAreaElement>('[data-check-editor] textarea')!;
      t.value = CHECK_SCRIPT;
      if (matchMedia(WIDE_QUERY).matches) await until(() => document.activeElement === t, 'the script in focus');
    },
  },
  // its lower part: what wakes the Desk (a check, counting new lines), the instruction and the example of the message
  {
    name: 'schedule-wake',
    before: () => openSchedules('personal'),
    draw: () => <SchedulesSheet />,
    clip: () => $('.schedules-sheet [data-field=wake]'),
    act: async () => {
      await tap('.schedules-sheet [data-action=schedule-from-template]', '[data-templates] [data-template=todo-watch]');
      await tap(
        '[data-templates] [data-template=todo-watch]',
        '.schedules-sheet [data-schedule-editor=todo-watch] [data-field=example]',
      );
    },
  },
];
