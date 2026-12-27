/**
 * pages/PageList.tsx — a Desk's pages with all there is to do with them: each opened, its older versions too, and those
 * ticked deleted, once asked and sure. Floating over the chat from Manage on a PC (Pages.tsx's ManagePages), a phone's Pages
 * tab. A chunk of its own (app/lazy.tsx).
 */
import { Button, CloseButton, Text } from '@mantine/core';
import { useRef, useState } from 'react';
import { apiDelete } from '../shared/api.ts';
import { showToast } from '../shared/notify.ts';
import { dueLabel } from '../todos/todos.ts';
import type { DeskPage } from '../types.ts';
import { PageRows } from './Pages.tsx';

const READ_MS = 400; // Delete pressed this soon after it asked: a double tap's second, with nothing read

const day = (at: number): string => dueLabel(at, Date.now()).text;
const count = (n: number): string => `${n} page${n === 1 ? '' : 's'}`;

/** `close`: its head's ✕ (the floating one's; a phone's sheet has a way out of its own). */
export function PageList({ desk, pages, close }: { desk: string; pages: DeskPage[]; close?: () => void }) {
  const top = useRef<HTMLDivElement>(null);
  const [ticked, setTicked] = useState<string[]>([]);
  const [step, setStep] = useState<'tick' | 'sure' | 'deleting'>('tick');
  const picked = pages.filter((p) => ticked.includes(p.id)); // not one gone meanwhile
  const ask = step !== 'tick' && !!picked.length;
  const asked = useRef(0); // when it did
  // the button that had the focus goes: the list keeps it, and Escape with it
  const go = (to: typeof step): void => {
    setStep(to);
    asked.current = performance.now();
    top.current?.focus();
  };
  const drop = async (): Promise<void> => {
    go('deleting');
    const url = `/api/orchestrators/${encodeURIComponent(desk)}/pages/`;
    const done = await Promise.allSettled(picked.map((p) => apiDelete(url + p.id)));
    const failed = done.filter((d) => d.status === 'rejected');
    if (failed.length)
      showToast(`Could not delete ${failed.length} of ${count(picked.length)}`, (failed[0].reason as Error).message);
    setTicked([]);
    setStep('tick');
  };
  return (
    <div ref={top} className="flex min-h-0 flex-col outline-none" tabIndex={-1} data-autofocus data-page-list="">
      {close && (
        <div className="flex h-11 shrink-0 items-center border-b border-(--color-border) pr-2 pl-4">
          <Text fw={700} fz={15}>
            Pages
          </Text>
          <CloseButton className="ml-auto" aria-label="Close" onClick={close} />
        </div>
      )}
      <div className="min-h-0 flex-auto overflow-y-auto overscroll-contain">
        {!pages.length && <PageRows pages={pages} />}
        {(ask ? picked : pages).map((p) => {
          const [, ...older] = p.versions;
          const to = { target: '_blank', rel: 'noopener', className: 'text-(--color-accent) no-underline' };
          return (
            <div key={p.id} className="flex border-b border-(--color-border) last:border-0" data-page={p.id}>
              {!ask && (
                <label className="cursor-pointer py-3 pl-4">
                  <input
                    type="checkbox"
                    className="m-0 size-5 cursor-pointer accent-(--color-accent)"
                    aria-label={`Select ${p.title}`}
                    checked={ticked.includes(p.id)}
                    onChange={(e) => {
                      setTicked(e.target.checked ? [...ticked, p.id] : ticked.filter((id) => id !== p.id));
                      setStep('tick'); // those it asked about had all gone
                    }}
                  />
                </label>
              )}
              <div className="min-w-0 flex-1 text-[14px] wrap-anywhere">
                <a
                  {...to}
                  href={`/page/${p.id}`}
                  className={`${to.className} block py-2.5 pr-4 ${ask ? 'pl-4' : 'pl-3'}`}
                >
                  {p.title}
                  <Text span fz={12} c="dimmed" display="block">
                    {older.length ? `${p.versions.length} versions, updated` : 'added'} {day(p.at)} · until{' '}
                    {day(p.until).split(' ')[0]}
                  </Text>
                </a>
                {!ask && !!older.length && (
                  <Text fz={12} c="dimmed" className="-mt-2.5 flex flex-wrap items-center pr-4 pb-1 pl-3">
                    older:
                    {older.map((v) => (
                      <a
                        key={v.n}
                        {...to}
                        href={`/page/${p.id}/${v.n}`}
                        className={`${to.className} px-2 py-2.5 lg:py-1`}
                        title={day(v.at)}
                      >
                        v{v.n}
                      </a>
                    ))}
                  </Text>
                )}
              </div>
            </div>
          );
        })}
      </div>
      {!!pages.length && (
        // there with none ticked too: coming with the first tick, it moved the rows from under the next one;
        // in a phone's sheet, over its Cancel (shared/RowTouch.tsx's RowSheet), which is as tall
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-3 border-t border-(--color-border) bg-(--color-surface) px-4 py-2.5 in-data-topic-sheet:sticky in-data-topic-sheet:bottom-[calc(var(--safe-bottom)+60px)]">
          {ask && (
            <>
              <Text fz={13} className="basis-full">
                Every version goes for good, and the links stop working.
              </Text>
              <Button variant="default" data-action="pages-back" onClick={() => go('tick')}>
                Back
              </Button>
            </>
          )}
          <Button
            color="red"
            data-action="pages-delete"
            disabled={!picked.length || (ask && step === 'deleting')}
            onClick={() => {
              if (!ask) go('sure');
              else if (performance.now() - asked.current >= READ_MS) void drop();
            }}
          >
            {picked.length ? `Delete ${count(picked.length)}` : 'Delete'}
            {!ask && '…'}
          </Button>
        </div>
      )}
    </div>
  );
}
