/**
 * shots/index.tsx — the PR screenshots' components (`node tools/e2e/main.ts shots`), each drawn alone: only in a build for them
 * (`vite build --mode shots`: main.tsx), never in the app's. #/shot/<name> draws that shot's component on the fixture's
 * State (the stand-in's /api/state, tools/shots-fixture/) at the page's top left, in a box of a fixed width (a phone's:
 * the viewport's; a PC's: `pc`), does its `act` (a tap that opens its menu…) and says how that went on <body data-shot>:
 * `ready`, `unknown` (no such shot) or `failed` (logged). tools/e2e/shots.ts then shoots [data-shot-clip] (the
 * shot's `clip`, else the menu it opened, else the box) and any dropdown open over it (a menu's, a popover's). Nothing of
 * the app's layout is drawn around it (no topbar, rail or screen), so a change to that layout changes none of these: it
 * shows in the fixture's few full screens (`scenes`) alone. And the data is the fixture's, the same for both builds
 * compared: only the code differs.
 *
 * #/shot lists them, a catalog to look through (`node tools/e2e/main.ts shots --serve DIR`); its <body data-shot="index">
 * gives tools/e2e/shots.ts the list (`window.shotList`).
 *
 * A new component shot: one entry in its feature's list (chat.tsx, todos.tsx…: what it shows; kit.tsx has what more
 * than one uses), drawn on the least of the State that shows it (a menu of one to-do item: a list of that item alone; a frame: an
 * empty Desk) and clipped to it, so a change to a part changes that part's shots alone (tools/e2e/CLAUDE.md, "PR
 * screenshots"). No Tailwind class here (app.css leaves this dir out of its sources, so the app's CSS is the same in both
 * kinds of build): inline styles.
 */
import { MantineProvider } from '@mantine/core';
import { createRoot } from 'react-dom/client';
import { prefetchScreens } from '../app/lazy.tsx';
import { apiGet, loadToken, setToken } from '../shared/api.ts';
import { setAppState, store } from '../shared/store.ts';
import { theme, WIDE_QUERY } from '../theme.ts';
import type { AppState } from '../types.ts';
import { appShots } from './app.tsx';
import { chatShots } from './chat.tsx';
import { deskShots } from './desk.tsx';
import { $, alone, BOXES, type Shot, shown, size, until } from './kit.tsx';
import { questionsShots } from './questions.tsx';
import { reviewShots } from './review.tsx';
import { schedulesShots } from './schedules.tsx';
import { settingsShots } from './settings.tsx';
import { todosShots } from './todos.tsx';
import { topicsShots } from './topics.tsx';

const PC_COLUMN = 712; // a Desk's chat column on a PC 1080px wide: the sidebar's 368px (the rail and the Desk's column) beside it

const shots: Shot[] = [
  ...chatShots,
  ...topicsShots,
  ...questionsShots,
  ...deskShots,
  ...reviewShots,
  ...todosShots,
  ...settingsShots,
  ...schedulesShots,
  ...appShots,
];

/** #/shot lists the shots: tools/e2e/shots.ts reads them, a person picks one */
function Catalog() {
  return (
    // its own scroller: the app's body doesn't scroll
    <div style={{ height: '100dvh', overflowY: 'auto', padding: 16 }}>
      <h1 style={{ fontSize: 18, marginBottom: 4 }}>{`Components (${shots.length})`}</h1>
      <p style={{ fontSize: 13, color: 'var(--color-text-dim)', marginBottom: 12 }}>
        Each is drawn at this window's width: a phone's (390px, 320px) or a PC's (1280px, as shot), as its sizes say.
      </p>
      <ul>
        {shots.map((s) => (
          <li key={s.name}>
            <a href={`#/shot/${s.name}`} style={{ color: 'var(--color-accent)' }}>
              {s.name}
            </a>
            {` · ${(s.sizes ?? ['phone']).join(', ')}`}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A Storage that lives as long as the page. */
function memoryStorage(): Storage {
  const m = new Map<string, string>();
  return {
    get length() {
      return m.size;
    },
    key: (i) => [...m.keys()][i] ?? null,
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => {
      m.set(k, String(v));
    },
    removeItem: (k) => {
      m.delete(k);
    },
    clear: () => m.clear(),
  };
}

/** Draws #/shot/<name> (main.tsx; the stand-in's ?token= gives the api its token). */
export async function mount(): Promise<void> {
  const say = (v: string): void => {
    document.body.dataset.shot = v;
  };
  addEventListener('hashchange', () => location.reload()); // the catalog's links: each shot on a page of its own
  // in place of #app, the shell's column (index.html's first paint in it): the page has the component alone
  const host = document.createElement('div');
  document.getElementById('app')!.replaceWith(host);
  const root = createRoot(host);
  const name = location.hash.replace(/^#\/shot\/?/, '');
  try {
    // each shot from scratch, as tools/e2e/shots.ts's own browser context has it: no draft, quote or seen-done another one left. In
    // a storage of its own, in memory: the origin's (the app opened on it, its unsent drafts) is never touched, but for
    // the token, which loadToken keeps there for the next shot's page
    const token = loadToken();
    Object.defineProperty(window, 'localStorage', { value: memoryStorage(), configurable: true });
    if (token) setToken(token);
    store.seenDone = {}; // read from storage as store.ts loaded
    if (!name) {
      (window as { shotList?: unknown }).shotList = shots.map((s) => ({ name: s.name, sizes: s.sizes ?? ['phone'] }));
      root.render(
        <MantineProvider theme={theme} forceColorScheme="dark">
          <Catalog />
        </MantineProvider>,
      );
      say('index');
      return;
    }
    const shot = shots.find((s) => s.name === name);
    if (!shot) {
      say('unknown');
      return;
    }
    const base = await apiGet<AppState>('/api/state');
    setAppState(shot.state ? shot.state(base) : base);
    await prefetchScreens(); // a lazy screen (app/lazy.tsx) drawn at once, never its spinner
    shot.before?.();
    const node = await shot.draw();
    const width = matchMedia(WIDE_QUERY).matches ? (shot.pc ?? PC_COLUMN) : innerWidth;
    // flow-root: a margin around what it draws is in the shot too
    const box = shot.height
      ? ({ display: 'flex', flexDirection: 'column', height: shot.height } as const)
      : { display: 'flow-root' };
    root.render(
      <MantineProvider theme={theme} forceColorScheme="dark">
        {shot.layout?.includes(size()) && <style>{BOXES}</style>}
        <div id="shot" style={{ width, ...box }}>
          {node}
        </div>
      </MantineProvider>,
    );
    await shown('#shot');
    await shot.act?.();
    const clip = shot.clip
      ? await until(shot.clip, `${name}'s clip`)
      : (!shot.place && alone('.mantine-Menu-dropdown')()) || $('#shot')!;
    clip.setAttribute('data-shot-clip', '');
    say('ready');
  } catch (err) {
    console.error(err);
    say('failed');
  }
}
