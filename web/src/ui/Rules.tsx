/**
 * ui/Rules.tsx — a Home's Rules sheet (its ⋮'s Rules…): the orchestrator's own rules, its local.md, in a text
 * editor with a preview, and the bundled ones it gets, read only. Mantine's Modal as Settings' (the whole screen
 * on a phone, centered on a PC), on a history entry of its own at the same URL (no hashchange, so no route), so
 * the phone's Back closes it; a close by any other means takes that entry back off, and leaving for another
 * screen closes it.
 *
 * The textarea is uncontrolled, as the composer's: a State push never resets what is being typed, an IME
 * composition included. What is typed is kept on this device as a draft (drafts.ts) with the rev it began
 * from, until it is saved or equals the file again: closing the sheet, a reload or a dropped link loses nothing.
 * A save names that rev: when local.md changed meanwhile (edited on the PC) the bridge answers 409 with what is
 * there now, and the sheet asks which to keep. A saved local.md is read by the orchestrator at its next start:
 * while it runs with the old one (the State's rulesStale), the sheet offers Reload (the same session, started
 * again between turns).
 */
import { Button, Group, Modal, SegmentedControl, Text, Textarea, Typography } from '@mantine/core';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { apiGet, apiPut } from '../api.ts';
import { getDraft, rulesDraftKey, setDraft } from '../drafts.ts';
import { back } from '../nav.ts';
import { store, subscribe as subscribeStore } from '../store.ts';
import { useWide } from '../theme.ts';
import { renderMarkdown } from '../transcript.ts';
import type { RulesConflict, RulesResponse, RulesSaved } from '../types.ts';
import { orchestratorLabel } from './Dashboard.tsx';

// the sheet on show: its Home, that Home's Reload while it runs (App.tsx's, which holds the Home through the gap),
// and its history entry's mark
interface Open { name: string; reload?: () => void; mark: number }

let current: Open | null = null;
const listeners = new Set<() => void>();
const subscribe = (fn: () => void): (() => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
const set = (next: Open | null): void => { current = next; for (const fn of listeners) fn(); };

/** Opens `name`'s rules (`reload`: its Reload, while it runs). */
export function openRules(name: string, reload?: () => void): void {
  if (current) return;
  const mark = Math.random(); // this sheet's entry, not one a reload or a hash change left behind
  history.pushState({ rulesSheet: mark }, '');
  set({ name, reload, mark });
}

/** Closes the sheet, and takes its history entry back off when it is still the one on top. */
export function closeRules(): void {
  const open = current;
  if (!open) return;
  set(null);
  if (history.state?.rulesSheet === open.mark) back();
}

// the phone's Back (off its entry), or another screen (a notification's, a link): the sheet goes
addEventListener('popstate', () => { if (current && history.state?.rulesSheet !== current.mark) set(null); });
addEventListener('hashchange', () => set(null));

/** The text as the bridge stores it: LF line ends, a newline at the end. */
export const rulesText = (text: string): string => {
  const t = text.replace(/\r\n/g, '\n');
  return t === '' || t.endsWith('\n') ? t : `${t}\n`;
};

/** Whether a line imports a file from outside the Home's directory (@/…, @~/…, @../…): Claude Code doesn't
 *  load those for an orchestrator (they need an approval its `claude -p` can't give; checked on 2.1.322). */
export const importsOutside = (text: string): boolean => /(^|\s)@(~\/|\/|\.\.\/)\S/m.test(text);

// A draft is kept as its base rev, a newline, then its text.
function loadDraft(name: string): { rev: string; text: string } | null {
  const d = getDraft(rulesDraftKey(name));
  const i = d.indexOf('\n');
  return i < 0 ? null : { rev: d.slice(0, i), text: d.slice(i + 1) };
}

export function RulesSheet() {
  const open = useSyncExternalStore(subscribe, () => current);
  const wide = useWide();
  if (!open) return null;
  return (
    <Modal opened onClose={closeRules} title={`Rules · ${orchestratorLabel(store.appState?.orchestrators?.find((o) => o.name === open.name)) || open.name}`}
      fullScreen={!wide} centered size={760} lockScroll={false} transitionProps={{ transition: wide ? 'fade' : 'slide-up', duration: 200 }}
      closeButtonProps={{ 'aria-label': 'Close', id: 'btn-rules-close' }}
      classNames={{ content: 'settings-sheet rules-sheet flex flex-col lg:h-[min(86vh,760px)]', header: 'settings-sheet-head', title: 'settings-sheet-title', body: 'settings-sheet-body flex min-h-0 flex-1 flex-col' }}>
      {/* where the focus starts: not ✕ (its ring would show), not the editor (a phone's keyboard would come up) */}
      <div className="settings-sheet-start" tabIndex={-1} data-autofocus></div>
      <Rules key={open.mark} name={open.name} reload={open.reload} />
    </Modal>
  );
}

type Tab = 'edit' | 'preview' | 'builtin';

function Rules({ name, reload }: { name: string; reload?: () => void }) {
  const input = useRef<HTMLTextAreaElement>(null);
  const [data, setData] = useState<RulesResponse | null>(null);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<Tab>('edit');
  const [shown, setShown] = useState(''); // the text the preview shows: the editor's as the tab was picked
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [saved, setSaved] = useState(false); // said in the sheet, not by a toast: one would lie over Save
  const [outside, setOutside] = useState(false);
  const [conflict, setConflict] = useState<{ local: string; rev: string } | null>(null);
  // what a save says it edits, and the file as last read or saved
  const base = useRef({ rev: '', text: '' });
  // its child runs on rules it read before the file changed
  const stale = useSyncExternalStore(subscribeStore, () => {
    const o = store.appState?.orchestrators?.find((x) => x.name === name);
    return !!o?.paneId && o.headless.rulesStale;
  });

  const noted = (text: string): void => {
    setDirty(text !== base.current.text);
    setSaved(false);
    setOutside(importsOutside(text));
  };
  // the editor's text is `text`, the file's `rev` and `file`
  const put = (text: string, rev: string, file: string): void => {
    base.current = { rev, text: file };
    if (input.current) input.current.value = text;
    setDraft(rulesDraftKey(name), text === file ? '' : `${rev}\n${text}`);
    noted(text);
  };

  useEffect(() => {
    let gone = false;
    apiGet<RulesResponse>(`/api/orchestrators/${encodeURIComponent(name)}/rules`).then((r) => {
      if (gone) return;
      setData(r);
      const draft = r.editable ? loadDraft(name) : null;
      // a draft goes on from the rev it began at: a save tells when the file moved on since
      if (draft && draft.text !== r.local) put(draft.text, draft.rev, r.local);
      else put(r.local, r.rev, r.local);
    }, (err: Error) => { if (!gone) setError(err.message); });
    return () => { gone = true; };
  }, [name]);

  const save = async (rev = base.current.rev): Promise<void> => {
    const text = rulesText(input.current!.value);
    setBusy(true);
    setError('');
    try {
      const res = await apiPut<RulesSaved | RulesConflict>(`/api/orchestrators/${encodeURIComponent(name)}/rules`, { text, baseRev: rev });
      if (res.status === 200) {
        put(text, (res.body as RulesSaved).rev, text);
        setConflict(null);
        setSaved(true);
      } else if (res.status === 409 && (res.body as RulesConflict).error?.code === 'conflict') {
        const c = res.body as RulesConflict;
        setConflict({ local: c.local, rev: c.rev });
      } else {
        setError((res.body as RulesConflict).error?.message ?? `HTTP ${res.status}`);
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  // theirs: the file as it is now, in the editor (what was typed goes to the clipboard, where the browser allows)
  const takeTheirs = (): void => {
    if (!conflict) return;
    void navigator.clipboard?.writeText(input.current!.value).catch(() => {});
    put(conflict.local, conflict.rev, conflict.local);
    setConflict(null);
  };

  const pick = (next: string): void => {
    if (next === 'preview') setShown(input.current?.value ?? '');
    setTab(next as Tab);
  };

  const note = { fz: 12, c: 'dimmed', px: 16, py: 8 } as const;
  return (
    <>
      <Group className="border-b border-(--color-border) px-4 py-2.5" gap={10} wrap="nowrap">
        <SegmentedControl id="rules-tabs" size="xs" value={tab} onChange={pick}
          data={[{ value: 'edit', label: 'Edit' }, { value: 'preview', label: 'Preview' }, { value: 'builtin', label: 'Built-in' }]} />
        <Button id="rules-save" className="ml-auto" size="xs" h={32} px={16} disabled={busy || !data?.editable || !dirty || !!conflict}
          onClick={() => { void save(); }}>Save</Button>
      </Group>
      {error && <Text id="rules-error" c="blocked" fz={13} px={16} py={8}>{error}</Text>}
      {conflict && (
        <div id="rules-conflict" className="border-b border-(--color-border) bg-(--color-surface) px-4 py-3">
          <Text fz={14} fw={600}>local.md changed on the PC</Text>
          <Text fz={13} c="dimmed" mt={2} mb={10}>It was edited after this sheet read it. Keep which?</Text>
          <Group gap={10}>
            <Button id="rules-theirs" variant="default" size="xs" h={36} onClick={takeTheirs}>Load the PC&rsquo;s</Button>
            <Button id="rules-mine" size="xs" h={36} color="blocked" disabled={busy} onClick={() => { void save(conflict.rev); }}>Overwrite with mine</Button>
          </Group>
          <Text fz={12} c="dimmed" mt={8}>Loading the PC&rsquo;s copies what you typed to the clipboard.</Text>
        </div>
      )}
      {stale && !dirty && !conflict && (
        <Group id="rules-stale" className="border-b border-(--color-border) bg-(--color-surface) px-4 py-2.5" gap={10} wrap="nowrap">
          <Text fz={13} flex={1}>The orchestrator hasn&rsquo;t read this version yet: it reads local.md at its next start.</Text>
          {reload && <Button id="rules-reload" variant="default" size="xs" h={36} onClick={() => { closeRules(); reload(); }}>Reload now</Button>}
        </Group>
      )}
      {/* always mounted: the text typed lives in it */}
      <div className={`min-h-0 flex-1 flex-col ${tab === 'edit' ? 'flex' : 'hidden'}`}>
        <Textarea id="rules-input" ref={input} aria-label="local.md" readOnly={!data?.editable} disabled={!data} autoCorrect="off" autoCapitalize="off" spellCheck={false}
          className="flex min-h-0 flex-1 flex-col" classNames={{ wrapper: 'flex min-h-0 flex-1 flex-col', input: 'min-h-0 flex-1 resize-none rounded-none border-0 font-mono' }}
          styles={{ input: { fontSize: 16, lineHeight: 1.5, padding: '12px 16px', background: 'var(--color-bg)' } }}
          placeholder={data ? 'Which repositories this orchestrator takes on, the language it answers in, when it may deploy…' : 'Loading…'}
          onInput={(e) => { const text = e.currentTarget.value; setDraft(rulesDraftKey(name), text === base.current.text ? '' : `${base.current.rev}\n${text}`); noted(text); }} />
        <Text {...note} id="rules-note" className="border-t border-(--color-border) pb-[calc(var(--safe-bottom)+8px)]">
          {!data ? '' : !data.editable ? 'local.md is a link to another file: edit it where it lives.'
            : outside ? 'A line imports a file outside this Home’s directory (@…): Claude Code doesn’t load those for an orchestrator.'
              : `${saved ? 'Saved. ' : dirty ? 'Unsaved draft, kept on this device. ' : ''}Yours: yoicks never changes this file. No secrets here: it goes into every turn.`}
        </Text>
      </div>
      {tab === 'preview' && <Typography id="rules-preview" className="chat-md wrap-anywhere min-h-0 flex-1 overflow-y-auto px-4 pt-3 pb-[calc(var(--safe-bottom)+12px)]" dangerouslySetInnerHTML={{ __html: renderMarkdown(shown) }} />}
      {tab === 'builtin' && (
        <div id="rules-builtin" className="min-h-0 flex-1 overflow-y-auto">
          <Text {...note} className="border-b border-(--color-border)">Bundled with yoicks, read only: it changes with an update. Your own rules go in Edit and are read after these.</Text>
          <Typography className="chat-md wrap-anywhere px-4 pt-3 pb-[calc(var(--safe-bottom)+12px)]" dangerouslySetInnerHTML={{ __html: renderMarkdown(data?.builtin ?? '') }} />
        </div>
      )}
    </>
  );
}
