/** The full screens `node tools/e2e/main.ts shots` shoots: how the components sit together, shown on the PR but outside the
 *  approval (screenshots-publish.yml). The components themselves are web/src/shots/'s, each alone, so a change to
 *  the layout changes these only. */

/** the chat in `scope` has drawn its transcript: an item not of the outbox, which the State draws before the transcript is read */
const items = (scope: string) =>
  `document.querySelectorAll(${JSON.stringify(`${scope} #chat-log .chat-item:not(.chat-outbox .chat-item)`)}).length > 0`;
/** the Desk on show has given its chat's topics: a phone's topbar Topics, a PC's topics pane listing one */
const topics =
  '!!document.querySelector(\'[data-action="topics-sheet"], #topics-pane [data-pick]:not([data-pick=""])\')';
/** a PC's right pane has read the Desk's pages (none in a build before it listed them, nor on a phone) */
const paged = '(!document.querySelector("[data-pages-pane]") || !!document.querySelector("[data-pages-pane] a"))';
/** a PC's sidebar showing personal's blocked review (p1) has read its screen: its question on its row (none on a phone, whose drawer is shut) */
const asked =
  '(!document.querySelector(\'#sidebar .agent-row[data-pane-id="p1"]\') || !!document.querySelector(\'#sidebar [data-row-prompt="p1"]\'))';
/** the same under review's notice in personal's chat (not under a pane's drawer, which covers the chat and holds its view back before its transcript is in) */
const chatAsked = '!!document.querySelector(\'#screen [data-chat-prompt="review"]\')';
/** A full screen: the app on a route, shot on a phone and on a PC (or at `sizes`, tools/e2e/shots.ts's SIZES ids). `ready` is a JS
 *  expression, true once the screen has drawn what it shows (on its way there it may open an overlay, once). `extra`: shot
 *  only when `--only` names it (site/screens.sh's), never on a PR. */
export interface Scene {
  name: string;
  hash: string;
  ready: string;
  sizes?: string[];
  extra?: boolean;
}

/** Named screen-*, so no component's name is one of theirs. */
export const scenes: Scene[] = [
  // a running Desk: its topbar, status bar, chat and composer; a PC's rail and panel beside it
  { name: 'screen-home', hash: '#/desk/personal', ready: `${items('')} && ${asked} && ${chatAsked} && ${paged}` },
  // a pane over the Desk it was opened from: a PC's in the middle, the rail beside it, the Desk and its panel dimmed
  // around it. The drawer opens once the Desk has given its topics: it suspends the Desk's view, which then drops a
  // transcript read still on its way (no topics)
  {
    name: 'screen-pane',
    hash: '#/desk/personal',
    sizes: ['pc'],
    ready: `${items('#screen')} && ${topics} && (${items('.agent-drawer')} || void (location.hash = '#/pane/p5')) && ${asked} && ${paged}`,
  },
  // Settings over the Desk: a PC's dialog
  {
    name: 'screen-settings',
    hash: '#/desk/personal',
    sizes: ['pc'],
    ready: `${items('#screen')} && (!!document.querySelector('#screen-settings [data-desk-editor]') || void (location.hash = '#/settings')) && ${asked} && ${chatAsked} && ${paged}`,
  },
  // the landing's: a phone's drawer of Desks open over the running Desk by its Needs you, on personal's agents, one waiting
  {
    name: 'screen-drawer',
    hash: '#/desk/personal',
    sizes: ['phone'],
    extra: true,
    ready: `${items('#screen')} && (!!document.querySelector('[data-desk-drawer] #desk-panel [data-row-prompt="p1"]') || void (document.querySelector('[data-desk-drawer]') || document.querySelector('[data-action="needs"]')?.click()))`,
  },
];
