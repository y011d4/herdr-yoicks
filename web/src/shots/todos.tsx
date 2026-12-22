/** A Desk's to-do list, then each thing an item does, on a list of that item alone. */
import { Todos } from '../todos/Todos.tsx';
import { $, blur, desk, noop, press, type Shot, shown, swipe, tap, todoShot } from './kit.tsx';

export const todosShots: Shot[] = [
  // a Desk's to-do list, every kind of item: a PR's (its host and number, its worker, its topic, its note), one due now, and Later
  // opened on one due tomorrow; each shot after it draws the one item it acts on
  {
    name: 'todo-list',
    sizes: ['phone', 'pc'],
    pc: 300,
    pad: 16,
    draw: () => <Todos o={desk('personal')} now={Date.now()} ask={noop} />,
    act: async () => {
      await tap('[data-action=todo-later]', '[data-todo="0a0b0c"]');
      blur();
    },
  },
  // a to-do item's menu, and Snooze…'s choices right under Snooze… in it (at 320px too: a label and its day on two lines; on
  // a PC in the Desk's column), and under them Pick a date & time…'s day and time of day, 24-hour
  { name: 'todo-menu', pad: 16, draw: todoShot('a1b2c3'), act: () => tap('.desk-todo', '[data-todo-menu]') },
  {
    name: 'todo-snooze',
    sizes: ['phone', 'narrow-phone', 'pc'],
    pc: 300,
    pad: 16,
    draw: todoShot('d4e5f6'),
    act: async () => {
      await tap('.desk-todo', '[data-todo-menu]');
      await tap('[data-todo-menu] [data-action=todo-snooze]', '[data-snooze]');
    },
  },
  {
    name: 'todo-snooze-own',
    sizes: ['phone', 'pc'],
    pc: 300,
    pad: 16,
    draw: todoShot('d4e5f6'),
    act: async () => {
      await tap('.desk-todo', '[data-todo-menu]');
      await tap('[data-todo-menu] [data-action=todo-snooze]', '[data-snooze]');
      await tap('[data-todo-menu] [data-action=snooze-own]', '[data-snooze-time]');
    },
  },
  // on a PC (a mouse: no ○), in the Desk's column, an item hovered shows ✓ and ⋯ over its right end, as an agent row its own (here focused from
  // the keyboard, which shows them too: a shot has no pointer); one ticked off (a phone's ○) says so, with Undo, until its
  // request goes
  {
    name: 'todo-hover',
    sizes: ['pc'],
    pc: 300,
    pad: 20,
    draw: todoShot('d4e5f6'),
    act: async () => {
      (await shown('[data-todo="d4e5f6"]')).focus();
    },
  },
  {
    name: 'todo-undo',
    sizes: ['phone', 'pc'],
    pc: 300,
    pad: 20,
    draw: todoShot('d4e5f6'),
    act: async () => {
      await tap('[data-todo="d4e5f6"] [data-action=todo-check]', '[data-todo-undo]');
      blur();
    },
  },
  // a touch screen's: an item swiped right, past where a lift ticks it off (the finger still down); one swiped left, Snooze,
  // Dismiss and More out (lifted); and a long press's sheet of its actions
  {
    name: 'todo-swipe-done',
    pad: 20,
    draw: todoShot('d4e5f6'),
    act: async () => {
      await swipe('[data-todo="d4e5f6"]', 0.45, false);
      await shown('[data-armed]');
    },
  },
  {
    name: 'todo-swipe-more',
    pad: 20,
    draw: todoShot('d4e5f6'),
    act: async () => {
      await swipe('[data-todo="d4e5f6"]', -0.9, true);
      await shown('[data-swipe=left] [data-todo-acts]');
    },
  },
  // (the PR's item: its note in full there)
  {
    name: 'todo-longpress',
    pad: 20,
    draw: todoShot('a1b2c3'),
    act: async () => {
      await press('[data-todo="a1b2c3"]');
      await shown('[data-todo-sheet] [data-action=todo-done]');
    },
    clip: () => $('.row-sheet-content'),
  },
  // Snooze's choices where it was tapped: under Snooze… in the sheet, and for a swipe's Snooze under the item
  {
    name: 'todo-longpress-snooze',
    pad: 20,
    draw: todoShot('d4e5f6'),
    act: async () => {
      await press('[data-todo="d4e5f6"]');
      await tap('[data-todo-sheet] [data-action=todo-snooze]', '[data-todo-sheet] [data-snooze-at]');
      blur();
    },
    clip: () => $('.row-sheet-content'),
  },
  {
    name: 'todo-swipe-snooze',
    pad: 20,
    draw: todoShot('d4e5f6'),
    act: async () => {
      await swipe('[data-todo="d4e5f6"]', -0.9, true);
      await tap('[data-todo-acts="d4e5f6"] [data-action=swipe-snooze]', '[data-snooze-panel]');
      blur();
    },
  },
];
