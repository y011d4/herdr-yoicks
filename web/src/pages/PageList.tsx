/**
 * pages/PageList.tsx — a Desk's pages, one list wherever they show (Pages.tsx): each opened by its line; its ⋯ has its older
 * versions, Ask the orchestrator and Delete…, Select ticks several to delete. A chunk of its own (app/lazy.tsx).
 */
import { ActionIcon, Button, CloseButton, Menu, Text } from '@mantine/core';
import { useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { confirmModal } from '../app/Modals.tsx';
import { apiDelete } from '../shared/api.ts';
import { HEAD_BUTTON, Head, HeadButton, Note, ROW_COLOR } from '../shared/Column.tsx';
import { draftKey, setQuote } from '../shared/drafts.ts';
import { showToast } from '../shared/notify.ts';
import { askAction, DOTS, icon, RowMenuItems, useRowMenu } from '../shared/rows.tsx';
import { deskNamed, useStore } from '../shared/store.ts';
import { dueLabel } from '../todos/todos.ts';
import { pageQuote } from '../transcript/quotes.ts';
import type { DeskPage } from '../types.ts';

const DELETE_ICON = icon('M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15');
const TAB = { target: '_blank', rel: 'noopener' } as const;

const day = (at: number): string => dueLabel(at, Date.now()).text;
const count = (n: number): string => `${n} page${n === 1 ? '' : 's'}`;
/** when it was added or last updated (`now`: as its latest version, by number), and the day it is kept until */
const about = ({ versions: v, at, until }: DeskPage, now = `${v.length} versions, updated`): string =>
  `${v.length > 1 ? now : 'added'} ${day(at)} · kept until ${day(until).split(' ')[0]}`;

/** Asks whether to delete `gone`, with what goes (each title opens its page, for a last look); `again`: one was updated as
 *  it asked before. */
function sure(gone: DeskPage[], again: boolean): Promise<boolean> {
  const n = count(gone.length);
  return confirmModal(
    `Delete ${n}?`,
    <>
      {/* where the focus starts: not on a button */}
      <div tabIndex={-1} data-autofocus="" className="outline-none">
        {again && 'Updated while this was open. '}Every version goes for good, and the links stop working.
      </div>
      <div className="mt-3 max-h-[40vh] overflow-y-auto" data-pages-gone="">
        {gone.map((p) => (
          <a
            key={p.id}
            {...TAB}
            href={`/page/${p.id}`}
            className="block py-1.5 text-(--color-accent) no-underline wrap-anywhere"
          >
            {p.title}
            <Text span fz={12} c="dimmed" display="block">
              {about(p)}
            </Text>
          </a>
        ))}
      </div>
    </>,
    `Delete ${n}`,
    true,
    true,
  );
}

async function deletePages(desk: string, gone: DeskPage[]): Promise<void> {
  const url = `/api/orchestrators/${encodeURIComponent(desk)}/pages/`;
  const failed = (await Promise.allSettled(gone.map((p) => apiDelete(url + p.id)))).filter(
    (d) => d.status === 'rejected',
  );
  if (failed.length)
    showToast(`Could not delete ${failed.length} of ${count(gone.length)}`, (failed[0].reason as Error).message);
}

const MORE = 'h-12 w-11 shrink-0 mouse:mr-2 mouse:h-6 mouse:min-h-0 mouse:w-7 mouse:min-w-0';

/** A page's ⋯: what it is, its older versions, Ask the orchestrator (`ask`: where the Desk has a composer; `off` while its
 *  question is open), Delete…. */
function PageMenu({
  page: p,
  ask,
  off,
  remove,
}: {
  page: DeskPage;
  ask?: () => void;
  off: boolean;
  remove: () => void;
}) {
  const [menu, leave] = useRowMenu();
  const [, ...older] = p.versions;
  return (
    <Menu {...menu} offset={8} width={272} middlewares={{ flip: true, shift: true, size: true }}>
      <Menu.Target>
        <ActionIcon
          variant="subtle"
          color="gray"
          c="dimmed"
          className={MORE}
          data-action="page-more"
          aria-label={`More for ${p.title}`}
          title="Older versions, ask, delete"
        >
          {icon(DOTS)}
        </ActionIcon>
      </Menu.Target>
      {/* no taller than the room it has: the versions scroll, Delete… stays in sight (under a title of many lines, or on
          a phone on its side, the whole menu scrolls); too little: the least height has it open on the other side */}
      <Menu.Dropdown className={`flex flex-col overflow-y-auto ${older.length ? 'min-h-44' : 'min-h-28'}`}>
        <Menu.Label fw={400} className="shrink-0 wrap-anywhere">
          <Text fz={13} c="dark.0">
            {p.title}
          </Text>
          {about(p, `v${p.versions[0].n},`)}
        </Menu.Label>
        {!!older.length && (
          <>
            <Menu.Divider />
            <Menu.Label className="shrink-0">Older versions</Menu.Label>
            <div className="max-h-60 min-h-11 overflow-y-auto overscroll-contain mouse:max-h-72">
              {older.map((v) => (
                <Menu.Item
                  key={v.n}
                  component="a"
                  {...TAB}
                  href={`/page/${p.id}/${v.n}`}
                  className="min-h-11 lg:mouse:min-h-8 lg:mouse:py-1"
                  rightSection={
                    <Text span fz={12} c="dimmed" className="tabular-nums">
                      {day(v.at)}
                    </Text>
                  }
                >
                  v{v.n}
                </Menu.Item>
              ))}
            </div>
          </>
        )}
        <Menu.Divider />
        <div className="shrink-0">
          <RowMenuItems
            leave={leave}
            groups={[
              ...(ask ? [[askAction('page-ask', off, ask)]] : []),
              [
                {
                  action: 'page-delete',
                  icon: DELETE_ICON,
                  label: 'Delete…',
                  color: 'var(--color-blocked)',
                  run: remove,
                },
              ],
            ]}
          />
        </div>
      </Menu.Dropdown>
    </Menu>
  );
}

/** The pages, a line each, under the list's head: `name`, Pages and how many (a phone's tab says both), and Select, which
 *  ticks several to delete, their lines theirs alone meanwhile. `shown` runs once they are drawn, read by then; `close` is
 *  the list's own, before Ask goes to the composer. */
export function PageList({
  desk,
  pages,
  name,
  shown,
  close,
}: {
  desk: string;
  pages: DeskPage[] | null;
  name?: boolean;
  shown?: () => void;
  close?: () => void;
}) {
  const o = useStore(() => deskNamed(desk));
  const box = useRef<HTMLDivElement>(null);
  const read = !!pages;
  useLayoutEffect(() => {
    if (read) shown?.();
  }, [read]);
  const [ticked, setTicked] = useState<string[]>(); // none: not selecting
  const picked = pages?.filter((p) => ticked?.includes(p.id)) ?? []; // not one gone meanwhile
  const selecting = !!ticked;
  /** Starts or stops selecting, the focus on to the first tick in sight, or back to Select: the button that had it goes. */
  const select = (on: boolean): void => {
    flushSync(() => setTicked(on ? [] : undefined));
    const find = (sel: string) => [...box.current!.querySelectorAll<HTMLElement>(sel)];
    const top = find('header')[0].getBoundingClientRect().bottom;
    const to = on
      ? find('input').find((i) => i.getBoundingClientRect().top >= top)
      : find('[data-action="pages-select"]')[0];
    (to ?? box.current!).focus({ preventScroll: true });
  };
  const latest = useRef(pages);
  latest.current = pages;
  const remove = async (asked: DeskPage[], again = false): Promise<void> => {
    if (!(await sure(asked, again))) return;
    const gone = latest.current?.filter((p) => asked.some((a) => a.id === p.id)) ?? [];
    // a version came as it asked: not said yet, so asked again
    if (gone.some((p) => !asked.some((a) => a.id === p.id && a.at === p.at))) return remove(gone, true);
    // before the answers, which may take a while: what the user does meanwhile stays; not on a button, as the rows go
    box.current?.focus({ preventScroll: true });
    setTicked(undefined);
    await deletePages(desk, gone);
  };
  const row = `${ROW_COLOR} flex min-h-12 items-center text-[15px] lg:text-[14px] lg:mouse:min-h-8`;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Escape's alone
    <div
      ref={box}
      tabIndex={-1}
      className="flex min-h-0 flex-auto flex-col outline-none"
      data-page-list=""
      data-own-escape={selecting ? '' : undefined}
      onKeyDown={(e) => {
        if (selecting && e.key === 'Escape') select(false);
      }}
    >
      <Head
        name={!selecting && name && 'Pages'}
        n={pages?.length}
        className="in-data-topic-sheet:sticky in-data-topic-sheet:top-[52px] in-data-topic-sheet:z-1 in-data-topic-sheet:bg-(--color-surface)"
      >
        {selecting ? (
          <>
            <CloseButton className="-ml-2 touch:size-11" aria-label="Stop selecting" onClick={() => select(false)} />
            <Text fz={14} role="status" className="tabular-nums">
              {picked.length} selected
            </Text>
            <Button
              {...HEAD_BUTTON}
              color="blocked"
              data-action="pages-delete"
              disabled={!picked.length}
              onClick={() => void remove(picked)}
            >
              Delete…
            </Button>
          </>
        ) : (
          pages &&
          pages.length > 1 && (
            <HeadButton data-action="pages-select" title="Tick several, to delete them" onClick={() => select(true)}>
              Select
            </HeadButton>
          )
        )}
      </Head>
      <div className="min-h-0 flex-auto overflow-y-auto overscroll-contain pb-2">
        {pages && !pages.length && <Note>No pages yet: ask the Desk for one, for a table, a chart or a mock-up.</Note>}
        {pages?.map((p) => {
          const line = (
            <>
              <span className="line-clamp-2 min-w-0 flex-1 wrap-anywhere lg:mouse:line-clamp-1">{p.title}</span>
              <Text span fz={12} c="dimmed" className="shrink-0 tabular-nums">
                {day(p.at).replace(/^today /, '')}
              </Text>
            </>
          );
          if (ticked)
            return (
              <label key={p.id} className={`${row} cursor-pointer gap-2.5 px-4 py-1`} data-page={p.id}>
                <input
                  type="checkbox"
                  className="m-0 size-5 shrink-0 cursor-pointer accent-(--color-accent) lg:mouse:size-4"
                  checked={ticked.includes(p.id)}
                  onChange={(e) => setTicked(e.target.checked ? [...ticked, p.id] : ticked.filter((id) => id !== p.id))}
                />
                {line}
              </label>
            );
          return (
            <div key={p.id} className={row} data-page={p.id}>
              <a
                {...TAB}
                href={`/page/${p.id}`}
                title={p.title}
                className="flex min-w-0 flex-1 items-center gap-2 self-stretch py-1 pl-4 text-inherit no-underline mouse:pr-1"
              >
                {line}
              </a>
              <PageMenu
                page={p}
                ask={
                  o?.paneId
                    ? () => {
                        close?.();
                        setQuote(draftKey('', desk), pageQuote(p));
                      }
                    : undefined
                }
                off={!!o?.headless.pending}
                remove={() => void remove([p])}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}
