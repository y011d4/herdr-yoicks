/**
 * chat/Composer.tsx — the composer under a pane or a Desk (Pane.tsx's InputBar), and what a message sent or given back
 * does to its draft (sendDraft, takeBack, addToDraft).
 *
 * State pushes re-render it constantly. The composer's textarea is uncontrolled (React never sets its
 * value), so a push never resets what is being typed, an IME composition included.
 */
import {
  ActionIcon,
  Button,
  CloseButton,
  FileButton,
  Group,
  Image,
  Text,
  Textarea,
  UnstyledButton,
} from '@mantine/core';
import {
  type ClipboardEvent,
  type KeyboardEvent,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { previewImage } from '../app/Modals.tsx';
import { orchestratorOfPane } from '../app/routes.ts';
import { orchestratorLabel } from '../desk/AgentRow.tsx';
import { apiPost, headlessName, orchestratorPost } from '../shared/api.ts';
import { DESKTOP_QUERY, enterSends, plainKey, terminalKey, terminalKeysOn } from '../shared/composer-keys.ts';
import {
  draftKey,
  getDraft,
  getQuote,
  getRepo,
  onQuote,
  onRepo,
  pruneDrafts,
  setDraft,
  setQuote,
  setRepo,
} from '../shared/drafts.ts';
import { fitImages, type ImageAttachment, MAX_IMAGES, toAttachment } from '../shared/image.ts';
import { showToast } from '../shared/notify.ts';
import { askedToAdd } from '../shared/sound.ts';
import { deskNamed, deskTopics, findPane, store, useStore } from '../shared/store.ts';
import {
  isTopicSlug,
  parseQuote,
  parseRepo,
  parseTopic,
  type QuoteOf,
  repoLine,
  topicLine,
} from '../transcript/quotes.ts';
import type { InterruptResponse, SendResponse } from '../types.ts';
import { QuoteText } from './Message.tsx';
import { paneView, setSuggestions, useSuggestions } from './pane-state.ts';
import { baseName, RepoPicker } from './RepoPicker.tsx';
import { SuggestionBar } from './SuggestionBar.tsx';

// Each mounted composer's field, by its draft's key (drafts.ts): a Desk's stays mounted under an agent's drawer
const inputs = new Map<string, HTMLTextAreaElement>();
// and what else a mounted one holds, for a message coming back (takeBack): the quote and repository it shows, its images
const composers = new Map<
  string,
  { quote: () => string; repo: () => string; addImages: (more: ImageAttachment[]) => void }
>();
// The text of each draft key's send in flight (the latest): a composer reopened meanwhile doesn't show
// it, so it isn't sent twice. Storage keeps it until the send succeeds: a reload mid-send can't lose it.
const sendingDrafts = new Map<string, string>();
// Each send on its way, by its draft key and its words: the same words again meanwhile (a second Enter or Send: an IME's
// confirming Enter and its sending one, pressed fast, as they stay in the field until they went) are that send, never a
// second. Not by what goes with them, which changes under it (an earlier send's success takes their quote away, the
// transcript a topic's summary). One with images holds every send of its composer itself (sendingImages).
const onTheWay = new Set<string>();

/** `text`, written elsewhere and not sent (about a question that then went: PromptPanel.tsx's Chat about this), goes after
 *  the draft under `key`, never in its place; the composer on screen shows it, and with `focus` takes the typing on. */
export function addToDraft(key: string, text: string, focus = false): void {
  const live = inputs.get(key);
  const draft = [live ? live.value : getDraft(key), text].filter(Boolean).join('\n\n'); // the field's: storage may keep none
  setDraft(key, draft);
  if (live) {
    live.value = draft;
    autoGrow(live);
    if (focus) live.focus();
  }
}

export const inputUrl = (paneId: string): string => `/api/panes/${encodeURIComponent(paneId)}/input`;

let returning = false; // takeBack's quote: takeBack says itself whether the field is focused

/** A message taken back (`m`: as sent) goes into the composer under `key` again, beside what is there, never
 *  in its place: its quote as the composer's when that has none (else it stays in the text, the Markdown it was sent as),
 *  its repository as the picker's the same way, its words after the draft (addToDraft), its images after those attached,
 *  over the limit too, as they may be nowhere else (they aren't kept as a draft: a composer gone meanwhile takes none).
 *  The field is focused, its caret at the end, to edit and send again, unless the focus went elsewhere since `from`, where
 *  it was as the message was asked for. */
function takeBack(key: string, m: NonNullable<InterruptResponse['restore']>, from: Element | null): void {
  const live = inputs.get(key),
    held = composers.get(key);
  const draft = live ? live.value : getDraft(key);
  const q = (held ? held.quote() : getQuote(key)) ? null : parseQuote(m.text); // on show, the one shown: storage may have kept none
  returning = true;
  if (q) setQuote(key, q.line);
  returning = false;
  const quoted = q ? q.body : m.text;
  const words = parseTopic(quoted)?.body ?? quoted; // its topic is the chat's filter's again, if any
  const r = (held ? held.repo() : getRepo(key)) ? null : parseRepo(words);
  if (r) setRepo(key, r.path);
  addToDraft(key, r ? r.body : words);
  if (m.images?.length) held?.addImages(m.images);
  if (live && [from, live, document.body].includes(document.activeElement)) {
    live.focus();
    live.setSelectionRange(live.value.length, live.value.length);
    live.scrollTop = live.scrollHeight;
  }
  // a send still on its way is no draft: once sent, it goes from the composer (afterSend)
  if (draft && draft !== sendingDrafts.get(key))
    showToast('Your message is back', 'After your draft: nothing was replaced.');
}

/** What a send of `text` leaves of `value` (a field's, the stored draft's) once it went through: nothing of `text`, so it
 *  is never sent twice, and what was put after it meanwhile (addToDraft: a message ■ gave back). Null: `value` is something
 *  else by now (typed on mid-send), and stays as it is. `latest`: no newer send is on its way; one that is took the field
 *  as it was, this text included, and what it took is its own to cut: nothing after this text is left then. */
const afterSend = (value: string, text: string, latest: boolean): string | null =>
  value === text ? '' : latest && text && value.startsWith(`${text}\n\n`) ? value.slice(text.length + 2) : null;

/** A composer's send (the Desk's or a pane's): `text`, what its field `t` under draft `key` holds, goes by
 *  `post`. Sent, it is out of the field and the draft, but text typed mid-send is kept (afterSend); cut from the front, so
 *  the caret stays where it is in what is left; a composer opened again meanwhile has a field of its own: that one too;
 *  and what Desk `paneId`'s last reply suggested is spent. Failed, it is kept and said. True: it went. */
async function sendDraft(
  paneId: string,
  key: string,
  t: HTMLTextAreaElement,
  text: string,
  post: () => Promise<unknown>,
): Promise<boolean> {
  if (text) sendingDrafts.set(key, text);
  try {
    await post();
    const latest = sendingDrafts.get(key) === text;
    for (const f of new Set([t, inputs.get(key) ?? t])) {
      const left = afterSend(f.value, text, latest);
      if (left === null) continue;
      f.setRangeText('', 0, f.value.length - left.length, 'preserve');
      autoGrow(f);
    }
    const kept = text ? afterSend(getDraft(key), text, latest) : null;
    if (kept !== null) setDraft(key, kept);
    setSuggestions(paneId, []); // anything sent answers the reply they were for
    paneView?.echo();
    return true;
  } catch (err) {
    if ((err as { code?: string }).code === 'question_pending') {
      // came first: the State shows it in a moment
      showToast(
        'Not sent: a question came first',
        'Answer it, or press Chat about this to write about it. Your message is kept.',
      );
      return false;
    }
    // the draft again, unless a newer one is stored (a later send's success left none); a composer
    // empty under its key (reopened, a Desk's after a Clear's new pane too) shows it
    if (text && !getDraft(key)) {
      setDraft(key, text);
      if (store.appState) pruneDrafts(store.appState); // not for a pane closed meanwhile: herdr reuses its id
    }
    const live = inputs.get(key);
    if (text && live && !live.value && getDraft(key) === text) {
      live.value = text;
      autoGrow(live);
    }
    showToast('Send failed', (err as Error).message);
    return false;
  } finally {
    if (sendingDrafts.get(key) === text) sendingDrafts.delete(key);
  }
}

/** A composer's field (`input`) under draft `key`: that key's while mounted (inputs), its draft in it as it mounts, but not
 *  one a send has on its way (it goes once sent: never sent twice). */
function useDraftField(key: string, input: RefObject<HTMLTextAreaElement | null>): void {
  useLayoutEffect(() => {
    const t = input.current!;
    inputs.set(key, t);
    const stored = getDraft(key);
    const draft = sendingDrafts.get(key) === stored ? '' : stored;
    if (draft) {
      t.value = draft;
      autoGrow(t);
    }
    return () => {
      if (inputs.get(key) === t) inputs.delete(key);
    };
  }, [key]);
}

/** A composer's keys (composer-keys.ts): on a PC Enter sends (Shift+Enter: a newline), never an IME's confirming Enter, and
 *  a held Enter sends once, not once per auto-repeat; a terminal's editing keys on a PC whose Settings turned them on. */
const composerKeys =
  (send: () => Promise<void>) =>
  (e: KeyboardEvent<HTMLTextAreaElement>): void => {
    const key = e.nativeEvent; // React's event has no isComposing
    const desktop = matchMedia(DESKTOP_QUERY).matches;
    if (desktop && terminalKeysOn() && terminalKey(e.currentTarget, key)) {
      e.preventDefault();
      return;
    }
    if (!enterSends(key, desktop)) return;
    e.preventDefault();
    if (!key.repeat) void send();
  };

// the composers' field: 14px text (iOS zooms in on focus), at most 120px tall (autoGrow)
const FIELD = {
  input: {
    fontSize: 14,
    lineHeight: 1.4,
    maxHeight: 120,
    background: 'var(--color-bg)',
    paddingTop: 10,
    paddingBottom: 10,
  },
};

const asked = new Set<string>(); // the messages being taken back: a second tap meanwhile is the first

/** A Desk's ■, or (`one`) a single message taken back: a waiting post's Take back, and (`unanswered`) Escape in the
 *  composer, which stops the message's turn too while it has no answer. The bridge gives back the message (■: the last one,
 *  when no turn had ended since it was sent; most often sent a moment ago by mistake, or with a typo): it goes back into
 *  the composer (takeBack). True: one came back; undefined: it failed, and says so. */
export async function interrupt(
  name: string,
  one?: { message: string; unanswered?: true },
  from = document.activeElement,
): Promise<boolean | undefined> {
  const id = one?.message ?? '';
  if (asked.has(id)) return;
  if (id) asked.add(id);
  try {
    const { restore } = await orchestratorPost<InterruptResponse>(name, 'interrupt', one);
    if (restore) takeBack(draftKey('', name), restore, from);
    else if (one && !one.unanswered) showToast('Not taken back', 'The Desk has read it.');
    return !!restore;
  } catch (err) {
    showToast(one ? 'Not taken back' : 'Interrupt failed', (err as Error).message);
  } finally {
    asked.delete(id);
  }
}

// what the composer says it sends a quote of
const QUOTING: Record<QuoteOf, string> = {
  you: 'Replying to the orchestrator',
  me: 'Replying to your message',
  notice: 'Replying to a Yoicks notice',
  todo: 'Asking about a to-do',
  agent: 'Asking about an agent',
  add: 'Adding to the to-do list', // only as ■ gives one back: Add to to-do sends its line at once
};

/** A Desk message's Add to to-do: its line sent alone, at once, as a suggestion's tap is (the composer as it is); the
 *  orchestrator puts what the message leaves to the user on the to-do list and says so (rules.md). Not while its question
 *  is open (the bridge would refuse it). */
export async function addToTodo(paneId: string, line: string): Promise<void> {
  const hl = headlessName(paneId);
  if (!hl) return;
  if (deskNamed(hl)?.headless?.pending) {
    showToast('Answer the question first', 'Messages wait while its question is open.');
    return;
  }
  try {
    await orchestratorPost(hl, 'send', { text: line });
    askedToAdd(hl); // the item it adds is the user's own: no sound
    setSuggestions(paneId, []); // anything sent answers the reply they were for
    paneView?.echo();
    showToast('Sent', 'The orchestrator adds it to your to-do list.');
  } catch (err) {
    if ((err as { code?: string }).code === 'question_pending')
      showToast('Not sent: a question came first', 'Answer it first.');
    else showToast('Send failed', (err as Error).message);
  }
}

const autoGrow = (t: HTMLTextAreaElement): void => {
  t.style.height = 'auto';
  t.style.height = `${Math.min(t.scrollHeight, 120)}px`;
};

// The one composer: an agent's pane and an orchestrator's Desk alike. On a touch device Enter
// inserts a newline and only the Send button sends, so the phone keyboard can't fire off half-typed
// commands; on a PC Enter sends and Shift+Enter inserts a newline (composer-keys.ts). What is typed is
// kept as the Desk's (`name`) or the pane's draft (drafts.ts) until it is sent; a Desk's images are not.
// While its question is open (`locked`) it takes nothing, its draft, quote and images as they are: what
// is written about the question goes from the panel's own field (PromptPanel.tsx's Chat about this).
// Nothing but a sent message empties the field: a quote is set beside the draft, and text handed over
// from elsewhere goes after it (addToDraft). A message is its quote, the topic read (topicLine), its repository
// (repoLine), then its text. No suggestions while it works (`working`): the turn has no settled reply yet, and
// the bar, gone a moment later as the transcript catches up, would drop the chat's ■ by its height as the thumb
// reaches for it.
export function Composer({
  paneId,
  desk,
  name,
  locked = false,
  working = false,
}: {
  paneId: string;
  desk: boolean;
  name: string;
  locked?: boolean;
  working?: boolean;
}) {
  const input = useRef<HTMLTextAreaElement>(null);
  const resetPicker = useRef<() => void>(null);
  const key = draftKey(paneId, desk ? name : undefined);
  const [placeholder] = useState(() =>
    desk ? `Message ${orchestratorLabel(orchestratorOfPane(store.appState, paneId))}…` : 'Send text…',
  );
  const [quote, setShownQuote] = useState(() => getQuote(key));
  useEffect(() => {
    setShownQuote(getQuote(key));
    // a Reply or an Ask: to type at once (in the tap, so a phone's keyboard opens)
    return onQuote((k, line) => {
      if (k !== key) return;
      shownQuote.current = line; // at once: a send reads it before the next render (taken away by one that just went)
      setShownQuote(line);
      if (line && !returning) input.current?.focus();
    });
  }, [key]);
  const q = quote ? parseQuote(quote) : null;
  const shownQuote = useRef(quote);
  shownQuote.current = quote;
  const hl = headlessName(paneId); // no pane to type into: its message goes to the bridge's child
  const [repo, setShownRepo] = useState(() => (hl ? getRepo(key) : ''));
  useEffect(() => {
    if (!hl) return;
    setShownRepo(getRepo(key));
    return onRepo((k, path) => {
      if (k !== key) return;
      shownRepo.current = path; // at once, as the quote's
      setShownRepo(path);
    });
  }, [key]);
  const shownRepo = useRef(repo);
  shownRepo.current = repo;
  // the topic its chat is filtered to (store.topic), a slug: what is sent says it was written reading it, its line after
  // the quote (a hint for the Desk: its answer files the message); nothing over the composer shows it
  const topic = useStore(() =>
    hl && store.topic?.desk === hl && isTopicSlug(store.topic.slug) ? store.topic.slug : '',
  );
  const topicText = (): string =>
    topic ? topicLine(topic, deskTopics()?.list.find((x) => x.slug === topic)?.summary ?? '') : '';
  const [images, setImages] = useState<ImageAttachment[]>([]);
  const shown = useRef(images);
  shown.current = images;
  // every change goes by the latest list, so two before the next render (a send answered as a picked image is ready, a
  // message coming back) both count
  const setShown = (next: ImageAttachment[]): void => {
    shown.current = next;
    setImages(next);
  };
  const sendingImages = useRef(false);
  // the message a Desk's last send from here brought (its id, once it went; the turns ended by then), until something is
  // typed: Escape takes it back
  const last = useRef<{ id: Promise<string | undefined>; turns?: number; asked?: boolean } | null>(null);
  const turns = (): number | undefined => deskNamed(name)?.headless?.completionSeq;
  const [preparing, setPreparing] = useState(0); // images being scaled: no send until they are there
  const addImages = (added: ImageAttachment[]): void => {
    const next = fitImages(shown.current, added);
    if (next.length < shown.current.length + added.length)
      showToast('Not every image was added', `At most ${MAX_IMAGES}, 1 MB in all, per message`);
    setShown(next);
  };
  const attach = async (files: File[]): Promise<void> => {
    const picked = files.filter((f) => f.type.startsWith('image/'));
    if (!picked.length) return;
    let added: ImageAttachment[];
    setPreparing((n) => n + 1);
    try {
      added = await Promise.all(picked.map(toAttachment));
    } catch {
      showToast('Image not added', 'This browser could not read it');
      return;
    } finally {
      setPreparing((n) => n - 1);
    }
    addImages(added);
  };
  useDraftField(key, input);
  useLayoutEffect(() => {
    const mine = {
      quote: () => shownQuote.current,
      repo: () => shownRepo.current,
      addImages: (more: ImageAttachment[]) => setShown([...shown.current, ...more]),
    };
    composers.set(key, mine);
    return () => {
      if (composers.get(key) === mine) composers.delete(key);
    };
  }, [key]);

  const send = async (): Promise<void> => {
    const t = input.current!;
    const text = t.value;
    const sent = shown.current;
    const live = shownQuote.current ? parseQuote(shownQuote.current) : null; // not the render's q: a send that just went took it away
    if ((!text && !sent.length && live?.of !== 'add') || sendingImages.current || preparing || locked) return; // an Add to to-do ■ gave back: its line alone
    const line = live?.line ?? ''; // its quote, first, then its topic and its repository
    const full = [line, topicText(), repo ? repoLine(repo) : '', text].filter(Boolean).join('\n\n');
    // ponytail: the same words with a quote, repository or topic changed by hand mid-send count as that send (dropped);
    // a revision count per draft, bumped by a hand's change only, if that ever matters
    const id = sent.length ? '' : `${key}\n${text}`;
    if (onTheWay.has(id)) return;
    if (id) onTheWay.add(id);
    sendingImages.current = sent.length > 0; // an upload takes a while: a second tap mustn't send them twice
    let message: string | undefined;
    let went = (_?: string): void => {};
    if (hl)
      last.current = {
        id: new Promise((r) => {
          went = r;
        }),
        turns: turns(),
      };
    // clear:true wipes the pane's composer first so this message submits on its own — never
    // merged with a half-typed draft the user left in the pane that yoicks can't see. Scope it
    // to Claude Code panes: Ctrl+U safely clears Claude's input box, but to another app it's a
    // raw control byte a full-screen / non-readline TUI could act on. Other panes just get
    // text+enter. enter:true then submits in the same request.
    const isClaude = findPane(paneId)?.pane?.agent?.name === 'claude';
    try {
      if (
        !(await sendDraft(paneId, key, t, text, () =>
          hl
            ? orchestratorPost<SendResponse>(hl, 'send', { text: full, ...(sent.length ? { images: sent } : {}) }).then(
                (r) => {
                  message = r.id;
                },
              )
            : apiPost(inputUrl(paneId), { text: full, enter: true, ...(isClaude ? { clear: true } : {}) }),
        ))
      )
        return;
      // sent: dropped, unless another was picked meanwhile (on show, the one shown: storage may have kept none)
      if (line && (t.isConnected ? shownQuote.current : getQuote(key)) === line) setQuote(key, '');
      if (repo && (t.isConnected ? shownRepo.current : getRepo(key)) === repo) setRepo(key, '');
      if (sent.length) setShown(shown.current.filter((i) => !sent.includes(i))); // and images added mid-send
    } finally {
      if (sent.length) sendingImages.current = false; // its own: a send without images finishing first leaves it
      onTheWay.delete(id);
      went(message);
    }
  };

  // A suggestion's tap: sent as written, after the quote and repository as any message is; the field, its draft and the
  // images stay as they are. Sent, the suggestions go; one at a time.
  const suggestions = useSuggestions(paneId);
  const [suggesting, setSuggesting] = useState(false);
  const sendSuggestion = async (text: string): Promise<void> => {
    if (!hl || suggesting || locked) return;
    const line = q?.line ?? '';
    last.current = null; // no longer the newest
    setSuggesting(true);
    try {
      await orchestratorPost(hl, 'send', {
        text: [line, topicText(), repo ? repoLine(repo) : '', text].filter(Boolean).join('\n\n'),
      });
      setSuggestions(paneId, []);
      if (line && shownQuote.current === line) setQuote(key, '');
      if (repo && shownRepo.current === repo) setRepo(key, '');
      paneView?.echo();
    } catch (err) {
      if ((err as { code?: string }).code === 'question_pending')
        showToast('Not sent: a question came first', 'Answer it first.');
      else showToast('Send failed', (err as Error).message);
    } finally {
      setSuggesting(false);
    }
  };

  // Escape on a PC, nothing typed since the send: it comes back, unless its answer has begun or something else is in the
  // composer by now; then Escape leaves the composer as ever (post-keys.ts), here a moment later. A held one asks once.
  const escape = async (t: HTMLTextAreaElement, it: NonNullable<typeof last.current>): Promise<void> => {
    if (it.asked) return;
    it.asked = true;
    const message = await it.id;
    let back: boolean | undefined = false;
    const empty = !t.value && !shownQuote.current && !shownRepo.current && !shown.current.length && !preparing;
    if (message && empty && last.current === it) back = await interrupt(name, { message, unanswered: true }, t);
    if (last.current !== it) return; // typed on meanwhile
    last.current = null;
    if (back === false) t.blur();
  };
  const keys = composerKeys(send);
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
    const it = last.current;
    const over = !working && it?.turns !== turns(); // answered: nothing to ask
    if (it && !over && plainKey(e.nativeEvent, 'Escape') && matchMedia(DESKTOP_QUERY).matches) {
      e.preventDefault();
      void escape(e.currentTarget, it);
    } else keys(e);
  };

  // a pasted image (a screenshot) is attached; its file name, if the clipboard has one, isn't typed
  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>): void => {
    const files = [...e.clipboardData.files];
    if (!hl || !files.some((f) => f.type.startsWith('image/'))) return;
    e.preventDefault();
    void attach(files);
  };

  return (
    <>
      {hl && !locked && !working && suggestions.length > 0 && (
        <SuggestionBar
          list={suggestions}
          busy={suggesting}
          send={(s) => {
            void sendSuggestion(s);
          }}
          edit={(s) => addToDraft(key, s, true)}
        />
      )}
      {images.length > 0 && (
        <div id="input-images" className="flex gap-2 overflow-x-auto px-3 pt-2 lg:px-(--wide-gutter)">
          {images.map((a, i) => {
            const src = `data:${a.mediaType};base64,${a.data}`;
            return (
              <span key={i} className="relative shrink-0">
                <UnstyledButton aria-label="View image" onClick={() => previewImage(src, 'Attached image')}>
                  <Image
                    src={src}
                    alt=""
                    h={56}
                    w="auto"
                    maw={96}
                    fit="cover"
                    radius={6}
                    className="border border-(--color-border)"
                  />
                </UnstyledButton>
                <CloseButton
                  className="absolute -top-1.5 -right-1.5"
                  size={22}
                  radius="xl"
                  variant="filled"
                  bg="dark.6"
                  c="dark.0"
                  aria-label="Remove image"
                  onClick={() => setShown(shown.current.filter((x) => x !== a))}
                />
              </span>
            );
          })}
        </div>
      )}
      {q && (
        <Group
          id="composer-quote"
          data-quote-of={q.of}
          gap={8}
          wrap="nowrap"
          pt={8}
          className="px-3 lg:px-(--wide-gutter)"
        >
          <div className="min-w-0 flex-1 border-l-3 border-(--color-accent) pl-2 text-(--color-text-dim)">
            <QuoteText q={q} head={QUOTING[q.of]} />
          </div>
          <CloseButton
            size={28}
            aria-label={
              q.of === 'todo'
                ? 'Cancel the question about the to-do'
                : q.of === 'agent'
                  ? 'Cancel the question about the agent'
                  : 'Cancel the reply'
            }
            onClick={() => setQuote(key, '')}
          />
        </Group>
      )}
      {repo && (
        <Group id="composer-repo" data-repo={repo} gap={8} wrap="nowrap" pt={8} className="px-3 lg:px-(--wide-gutter)">
          <div className="min-w-0 flex-1 border-l-3 border-(--color-accent) pl-2 text-(--color-text-dim)">
            <Text span display="block" fz={11} fw={700} opacity={0.8}>{`In ${baseName(repo)}`}</Text>
            <Text span display="block" fz={12} lh={1.35} truncate title={repo}>
              {repo}
            </Text>
          </div>
          <CloseButton
            size={28}
            aria-label="Let the orchestrator choose the repository"
            onClick={() => setRepo(key, '')}
          />
        </Group>
      )}
      {locked && (
        <Text id="composer-locked" fz={12} c="blocked" pt={8} className="px-3 lg:px-(--wide-gutter)">
          Answer the question above, press Chat about this to write about it, or Answer later to go on without it.
        </Text>
      )}
      <Group gap={6} wrap="nowrap" pt={8} pb={6} className="px-3 lg:px-(--wide-gutter)">
        {hl && (
          // the picker's input is hidden; picking the same file again works (reset after each pick)
          <FileButton
            resetRef={resetPicker}
            accept="image/*"
            multiple
            inputProps={{ id: 'input-image-picker' }}
            onChange={(files) => {
              void attach(files);
              resetPicker.current?.();
            }}
          >
            {(props) => (
              <ActionIcon
                {...props}
                id="btn-attach"
                variant="default"
                size="xl"
                radius={8}
                fz={20}
                disabled={locked}
                aria-label="Attach images"
              >
                +
              </ActionIcon>
            )}
          </FileButton>
        )}
        {hl && (
          <RepoPicker
            name={hl}
            repo={repo}
            locked={locked}
            pick={(path) => {
              setRepo(key, path);
              input.current?.focus();
            }}
          />
        )}
        {/* Mantine's look, the composer's own text (FIELD) */}
        <Textarea
          id="pane-input"
          ref={input}
          rows={1}
          placeholder={placeholder}
          disabled={locked}
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          className="flex-1"
          styles={FIELD}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          onInput={(e) => {
            last.current = null;
            autoGrow(e.currentTarget);
            setDraft(key, e.currentTarget.value);
          }}
        />
        <Button
          id="btn-send-enter"
          miw={64}
          px={12}
          fz={13}
          disabled={preparing > 0 || locked}
          onClick={() => {
            void send();
          }}
        >
          Send
        </Button>
      </Group>
    </>
  );
}
