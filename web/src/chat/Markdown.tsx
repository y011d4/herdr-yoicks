/** chat/Markdown.tsx — a chat message's prose (renderMarkdown's escaped HTML), each code block with its Copy, a
 *  selection in it as Markdown (selectionAsMarkdown; a phone's bar for it, SelectionCopy), and the Copy of a message
 *  (copyAndSay). */
import { ActionIcon, Button, Typography } from '@mantine/core';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { DESKTOP_QUERY } from '../shared/composer-keys.ts';
import { showToast } from '../shared/notify.ts';
import { renderMarkdown } from '../transcript/markdown.ts';

// the prose: renderMarkdown's escaped HTML in Mantine's Typography (style.css's .chat-md tunes it for chat). Each code
// block's box gets its Copy (CodeCopy) through a portal, found once the HTML is in: React sets the HTML anew only when
// it changes, so the buttons stay.
export function Markdown({ className = '', text }: { className?: string; text: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const html = renderMarkdown(text);
  const [boxes, setBoxes] = useState<HTMLElement[]>([]);
  useLayoutEffect(() => {
    const found = [...ref.current!.querySelectorAll<HTMLElement>('.chat-code-box')].filter((b) => b.textContent!.trim()); // an empty one: nothing to copy
    setBoxes((was) => (found.length || was.length ? found : was)); // none before or now: no second render
  }, [html]);
  return (
    <>
      <Typography ref={ref} className={`chat-md wrap-anywhere ${className}`} dangerouslySetInnerHTML={{ __html: html }} />
      {boxes.map((box, i) => createPortal(<CodeCopy box={box} />, box, String(i)))}
    </>
  );
}

/** The selection, wholly inside one message's prose (and in `within`), as Markdown: what a message's Copy selection as
 *  Markdown (Message.tsx) and a phone's bar over the composer (SelectionCopy) copy. Null for one across messages, past
 *  the prose (a quote, a time) or inside a code block (its text as it is). An ordinary copy is the browser's own: the
 *  text as shown. */
export function selectionAsMarkdown(within: Node = document.body): string | null {
  const sel = getSelection();
  const r = sel?.rangeCount === 1 ? inward(sel.getRangeAt(0)) : null;
  const a = r?.commonAncestorContainer;
  const at = a instanceof Element ? a : a?.parentElement;
  const md = at?.closest('.chat-md');
  if (!md || r!.collapsed || !within.contains(md) || at!.closest('pre')) return null;
  let root: Node = r!.cloneContents();
  // what the selection is within (a list, a row, a quote; an item's list too): its items' marks need it
  for (let n: Node | null = a!; n !== md && n instanceof Element; n = n.tagName === 'LI' ? n.parentNode : null) {
    const w = n.cloneNode();
    w.appendChild(root);
    root = w;
  }
  const div = document.createElement('div');
  div.append(root);
  return toMarkdown(div).trim();
}

/** A phone's way to that (a PC's is a message's ⋮): over the chat's bottom edge (Pane.tsx), while words of one message of
 *  this screen's chat are selected (the OS's handles and menu on them, a long press's), a bar whose tap copies them as
 *  Markdown and drops the selection, as the OS's Copy does. The bar stays a moment after the selection goes, with what it
 *  was: a tap that drops the selection before its click (iOS may) still copies it; one that grows past the message drops
 *  it at once. `className`: its distance from the bottom. */
export function SelectionCopy({ className }: { className: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [md, setMd] = useState<string | null>(null);
  useEffect(() => {
    if (matchMedia(DESKTOP_QUERY).matches) return; // a PC: the ⋮
    let gone: ReturnType<typeof setTimeout> | undefined;
    const look = (): void => {
      const m = selectionAsMarkdown(ref.current!.closest('#screen-pane') ?? undefined); // a drawer over a Desk: its own chat
      clearTimeout(gone);
      if (m || !getSelection()?.isCollapsed) setMd(m);
      else gone = setTimeout(() => setMd(null), 400); // ponytail: a tap's click comes well within it; a slower one misses the bar
    };
    document.addEventListener('selectionchange', look);
    return () => { document.removeEventListener('selectionchange', look); clearTimeout(gone); };
  }, []);
  const copy = (): void => {
    copyAndSay(md!);
    getSelection()?.removeAllRanges();
    setMd(null);
  };
  // over the chat's bottom edge, clear of its ↓ (on the right): in the layout it would shrink the chat, which, pinned to
  // its end, would scroll the words under the OS's handles (Android leaves them where they were)
  return (
    <div ref={ref} className="relative z-[1] h-0 shrink-0">
      {md !== null && (
        <Button className={`absolute ${className} left-1/2 w-max -translate-x-1/2 shadow-md`} variant="default" radius="xl"
          data-action="copy-selection" onClick={copy}>Copy selection as Markdown</Button>
      )}
    </div>
  );
}

// a copy of the range, each end moved in past what shows nothing (a rule shows itself) to the text it selects first and
// last: Chrome ends a triple click on a list item at the next item's start and starts a drag from past a line's end at
// that item's end, and an item cut so, empty in cloneContents, would still be given its mark
function inward(sel: Range): Range {
  const r = sel.cloneRange(); // the selection itself stays as it is
  const size = (n: Node): number => (n instanceof Text ? n.length : n.childNodes.length);
  for (;;) {
    const n = r.startContainer, c = n.childNodes[r.startOffset];
    if (r.collapsed || c?.nodeName === 'HR') break;
    if (c?.textContent) r.setStart(c, 0);
    else if (c) r.setStartAfter(c);
    else if (r.startOffset === size(n)) r.setStartAfter(n);
    else break;
  }
  for (;;) {
    const n = r.endContainer, c = n.childNodes[r.endOffset - 1];
    if (r.collapsed || c?.nodeName === 'HR') break;
    if (c?.textContent) r.setEnd(c, size(c));
    else if (c) r.setEndBefore(c);
    else if (r.endOffset === 0) r.setEndBefore(n);
    else break;
  }
  return r;
}

const MARK: Record<string, string> = { STRONG: '**', EM: '*', DEL: '~~', CODE: '`' };

/** renderMarkdown's HTML (a range's copy of it: a partly selected element is there, cut) back to Markdown: each element
 *  renderMarkdown makes given its marks, anything else its text. `pad`: a nested list's indent. */
function toMarkdown(n: Node, pad = ''): string {
  if (!(n instanceof Element)) return n.textContent!;
  const t = n.tagName;
  const s = n.textContent!;
  const c = [...n.children];
  const h = n.getAttribute('href');
  const kids = (): string => [...n.childNodes].map((k) => toMarkdown(k, pad)).join('');
  // a fence longer than any run of backticks in the code
  const f = (): string => '`'.repeat(Math.max(2, ...(s.match(/`+/g) ?? []).map((m) => m.length)) + 1);
  return t === 'PRE' ? `${f()}${n.getAttribute('data-lang') ?? ''}\n${s}\n${f()}\n\n`
    : t in MARK ? MARK[t] + kids() + MARK[t]
    : t === 'A' ? (s === h ? s : `[${kids()}](${h})`)
    : t === 'BR' ? '\n'
    : t === 'HR' ? '---\n\n'
    : /^H\d$/.test(t) ? `${'#'.repeat(+t[1])} ${kids()}\n\n`
    : t === 'P' ? `${kids()}\n\n`
    : t === 'TABLE' ? `${kids()}\n` // its rows end their lines
    : t === 'BLOCKQUOTE' ? `${kids().trim().replace(/^/gm, '> ')}\n\n`
    // an item's nested list indented to its text, past its marker (`1. `: 3)
    : t === 'UL' || t === 'OL' ? `${pad && '\n'}${c.map((li, i) => {
      const m = t === 'OL' ? `${i + 1}. ` : '- ';
      return pad + m + toMarkdown(li, pad + ' '.repeat(m.length)).trim();
    }).join('\n')}\n\n`
    : t === 'TR' ? `|${c.map((d) => ` ${toMarkdown(d)} |`).join('')}\n${n.parentElement?.tagName === 'THEAD' ? `|${' --- |'.repeat(c.length)}\n` : ''}`
    : kids();
}

/** A code block's Copy, over its box's top right: the block's text as written, without its ```lang line; a check for
 *  a moment once it is on the clipboard. Shown as a message's ↩ is, on a PC's hover (of the block) or keyboard focus,
 *  so it hides none of the code otherwise. A phone has no hover: a tap on the block shows it (data-shown; and opens
 *  no menu of the message, MenuOnTap), until a touch elsewhere; hidden, it takes no tap (the block's tap shows it). */
function CodeCopy({ box }: { box: HTMLElement }) {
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
    const hide = (e: Event): void => { if (!box.contains(e.target as Node)) setShown(false); };
    document.addEventListener('pointerdown', hide);
    return () => document.removeEventListener('pointerdown', hide);
  }, [box, shown]);
  const copy = (): void => {
    copyText(box.querySelector('code')?.textContent ?? '').then(() => {
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 1500);
    }, notCopied);
  };
  return (
    <ActionIcon className="chat-code-copy absolute top-1 right-1 opacity-0 group-hover/code:opacity-100 focus-visible:opacity-100 focus-visible:outline-current data-shown:opacity-100 pointer-coarse:not-data-shown:pointer-events-none"
      variant="default" size={28} c={copied ? 'done' : undefined} data-shown={shown || undefined}
      aria-label={copied ? 'Copied' : 'Copy code'} onClick={copy}>{copied ? COPIED_ICON : COPY_ICON}</ActionIcon>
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
  try { ok = document.execCommand('copy'); } catch { /* refused */ }
  ta.remove();
  if (back instanceof HTMLElement) back.focus({ preventScroll: true });
  return ok ? Promise.resolve() : Promise.reject(new Error('not copied'));
}

const COPY_ICON = (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect width="13" height="13" x="9" y="9" rx="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
  </svg>
);
const COPIED_ICON = (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M20 6 9 17l-5-5" />
  </svg>
);
