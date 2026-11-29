/**
 * ui/Rules.tsx — a Home's Rules sheet (its ⋮'s Rules…): the two files its orchestrator's CLAUDE.md loads, a tab
 * each, as they are two files and not three views of one. Your rules: its own local.md, in a text editor with a
 * preview (Edit / Preview and Save belong to that tab alone). Built-in rules: the rules.md yoicks ships, as this
 * orchestrator gets it, read only. A line under the tabs says how the two combine. Mantine's Modal as Settings'
 * (the whole screen on a phone, centered on a PC), on a history entry of its own at the same URL (no hashchange,
 * so no route), so the phone's Back closes it; a close by any other means takes that entry back off, and leaving
 * for another screen closes it.
 *
 * The textarea is uncontrolled, as the composer's: a State push never resets what is being typed, an IME
 * composition included. What is typed is kept on this device as a draft (drafts.ts) with the rev it began
 * from, until it is saved or equals the file again: closing the sheet, a reload or a dropped link loses nothing.
 * A save names that rev: when local.md changed meanwhile (edited on the PC) the bridge answers 409 with what is
 * there now, and the sheet asks which to keep (the PC's only once what was typed is on the clipboard, or given up by
 * name: over plain HTTP a browser has no clipboard). A saved local.md is read by the orchestrator at its next start:
 * while it runs with the old one (the State's rulesStale), the sheet offers Reload (the same session, started again
 * between turns; the shell's flow, onRulesReload, which holds the Home through the gap).
 */
import { Button, Group, Modal, SegmentedControl, Tabs, Text, Textarea, Typography } from '@mantine/core';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { apiGet, apiPut } from '../api.ts';
import { getDraft, rulesDraftKey, setDraft } from '../drafts.ts';
import { back } from '../nav.ts';
import { store, subscribe as subscribeStore } from '../store.ts';
import { useWide } from '../theme.ts';
import { renderMarkdown } from '../transcript.ts';
import type { RulesConflict, RulesResponse, RulesSaved } from '../types.ts';
import { orchestratorLabel } from './Dashboard.tsx';
import { focused } from './Modals.tsx';

// the sheet on show: its Home, its history entry's mark, and what had the focus (it gets it back)
interface Open { name: string; mark: number; opener: HTMLElement | null }

let current: Open | null = null;
const listeners = new Set<() => void>();
const subscribe = (fn: () => void): (() => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
const set = (next: Open | null): void => { current = next; for (const fn of listeners) fn(); };

// The last few sheets' Homes by their history entries, so Back or Forward onto one shows it again (after a
// reload the map is empty and such an entry shows its Home alone).
const MARKS_KEPT = 5;
const marks = new Map<number, string>();

let reloadHome: (name: string) => void = () => {};
/** The shell's Reload of a Home (it holds the Home through the gap): the sheet's Reload now. */
export function onRulesReload(fn: (name: string) => void): void { reloadHome = fn; }

/** Opens `name`'s rules. */
export function openRules(name: string): void {
  if (current) return;
  const mark = Math.random(); // this sheet's entry, not one a reload left behind
  marks.set(mark, name);
  if (marks.size > MARKS_KEPT) marks.delete(marks.keys().next().value!);
  history.pushState({ rulesSheet: mark }, '');
  set({ name, mark, opener: focused() });
}

/** Closes the sheet, takes its history entry back off when it is still the one on top, and gives the focus back
 *  (Mantine's own focus return needs `opened` to turn false; this Modal unmounts). */
export function closeRules(): void {
  const open = current;
  if (!open) return;
  set(null);
  if (history.state?.rulesSheet === open.mark) back();
  // a sheet shown again from its history entry has no opener: its Home's ⋮, where it was opened from
  (open.opener?.isConnected ? open.opener : document.getElementById('btn-home-menu'))?.focus({ preventScroll: true });
}

// Off its entry (the phone's Back, another screen's link), the sheet goes; onto one (Forward after a close, Back to
// one another screen was opened over), it shows again. A hash change comes after its popstate: it leaves the sheet
// that popstate just showed.
const onEntry = (): void => {
  const mark: unknown = history.state?.rulesSheet;
  if (current && mark !== current.mark) set(null);
  const name = typeof mark === 'number' ? marks.get(mark) : undefined;
  if (!current && name !== undefined) set({ name, mark: mark as number, opener: null });
};
addEventListener('popstate', onEntry);
addEventListener('hashchange', () => { if (current && history.state?.rulesSheet !== current.mark) set(null); });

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
      <Rules key={open.mark} name={open.name} />
    </Modal>
  );
}

// which file is on show, and how the user's own is: the two never share a control
type File = 'local' | 'builtin';
type View = 'edit' | 'preview';

function FileTab({ value, name, file }: { value: File; name: string; file: string }) {
  return (
    <Tabs.Tab value={value} className="px-3 py-1.5">
      <span className="block text-[14px] font-semibold">{name}</span>
      <span className="block text-[11px] font-normal text-(--color-text-dim)">{file}</span>
    </Tabs.Tab>
  );
}

function Rules({ name }: { name: string }) {
  const input = useRef<HTMLTextAreaElement>(null);
  const [data, setData] = useState<RulesResponse | null>(null);
  const [error, setError] = useState('');
  const [file, setFile] = useState<File>('local');
  const [view, setView] = useState<View>('edit');
  const [shown, setShown] = useState(''); // the text the preview shows: the editor's as Preview was picked, or as it was replaced
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [saved, setSaved] = useState(false); // said in the sheet, not by a toast: one would lie over Save
  const [outside, setOutside] = useState(false);
  // the file as it is now, when a save found it changed; uncopied: what was typed couldn't go to the clipboard
  const [conflict, setConflict] = useState<{ local: string; rev: string; uncopied?: boolean } | null>(null);
  // what a save says it edits, and the file as last read or saved
  const base = useRef({ rev: '', text: '' });
  // false once the sheet is closed: a save still in flight then only settles the stored draft
  const alive = useRef(true);
  // a save is on its way: the file is about to be what it sent, so what is typed meanwhile is a draft whatever it equals
  const saving = useRef(false);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const key = rulesDraftKey(name);
  // its orchestrator: its child on rules from before the file changed (stale), and mid-turn (no Reload then)
  const o = useSyncExternalStore(subscribeStore, () => store.appState?.orchestrators?.find((x) => x.name === name));
  const stale = !!o?.paneId && o.headless.rulesStale;
  const working = o?.headless.status === 'working' || o?.headless.status === 'blocked' || !!o?.headless.pending;

  const noted = (text: string): void => {
    setDirty(text !== base.current.text);
    setSaved(false);
    setOutside(importsOutside(text));
  };
  /** What is typed is `text`: the draft, unless it is the file's own text. */
  const keep = (text: string): void => {
    setDraft(key, text === base.current.text && !saving.current ? '' : `${base.current.rev}\n${text}`);
    noted(text);
  };
  /** The editor (and the preview) now have `text`. */
  const show = (text: string): void => {
    if (input.current) input.current.value = text;
    setShown(text);
    noted(text);
  };

  useEffect(() => {
    let gone = false;
    apiGet<RulesResponse>(`/api/orchestrators/${encodeURIComponent(name)}/rules`).then((r) => {
      if (gone) return;
      setData(r);
      base.current = { rev: r.rev, text: r.local };
      const draft = loadDraft(name);
      if (!r.editable) show(r.local); // read only: a draft from before stays stored, for when it can be saved again
      // on from the rev it began at: a save tells when the file moved on. As it would be stored, it is the file: no draft
      else if (draft && draft.text !== r.local && rulesText(draft.text) !== r.local) { base.current.rev = draft.rev; show(draft.text); }
      else { show(r.local); setDraft(key, ''); }
    }, (err: Error) => { if (!gone) setError(err.message); });
    return () => { gone = true; };
  }, [name]);

  const save = async (rev = base.current.rev): Promise<void> => {
    const raw = input.current!.value;
    const text = rulesText(raw);
    const sent = `${base.current.rev}\n${raw}`; // the draft this save sends, as this editor stored it
    setBusy(true);
    setError('');
    saving.current = true;
    try {
      const res = await apiPut<RulesSaved | RulesConflict>(`/api/orchestrators/${encodeURIComponent(name)}/rules`, { text, baseRev: rev });
      const done = res.body as RulesSaved, c = res.body as RulesConflict;
      if (res.status === 200 && typeof done.rev === 'string') {
        if (!alive.current) { // closed meanwhile: the draft it sent is settled; any other (typed since, or in a sheet opened again) stays
          if (getDraft(key) === sent) setDraft(key, '');
          return;
        }
        saving.current = false;
        base.current = { rev: done.rev, text };
        setConflict(null);
        const now = input.current!.value;
        if (now === raw) { show(text); setDraft(key, ''); setSaved(true); } else keep(now); // typed on while it saved: that stays, a draft on the new rev
      } else if (!alive.current) {
        // nothing to show it in: the draft is still stored
      } else if (res.status === 409 && c.error?.code === 'conflict') {
        setConflict({ local: c.local, rev: c.rev });
      } else {
        // a 200 whose body didn't arrive: the file may be saved, under a rev this sheet doesn't know
        setError(res.status === 200 ? 'The save’s answer was cut off: close the sheet and open it again before saving more.' : c.error?.message ?? `HTTP ${res.status}`);
      }
    } catch (err) {
      if (alive.current) setError((err as Error).message);
    } finally {
      saving.current = false;
      if (alive.current) setBusy(false);
    }
  };
  // theirs: the file as it is now, in the editor, once what was typed is on the clipboard; where the browser has
  // none (plain HTTP) or refuses, only when told to give it up (`discard`)
  const takeTheirs = async (discard: boolean): Promise<void> => {
    if (!conflict) return;
    if (!discard) {
      const mine = input.current!.value;
      setBusy(true); // neither choice again until the copy has gone one way or the other
      try {
        await navigator.clipboard.writeText(mine);
      } catch {
        if (alive.current) setConflict({ ...conflict, uncopied: true });
        return;
      } finally {
        if (alive.current) setBusy(false);
      }
      // typed on while it was copied: that isn't on the clipboard, so nothing is replaced (the choice is still there)
      if (!alive.current || input.current!.value !== mine) return;
    }
    base.current = { rev: conflict.rev, text: conflict.local };
    show(conflict.local);
    setDraft(key, '');
    setConflict(null);
  };

  const pick = (next: string): void => {
    if (next === 'preview') setShown(input.current?.value ?? '');
    setView(next as View);
  };

  const note = { fz: 12, c: 'dimmed', px: 16, py: 8 } as const;
  const panel = 'min-h-0 flex-1 flex-col'; // a panel not on show has Mantine's display: none
  return (
    // display-none: Mantine's default hides a panel in React's Activity, which takes the editor's ref away while
    // the other tab is on show (a text read meanwhile would never reach it)
    <Tabs id="rules-files" keepMountedMode="display-none" className="flex min-h-0 flex-1 flex-col" value={file} onChange={(v) => setFile((v ?? 'local') as File)}>
      <Tabs.List grow className="bg-(--color-surface)">
        <FileTab value="local" name="Your rules" file="local.md" />
        <FileTab value="builtin" name="Built-in rules" file="rules.md · read only" />
      </Tabs.List>
      <Text {...note} py={6} id="rules-both" className="border-b border-(--color-border)">CLAUDE.md loads both: built-in rules first, then yours.</Text>
      {/* over either file: one read brings both, and its failure would else show on Your rules alone */}
      {error && <Text id="rules-error" c="blocked" fz={13} px={16} py={8}>{error}</Text>}
      {/* always mounted: the text typed lives in its editor */}
      <Tabs.Panel value="local" className={`${panel} ${file === 'local' ? 'flex' : ''}`}>
        <Group className="border-b border-(--color-border) px-4 py-2.5" gap={10} wrap="nowrap">
          <SegmentedControl id="rules-view" size="xs" value={view} onChange={pick}
            data={[{ value: 'edit', label: 'Edit' }, { value: 'preview', label: 'Preview' }]} />
          <Button id="rules-save" className="ml-auto" size="xs" h={32} px={16} disabled={busy || !data?.editable || !dirty || !!conflict}
            onClick={() => { void save(); }}>Save</Button>
        </Group>
        {conflict && (
          <div id="rules-conflict" className="border-b border-(--color-border) bg-(--color-surface) px-4 py-3">
            <Text fz={14} fw={600}>local.md changed on the PC</Text>
            <Text fz={13} c="dimmed" mt={2} mb={10}>
              {conflict.uncopied ? 'What you typed could not be copied to the clipboard here. Copy it from the editor yourself if you need it, then choose.'
                : 'It was edited after this sheet read it. Keep which?'}
            </Text>
            <Group gap={10}>
              {conflict.uncopied
                ? <Button id="rules-discard" variant="default" size="xs" h={36} onClick={() => { void takeTheirs(true); }}>Discard mine, load the PC&rsquo;s</Button>
                : <Button id="rules-theirs" variant="default" size="xs" h={36} disabled={busy} onClick={() => { void takeTheirs(false); }}>Load the PC&rsquo;s</Button>}
              <Button id="rules-mine" size="xs" h={36} color="blocked" disabled={busy} onClick={() => { void save(conflict.rev); }}>Overwrite with mine</Button>
            </Group>
            {!conflict.uncopied && <Text fz={12} c="dimmed" mt={8}>Loading the PC&rsquo;s copies what you typed to the clipboard first.</Text>}
          </div>
        )}
        {stale && !dirty && !conflict && (
          <Group id="rules-stale" className="border-b border-(--color-border) bg-(--color-surface) px-4 py-2.5" gap={10} wrap="nowrap">
            <Text fz={13} flex={1}>
              The orchestrator hasn&rsquo;t read this version yet: it reads local.md at its next start.{working ? ' Reload once its turn has ended.' : ''}
            </Text>
            <Button id="rules-reload" variant="default" size="xs" h={36} disabled={working} onClick={() => { closeRules(); reloadHome(name); }}>Reload now</Button>
          </Group>
        )}
        <div className={`min-h-0 flex-1 flex-col ${view === 'edit' ? 'flex' : 'hidden'}`}>
          <Textarea id="rules-input" ref={input} aria-label="local.md" readOnly={!data?.editable} disabled={!data} autoCorrect="off" autoCapitalize="off" spellCheck={false}
            className="flex min-h-0 flex-1 flex-col" classNames={{ wrapper: 'flex min-h-0 flex-1 flex-col', input: 'min-h-0 flex-1 resize-none rounded-none border-0 font-mono' }}
            styles={{ input: { fontSize: 16, lineHeight: 1.5, padding: '12px 16px', background: 'var(--color-bg)' } }}
            placeholder={data ? 'Which repositories this orchestrator takes on, the language it answers in, when it may deploy…' : 'Loading…'}
            onInput={(e) => keep(e.currentTarget.value)} />
          <Text fz={note.fz} c={note.c} px={note.px} id="rules-note" className="border-t border-(--color-border) pt-2 pb-[calc(var(--safe-bottom)+8px)]">
            {!data ? '' : !data.editable ? 'local.md is a link to another file, or not a file: it isn\u2019t read or saved here. Edit it where it lives.'
              : outside ? 'A line imports a file outside this Home’s directory (@…): Claude Code doesn’t load those for an orchestrator.'
                : `${saved ? 'Saved. ' : dirty ? 'Unsaved draft, kept on this device. ' : ''}Yours: yoicks never changes this file. No secrets here: it goes into every turn.`}
          </Text>
        </div>
        {view === 'preview' && <Typography id="rules-preview" className="chat-md wrap-anywhere min-h-0 flex-1 overflow-y-auto px-4 pt-3 pb-[calc(var(--safe-bottom)+12px)]" dangerouslySetInnerHTML={{ __html: renderMarkdown(shown) }} />}
      </Tabs.Panel>
      <Tabs.Panel value="builtin" className={`${panel} ${file === 'builtin' ? 'flex' : ''}`}>
        {file === 'builtin' && (
          <div id="rules-builtin" className="min-h-0 flex-1 overflow-y-auto">
            <Text {...note} className="border-b border-(--color-border)">From yoicks, not yours to edit: an update replaces it. What this orchestrator should do differently goes in Your rules.</Text>
            <Typography className="chat-md wrap-anywhere px-4 pt-3 pb-[calc(var(--safe-bottom)+12px)]" dangerouslySetInnerHTML={{ __html: renderMarkdown(data?.builtin ?? '') }} />
          </div>
        )}
      </Tabs.Panel>
    </Tabs>
  );
}
