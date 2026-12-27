/**
 * app/Modals.tsx — the modal dialogs, one at a time, on Mantine's Modal in #modal-root: Confirm (and Stop agent…'s, stopAgentFlow), Rename,
 * a Desk's Compact, the image preview (full screen), and a PC's keys listed (its ?: chat/post-keys.ts). A modal closes on a backdrop tap, Escape or its
 * buttons; its close() is idempotent and fires the opener's onClose exactly once (so a
 * confirm resolves on dismiss). Opening one closes the one before.
 */
import { Button, CloseButton, Group, Modal, Text, TextInput } from '@mantine/core';
import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Markdown } from '../chat/Markdown.tsx';
import { apiDelete, apiPost, headlessName, orchestratorPost } from '../shared/api.ts';
import { showToast } from '../shared/notify.ts';
import { store } from '../shared/store.ts';
import type { RenameResponse } from '../types.ts';
import { back, closeOverlay, drawerShows } from './nav.ts';
import { focused } from './sheet.ts';

// preview: the image preview's full-screen look. opener: where the focus goes back on close.
interface Open {
  id: number;
  render: (close: () => void) => ReactNode;
  close: () => void;
  preview: boolean;
  opener: HTMLElement | null;
}

let current: Open | null = null;
let seq = 0;
const listeners = new Set<() => void>();
const changed = (): void => {
  for (const fn of listeners) fn();
};
const subscribe = (fn: () => void): (() => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};

/** Shows a modal (closing the one on show); returns its close(). On close the focus goes back to what
 *  had it on open; a modal that takes another's place takes over that one's opener instead (the one
 *  before gives it back first, and the new one takes it as it mounts). */
function showModal(render: (close: () => void) => ReactNode, onClose?: () => void, preview = false): () => void {
  const opener = current ? current.opener : focused();
  current?.close();
  const id = ++seq;
  let closed = false;
  const close = (): void => {
    if (closed) return;
    closed = true;
    if (current?.id === id) {
      current = null;
      changed();
    }
    onClose?.();
    if (opener?.isConnected) opener.focus({ preventScroll: true });
  };
  current = { id, render, close, preview, opener };
  changed();
  return close;
}

export function Modals() {
  const open = useSyncExternalStore(subscribe, () => current);
  if (!open) return null;
  return (
    <Dialog key={open.id} close={open.close} preview={open.preview}>
      {open.render(open.close)}
    </Dialog>
  );
}

// 16px clear of the screen's edges and of its notch or home bar (safe areas): Mantine's offset is the
// same at the top and the bottom (and caps the dialog's height), so it takes the larger inset
const Y_OFFSET = 'calc(max(var(--safe-top), var(--safe-bottom)) + 16px)';

// Mantine's Modal, above the toasts (z 1000): a dialog 420px wide at most, or the image preview over
// the whole screen. Mantine closes it on Escape and a backdrop tap and traps the focus. (Its own focus
// return needs `opened` to turn false; this one unmounts, and showModal gives the focus back.)
function Dialog({ close, preview, children }: { close: () => void; preview: boolean; children: ReactNode }) {
  return (
    <Modal.Root
      opened
      onClose={close}
      centered
      zIndex={2000}
      xOffset={16}
      yOffset={Y_OFFSET}
      radius={14}
      transitionProps={{ transition: 'fade', duration: 150 }}
      {...(preview
        ? { fullScreen: true, classNames: { content: 'image-preview bg-transparent cursor-zoom-out' } }
        : { size: 'min(92vw, 420px)', classNames: { content: 'border border-(--color-border)' } })}
    >
      <Modal.Overlay color="#000" backgroundOpacity={preview ? 0.9 : 0.55} data-modal-backdrop />
      {/* the preview: a tap anywhere closes it */}
      <Modal.Content onClick={preview ? close : undefined}>
        {preview ? children : <Modal.Body p={18}>{children}</Modal.Body>}
      </Modal.Content>
    </Modal.Root>
  );
}

// The last few previews' images by their history entries, so Back or Forward onto one shows it again
// (an older entry stays blank, as after a reload). Opening a preview drops the forward entries, so
// only Forward after a close, or the ones hash changes left behind, can still be reached.
const PREVIEWS_KEPT = 5;
const previewed = new Map<number, { src: string; alt: string }>();

/** An image, fit to the screen. A tap on it or around it, ×, Escape or the phone's Back closes it: it
 *  opens on a history entry of its own at the same URL (no hashchange, so no route), which a close by
 *  any other means takes back off. Focus goes to × and back to the opener. */
export function previewImage(src: string, alt: string): void {
  const mark = Math.random(); // this preview's entry, not a stale one a reload or a hash change left behind
  previewed.set(mark, { src, alt });
  if (previewed.size > PREVIEWS_KEPT) previewed.delete(previewed.keys().next().value!);
  history.pushState({ ...history.state, imagePreview: mark }, ''); // a sheet's mark under it kept: it stays as Forward comes back onto it
  showPreview(src, alt, mark);
}

function showPreview(src: string, alt: string, mark: number): void {
  const close = showModal(
    () => (
      <>
        <img className="block size-full object-contain" src={src} alt={alt} />
        <CloseButton
          className="image-preview-close fixed top-[calc(var(--safe-top)+8px)] right-3"
          size={40}
          radius="xl"
          iconSize={22}
          variant="filled"
          bg="rgba(0, 0, 0, 0.6)"
          c="white"
          aria-label="Close"
          autoFocus
          data-autofocus
        />
      </>
    ),
    () => {
      removeEventListener('popstate', close);
      if (history.state?.imagePreview === mark) back();
    },
    true,
  );
  addEventListener('popstate', close);
}
// Forward onto a closed preview's entry, or Back onto one a hash change left behind, shows it again:
// else the entry shows nothing and, at the same URL, the next Back seems to do nothing. (After a
// reload the map is empty and such an entry stays blank.)
addEventListener('popstate', () => {
  const mark: unknown = history.state?.imagePreview;
  const p = typeof mark === 'number' ? previewed.get(mark) : undefined;
  if (p) showPreview(p.src, p.alt, mark as number);
});

const textInput = { autoCapitalize: 'off', autoCorrect: 'off', spellCheck: false } as const;

const Title = ({ children }: { children: string }) => (
  <Text fz={16} fw={600} mb={14}>
    {children}
  </Text>
);
// a dialog's error (none: no line)
const ErrorLine = ({ id, children }: { id: string; children: string }) => (
  <Text id={id} c="blocked" fz={13} mb={children ? 10 : 0}>
    {children}
  </Text>
);

/** A dialog's Cancel (`<ids[0]>`) and its action (`<ids[1]>`), at the right; `danger`: a destructive one. */
function Actions({
  ids,
  label,
  onAction,
  busy = false,
  danger = false,
  close,
}: {
  ids: [string, string];
  label: string;
  onAction: () => void;
  busy?: boolean;
  danger?: boolean;
  close: () => void;
}) {
  return (
    <Group justify="flex-end" gap={10} mt={8}>
      <Button variant="default" id={ids[0]} px={20} onClick={close}>
        Cancel
      </Button>
      <Button id={ids[1]} px={20} color={danger ? 'blocked' : undefined} disabled={busy} onClick={onAction}>
        {label}
      </Button>
    </Group>
  );
}

// ── Confirm ───────────────────────────────────────────────────────────────────

/** Yes/no; resolves false on cancel or dismiss. `danger` styles the confirm button as destructive. */
export function confirmModal(
  title: string,
  message: ReactNode,
  confirmLabel: string,
  danger: boolean,
): Promise<boolean> {
  return new Promise((resolve) => {
    let result = false;
    const at = location.hash;
    // left for another screen, over which it would still act on this one
    const left = (): void => {
      if (location.hash !== at) close();
    };
    addEventListener('hashchange', left);
    const close = showModal(
      (close) => (
        <>
          <Title>{title}</Title>
          <Text component="div" fz={14} c="dimmed" mb={18}>
            {message}
          </Text>
          <Actions
            ids={['cf-cancel', 'cf-ok']}
            label={confirmLabel}
            danger={danger}
            close={close}
            onAction={() => {
              result = true;
              close();
            }}
          />
        </>
      ),
      () => {
        removeEventListener('hashchange', left);
        resolve(result);
      },
    );
  });
}

/** A Desk's Clear, wherever it was asked for (its ⋮, a warning, a stopped reply, /clear typed): what goes, first, what stays, and
 *  whether its workers and topics are handed over. What POST …/clear takes; null: cancelled. */
export async function confirmClear(): Promise<{ handover: boolean } | null> {
  let handover = true;
  const ok = await confirmModal(
    'Clear this conversation?',
    <>
      <Text fw={600} c="blocked">
        Gone from the app:
      </Text>
      <ul className="mb-3 list-disc pl-5 text-(--color-text)">
        <li>all messages and topics, for search too</li>
        <li>what the orchestrator remembers</li>
        <li>questions you put off</li>
      </ul>
      <Text fw={600}>Stays:</Text>
      <ul className="mb-3 list-disc pl-5">
        <li>to-dos, schedules and running agents</li>
        <li>a record on the PC, not shown in the app; Claude Code deletes it after 30 days by default</li>
      </ul>
      {/* the browser's own checkbox: Mantine's would bring 7 KB into the cold open's JS, over its budget */}
      <label className="mb-3 flex cursor-pointer items-start gap-2.5">
        <input
          type="checkbox"
          className="mt-0.5 size-5 shrink-0 accent-(--mantine-color-accent-filled)"
          data-field="handover"
          defaultChecked
          onChange={(e) => {
            handover = e.currentTarget.checked;
          }}
        />
        <span>
          <b className="text-(--color-text)">Hand over agents and recent topics</b>
          <br />
          The new conversation starts with a short list of them, no messages, and hears when those agents finish. Untick
          it if replies keep being stopped: it then starts from nothing, and won’t hear of those agents.
        </span>
      </label>
      To keep more: <b>Compact…</b> in ⋮ goes on from a summary.
    </>,
    'Clear',
    true,
  );
  return ok ? { handover } : null;
}

// ── Stop and Rename (a pane's ⋮, chat/PaneHeader.tsx's AgentMenu) ─────────────────────

/** Stop agent…, after a confirm: a pane's ⋮ (in its drawer, on a Desk) and an agent row's menu (AgentRow.tsx). A
 *  pane is closed (herdr's pane.close: SIGHUP, then SIGTERM, then SIGKILL to what runs in it); a headless orchestrator
 *  (hl:<name>) is stopped by the bridge (Start resumes its session). */
export async function stopAgentFlow(paneId: string): Promise<void> {
  const hl = headlessName(paneId);
  const ok = await confirmModal(
    'Stop agent?',
    hl
      ? 'Stops the orchestrator. Start resumes its session.'
      : 'Closes the pane and terminates the agent running in it.',
    'Stop',
    true,
  );
  if (!ok) return;
  try {
    await (hl ? orchestratorPost(hl, 'stop') : apiDelete(`/api/panes/${encodeURIComponent(paneId)}`));
    showToast('Stopped', hl ? 'The orchestrator stopped' : 'Agent pane closed');
    if (!store.view.deskMode && drawerShows(paneId)) closeOverlay(); // a Desk stays: the State shows it stopped; another pane opened meanwhile too
  } catch (err) {
    showToast('Stop failed', (err as Error).message);
  }
}

/** Rename… (the header follows the State). */
export function openRename(paneId: string, current: string): void {
  showModal((close) => <Rename paneId={paneId} current={current} close={close} />);
}

function Rename({ paneId, current, close }: { paneId: string; current: string; close: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    input.current!.focus();
    input.current!.select();
  }, []);
  const save = async (): Promise<void> => {
    const name = input.current!.value.trim();
    if (!name) {
      setError('Name is required.');
      return;
    }
    setBusy(true);
    try {
      // the bridge fits the name to herdr's rule (lowercase, a-z0-9-_), so show what it stored
      const res = await apiPost<RenameResponse>(`/api/panes/${encodeURIComponent(paneId)}/rename`, { name });
      close();
      showToast('Renamed', `Agent renamed to ${res.name ?? name}`);
    } catch (err) {
      setBusy(false);
      setError((err as Error).message);
    }
  };
  return (
    <>
      <Title>Rename agent</Title>
      <TextInput label="Name" id="rn-name" ref={input} defaultValue={current} mb={14} {...textInput} />
      <ErrorLine id="rn-error">{error}</ErrorLine>
      <Actions
        ids={['rn-cancel', 'rn-save']}
        label="Save"
        busy={busy}
        close={close}
        onAction={() => {
          void save();
        }}
      />
    </>
  );
}

// ── Compact (a headless Desk's, chat/DeskBar.tsx's DeskMenu) ──────────────────────

/** Compact…: the orchestrator's conversation summarized in place (its session kept), with what the summary
 *  should keep, if anything; the Desk's typing bubble, then its compaction's line, follow it. */
export function openCompact(name: string): void {
  showModal((close) => <Compact name={name} close={close} />);
}

function Compact({ name, close }: { name: string; close: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const run = async (): Promise<void> => {
    setBusy(true);
    try {
      await orchestratorPost(name, 'compact', { focus: input.current!.value.trim() });
      close();
    } catch (err) {
      setBusy(false);
      setError((err as Error).message);
    }
  };
  return (
    <>
      <Title>Compact the conversation?</Title>
      <Text fz={14} c="dimmed" mb={14}>
        Claude Code summarizes it to free the context, and the session goes on from the summary.
      </Text>
      <TextInput
        label="Focus (optional)"
        id="cp-focus"
        ref={input}
        placeholder="What the summary should keep"
        mb={14}
        data-autofocus
      />
      <ErrorLine id="cp-error">{error}</ErrorLine>
      <Actions
        ids={['cp-cancel', 'cp-ok']}
        label="Compact"
        busy={busy}
        close={close}
        onAction={() => {
          void run();
        }}
      />
    </>
  );
}

// ── The keys (a PC's ?: chat/post-keys.ts) ────────────────────────────────────

// a PC's keys: desk/desk-keys.ts's, chat/post-keys.ts's and the composer's (shared/composer-keys.ts)
const KEYS = `- \`Ctrl+1…9\` the Desk at that place in the rail
- \`j\` \`k\` the next message, the one before
- \`r\` reply to it
- \`Enter\` show more or less of it
- \`i\` to the composer, after what is typed there
- \`1…9\` that answer to the question shown (one of several: tick it)
- \`Esc\` in a Desk's composer: take back the message just sent, not answered yet; else out of it, for these keys
- \`Esc\` again, out of the composer: drop the reply over it
- \`?\` these keys
- \`Ctrl+W\` \`U\` \`K\` \`A\` \`E\` \`H\` edit in the composer as in a terminal, once Settings turns them on`;

/** The keys a PC has, listed (its ?); ✕, Escape or a tap around it closes it. */
export function showKeys(): void {
  showModal((close) => (
    <>
      <Group justify="space-between" align="start">
        <Title>Keyboard shortcuts</Title>
        <CloseButton aria-label="Close" onClick={close} />
      </Group>
      <Markdown text={KEYS} />
    </>
  ));
}
