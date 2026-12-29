/** chat/Markdown.tsx — a chat message's prose (renderMarkdown's escaped HTML), each code block with its Copy, or, its
 *  message's Show raw text chosen, its Markdown as written; and the Copy of a message (copyAndSay). */
import { ActionIcon, Typography } from '@mantine/core';
import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { DESKTOP_QUERY } from '../shared/composer-keys.ts';
import { showToast } from '../shared/notify.ts';
import { CHECK, icon } from '../shared/rows.tsx';
import { renderMarkdown } from '../transcript/markdown.ts';
import { Raw } from './chat-context.ts';

/** A message's prose, formatted; or, its menu's Show raw text chosen (Raw, Message.tsx), its Markdown as written,
 *  wrapped: what an ordinary selection and copy then take as it is. Its first lines wrap clear of the message's ↩ and ⋮
 *  (over its top right, on a PC's hover; a phone has none), so a drag can start anywhere in its words. `whole`: the
 *  text that `text` is the start of (a folded post's), which its code blocks are copied from. */
export function Markdown(props: { className?: string; text: string; whole?: string }) {
  return useContext(Raw) ? (
    <div className={`chat-raw whitespace-pre-wrap wrap-anywhere font-mono text-[13px] ${props.className ?? ''}`}>
      <span className="float-right h-8 w-16 pointer-coarse:hidden" />
      {props.text}
    </div>
  ) : (
    <Prose {...props} />
  );
}

// the prose: renderMarkdown's escaped HTML in Mantine's Typography (style.css's .chat-md tunes it for chat). Each code
// block's box gets its Copy (CodeCopy) through a portal, found once the HTML is in: React sets the HTML anew only when
// it changes, so the buttons stay.
function Prose({ className = '', text, whole = text }: { className?: string; text: string; whole?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const html = renderMarkdown(text);
  const [boxes, setBoxes] = useState<HTMLElement[]>([]);
  // a block's text as `whole` has it: `text` may end inside the block, and what is drawn with it
  const code = (box: HTMLElement): string => {
    const n = [...ref.current!.querySelectorAll('.chat-code-box')].indexOf(box);
    const doc = new DOMParser().parseFromString(renderMarkdown(whole), 'text/html');
    return doc.querySelectorAll('.chat-code-box code')[n].textContent!;
  };
  useLayoutEffect(() => {
    const found = [...ref.current!.querySelectorAll<HTMLElement>('.chat-code-box')].filter(
      (b) => b.textContent!.trim() || (whole !== text && code(b).trim()),
    ); // an empty one: nothing to copy, unless `text` ends in it
    setBoxes((was) => (found.length || was.length ? found : was)); // none before or now: no second render
  }, [html]);
  return (
    <>
      <Typography
        ref={ref}
        className={`chat-md wrap-anywhere ${className}`}
        // biome-ignore lint/plugin/inner-html: renderMarkdown's (html above)
        dangerouslySetInnerHTML={{ __html: html }}
      />
      {boxes.map((box, i) => createPortal(<CodeCopy box={box} code={code} />, box, String(i)))}
    </>
  );
}

/** A code block's Copy, over its box's top right: the block's text as written (`code`), without its ```lang line; a
 *  check for a moment once it is on the clipboard. Shown as a message's ↩ is, on a PC's hover (of the block) or keyboard
 *  focus, so it hides none of the code otherwise. A phone has no hover: a tap on the block shows it (data-shown; and opens
 *  no menu of the message, MenuOnTap), until a touch elsewhere; hidden, it takes no tap (the block's tap shows it). */
function CodeCopy({ box, code }: { box: HTMLElement; code: (box: HTMLElement) => string }) {
  const [copied, setCopied] = useState(false);
  const [shown, setShown] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    if (matchMedia(DESKTOP_QUERY).matches) return; // a PC: its hover, as ↩
    const show = (): void => setShown(true);
    box.addEventListener('click', show);
    return () => box.removeEventListener('click', show);
  }, [box]);
  useEffect(() => {
    if (!shown) return;
    const hide = (e: Event): void => {
      if (!box.contains(e.target as Node)) setShown(false);
    };
    document.addEventListener('pointerdown', hide);
    return () => document.removeEventListener('pointerdown', hide);
  }, [box, shown]);
  const copy = (): void => {
    copyText(code(box)).then(() => {
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 1500);
    }, notCopied);
  };
  return (
    <ActionIcon
      className="chat-code-copy absolute top-1 right-1 opacity-0 group-hover/code:opacity-100 focus-visible:opacity-100 focus-visible:outline-current data-shown:opacity-100 pointer-coarse:not-data-shown:pointer-events-none"
      variant="default"
      size={28}
      c={copied ? 'done' : undefined}
      data-shown={shown || undefined}
      aria-label={copied ? 'Copied' : 'Copy code'}
      onClick={copy}
    >
      {copied ? COPIED_ICON : COPY_ICON}
    </ActionIcon>
  );
}

const notCopied = (): void => showToast('Not copied', 'This browser did not allow it.');

export const copyAndSay = (text: string): void => {
  copyText(text).then(() => showToast('Copied', ''), notCopied);
};

/** Puts `text` on the clipboard: the Clipboard API, else (a page over plain HTTP, no secure context, has no
 *  navigator.clipboard) a hidden textarea's text selected and copied with the old copy command, which this tap or
 *  click allows. Rejects when neither did. */
function copyText(text: string): Promise<void> {
  if (navigator.clipboard) return navigator.clipboard.writeText(text);
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.readOnly = true; // no phone keyboard
  ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;font-size:16px'; // in view: no scroll; 16px: iOS zooms in on less
  const back = document.activeElement;
  document.body.append(ta);
  ta.focus({ preventScroll: true });
  ta.select();
  ta.setSelectionRange(0, text.length); // iOS: select() alone selects nothing
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    /* refused */
  }
  ta.remove();
  if (back instanceof HTMLElement) back.focus({ preventScroll: true });
  return ok ? Promise.resolve() : Promise.reject(new Error('not copied'));
}

export const COPY_ICON = icon(
  <>
    <rect width="13" height="13" x="9" y="9" rx="2" />
    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
  </>,
);
const COPIED_ICON = icon(CHECK);
