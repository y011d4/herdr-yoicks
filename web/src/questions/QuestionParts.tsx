/**
 * questions/QuestionParts.tsx — what a question's panels share: the Desk's own (PromptPanel.tsx's HeadlessPrompt, above its
 * composer) and a blocked worker's card in the Desk's chat (QuestionCard.tsx). An answer (Option), the field an option
 * opens under it (OwnField), the steps' look (STEPS), what one question has been given so far (answerOf).
 */
import { Text, Textarea, type TextareaProps, UnstyledButton } from '@mantine/core';
import { type ReactNode, type Ref, useLayoutEffect, useRef } from 'react';
import { DESKTOP_QUERY, enterSends } from '../shared/composer-keys.ts';
import type { AskQuestion } from '../transcript.ts';
import type { Draft } from './questions.ts';

/** A question's answer as it stands ('' = none yet): a multiSelect's checked ones in the options' order, then the typed
 *  one (as the TUI joins them); a single choice's typed one, else the tapped option. */
export function answerOf(q: AskQuestion, d: Draft): string {
  const typed = d.typing ? d.own.trim() : '';
  if (!q.multiSelect) return typed || d.picked[0] || '';
  return [...q.options.map((o) => o.label).filter((l) => d.picked.includes(l)), ...(typed ? [typed] : [])].join(', ');
}

export const blank = (questions: AskQuestion[]): Draft[] =>
  questions.map(() => ({ picked: [], typing: false, own: '' }));

/** The field an option opens under it (Type something., Chat about this, a preview's notes), focused as it comes (`autoFocus`).
 *  Enter in it is the button beside or under it (`enter`), as the composer's Enter (composer-keys.ts): on a PC only, never an
 *  IME's, once per held key; `line`: one line, as the worker's dialog takes it, so Enter is `enter` on a phone too (its return
 *  key says Next) and a newline typed or pasted is a space. Escape closes it (`cancel`), never the one that cancels an IME's
 *  conversion. While it is typed in, all of it is in view in what scrolls it (the Desk's panel, or the chat a card is in), the
 *  scroll margins around it: as it opens (the browser's focus shows only the caret's line) and as that box's room changes (a
 *  phone's keyboard coming up shrinks it). */
export function OwnField({
  enter,
  cancel,
  line = false,
  ...rest
}: { enter: () => void; cancel: () => void; line?: boolean } & TextareaProps) {
  const field = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const t = field.current!;
    const show = (): void => {
      if (document.activeElement === t) t.scrollIntoView({ block: 'nearest' });
    };
    show();
    const resized = new ResizeObserver(show);
    resized.observe(t.closest('.chat-prompt, .chat-log')!);
    return () => resized.disconnect();
  }, []);
  return (
    <Textarea
      ref={field}
      autoFocus
      rows={line ? 2 : 3}
      classNames={{ input: 'scroll-my-2.5' }}
      enterKeyHint={line ? 'next' : undefined}
      {...rest}
      onChange={(e) => {
        if (line && /\n/.test(e.currentTarget.value))
          e.currentTarget.value = e.currentTarget.value.replace(/\s*\n\s*/g, ' ');
        rest.onChange?.(e);
      }}
      onKeyDown={(e) => {
        const key = e.nativeEvent;
        if (key.key === 'Escape' && !key.isComposing) {
          e.preventDefault();
          cancel();
          return;
        }
        if (!enterSends(key, line || matchMedia(DESKTOP_QUERY).matches)) return;
        e.preventDefault();
        if (!key.repeat) enter(); // a held Enter: one question, not the next ones too
      }}
    />
  );
}

// A question's steps, when their headers don't fit the row side by side (four of twelve full-width characters on a phone):
// each step keeps its share of the row (none pushed out of it: Mantine's keep their label's width), its header on two
// lines at most, then cut short (line-clamp-2 on the label's text); the labels fill their step, so the one on show is
// marked as tall as a two-line neighbour. The header on show is in full in the line above, a cut one's in its title.
export const STEPS = {
  control: 'min-w-0',
  label: 'flex h-full items-center justify-center whitespace-normal py-1.5',
  innerLabel: 'min-w-0',
};
/** The steps of `questions` (`answers`: what each has, '' none), for a SegmentedControl: each its header, ✓ once answered; none
 *  past `reach` (the first question without an answer). */
export const steps = (questions: AskQuestion[], answers: string[], reach: number) =>
  questions.map((x, i) => ({
    value: String(i),
    disabled: i > reach,
    label: (
      <span className="line-clamp-2 wrap-anywhere" title={x.header} data-answered={answers[i] ? '' : undefined}>
        {answers[i] ? (
          <>
            <span aria-hidden>&#10003; </span>
            <span className="sr-only">answered: </span>
          </>
        ) : null}
        {x.header || i + 1}
      </span>
    ),
  }));

export const Head = ({ children }: { children: ReactNode }) => (
  <Text className="chat-prompt-head" fz={12} fw={650} c="blocked" mb={8}>
    {children}
  </Text>
);
// the question (none: no line)
export const Question = ({ children }: { children: string }) => (
  <Text className="chat-prompt-q whitespace-pre-wrap wrap-anywhere empty:hidden" fz={14} lh={1.4} mb={8}>
    {children}
  </Text>
);
export const Options = ({ children }: { children: ReactNode }) => (
  <div className="flex flex-col gap-1.5 not-empty:mb-2">{children}</div>
);

/** An answer: its number (or a multiSelect's ✓) on orange, its label, its description under it smaller and dimmer.
 *  `marked`: the one tapped, or a multiSelect's checked one. `extra`: not one of the question's own
 *  (Type something., Chat about this: `ask-extra`). `side`: at its right end (a card's "preview"). */
export function Option({
  ref,
  id,
  extra,
  num,
  label,
  description,
  marked,
  pressed,
  disabled,
  onClick,
  side,
  ...hook
}: {
  ref?: Ref<HTMLButtonElement>;
  id?: string;
  extra?: boolean;
  num: string;
  label: string;
  description: string;
  marked: boolean;
  pressed?: boolean;
  disabled: boolean;
  onClick: () => void;
  side?: ReactNode;
  'data-action'?: string;
  'data-answer'?: string;
}) {
  return (
    <UnstyledButton
      ref={ref}
      id={id}
      disabled={disabled}
      aria-pressed={pressed}
      onClick={onClick}
      {...hook}
      className={`ask-opt${extra ? ' ask-extra' : ''}${marked ? ' ask-opt-sent' : ''} flex min-h-11 items-baseline gap-2 rounded-lg border bg-(--color-surface-2) px-3 py-2.5 text-left text-[14px] text-(--color-text) enabled:hover:bg-(--color-border) active:bg-(--color-border) disabled:opacity-55 ${marked ? 'border-(--color-done) opacity-60' : 'border-(--color-border)'}`}
    >
      <span className="ask-opt-num bg-(--color-blocked) text-white">{num}</span>
      <span className={`ask-opt-text flex min-w-0 flex-col gap-0.5 wrap-anywhere ${side ? 'flex-1' : ''}`}>
        <span className="ask-opt-label">{label}</span>
        {description ? <span className="ask-opt-desc text-[12px] leading-[1.4]">{description}</span> : null}
      </span>
      {side}
    </UnstyledButton>
  );
}
