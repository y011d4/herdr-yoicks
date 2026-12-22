// theme.ts against the CSS: Mantine's breakpoints are Tailwind's (app.css), and its colors style.css's.
import { readFileSync } from 'node:fs';
import { DEFAULT_THEME, rem, type MantineTheme } from '@mantine/core';
import { describe, it } from 'vitest';
import assert from 'node:assert/strict';
import { DESKTOP_QUERY } from './shared/composer-keys.ts';
import { TOPIC_COLORS, WIDE_QUERY, theme } from './theme.ts';

const css = (name: string): string => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');
const vars = (text: string, prefix: string): Record<string, string> =>
  Object.fromEntries([...text.matchAll(new RegExp(`--${prefix}-([\\w-]+):\\s*([^;]+);`, 'g'))].map((m) => [m[1], m[2].trim()]));

describe('theme', () => {
  it("has app.css's breakpoints, the same five", () => {
    const { '*': _all, ...tailwind } = vars(css('app.css'), 'breakpoint');
    assert.deepEqual(tailwind, theme.breakpoints);
  });

  it("has style.css's colors where Mantine's dark scheme reads them", () => {
    const color = vars(css('style.css'), 'color');
    const dark = theme.colors!.dark!;
    assert.deepEqual(
      [dark[0], dark[2], dark[4], dark[6], dark[7], dark[8], theme.colors!.accent![0]],
      [color.text, color['text-dim'], color.border, color['surface-2'], color.surface, color.bg, color.accent],
    );
  });

  // unknown's is the theme's alone
  it.each(['idle', 'working', 'blocked', 'done'])("has style.css's %s status color", (st) => {
    assert.equal(theme.colors![st]![6], vars(css('style.css'), 'color')[st]);
  });

  const touch = (): string => rem(css('style.css').match(/--touch-min:\s*([\d.]+px);/)![1]);
  const sized = (name: 'Button' | 'Input', size?: string): unknown =>
    theme.components![name]!.vars!(theme as MantineTheme, { size } as never, {} as never);

  it("makes a button given no size style.css's touch target tall", () => {
    assert.deepEqual(sized('Button'), { root: { '--button-height': touch(), '--button-fz': 'var(--mantine-font-size-md)' } });
  });

  it("makes an input at its default size (sm) the touch target tall, its text 16px", () => {
    assert.deepEqual(sized('Input', 'sm'), { wrapper: { '--input-height': touch(), '--input-fz': rem(16) } });
  });

  it.each([['Button', 'compact-sm', { root: {} }], ['Input', 'xs', { wrapper: {} }]] as const)(
    'leaves a %s of size %s to Mantine', (name, size, want) => assert.deepEqual(sized(name, size), want));

  it("has the PC layout's width as style.css's last media block", () => {
    assert.equal(css('style.css').match(/@media \(min-width: \d+px\)/g)?.at(-1), `@media ${WIDE_QUERY}`);
  });

  it("has the PC layout's width as the lg breakpoint", () => assert.equal(`(min-width: ${parseFloat(theme.breakpoints!.lg!) * 16}px)`, WIDE_QUERY));

  // a topic's mark (topics/Topics.tsx's TopicMark), a graphic: WCAG's 3:1 on every surface it sits on, and on white, for
  // a light theme
  describe('topic colors', () => {
    const hex = (c: string): string => { const [name, shade] = c.split('.'); return (theme.colors![name] ?? DEFAULT_THEME.colors[name])![+shade]; };
    const rgb = (h: string): number[] => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
    const lum = (h: string): number => {
      const [r, g, b] = rgb(h).map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const ratio = (a: string, b: string): number => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
    const over = (top: string, alpha: number, under: string): string =>
      `#${rgb(top).map((v, i) => Math.round(v * alpha + rgb(under)[i] * (1 - alpha)).toString(16).padStart(2, '0')).join('')}`;
    const color = vars(css('style.css'), 'color');
    const on: Record<string, string> = {
      white: '#ffffff', bg: color.bg, surface: color.surface, 'surface-2': color['surface-2'], border: color.border,
      "a menu's pick (dark.5)": theme.colors!.dark![5], 'a chip on (accent 18% over a reply)': over(color.accent, 0.18, color.surface),
    };

    it('has ten, no two alike', () => assert.equal(new Set(TOPIC_COLORS.map(hex)).size, 10));

    it.each(TOPIC_COLORS)('has %s 3:1 on white and on each dark surface', (c) => {
      for (const [name, bg] of Object.entries(on)) assert.ok(ratio(hex(c), bg) >= 3, `${c} ${hex(c)} on ${name} ${bg}: ${ratio(hex(c), bg).toFixed(2)}`);
    });

    // a Desk's color (Settings): style.css's shade for each of the palette's names, a band and a bar (graphics) on the
    // topbar, the composer's bar and a square's edge on the rail (dark.9)
    describe("a Desk's", () => {
      const shades = Object.fromEntries([...css('style.css').matchAll(/\[data-desk-color=(\w+)\] \{ --desk: var\(--mantine-color-(\w+)-(\d)\); \}/g)]
        .map((m) => [m[1], `${m[2]}.${m[3]}`]));
      const desk = { ...on, rail: theme.colors!.dark![9] };

      // the names: internal/desk's DeskColors (its TestDeskColorsInTheWeb checks them against this file and Settings' list)
      const names = Object.keys(shades);
      it('has eight, each a shade of its own hue, no two alike', () => {
        assert.equal(names.length, 8);
        assert.ok(names.every((c) => shades[c].startsWith(`${c}.`)));
        assert.equal(new Set(Object.values(shades).map(hex)).size, 8);
      });

      it.each(names)('has %s 3:1 on white and on each dark surface', (c) => {
        for (const [name, bg] of Object.entries(desk)) assert.ok(ratio(hex(shades[c]), bg) >= 3, `${c} ${shades[c]} on ${name} ${bg}: ${ratio(hex(shades[c]), bg).toFixed(2)}`);
      });
    });
  });

  // a to-do item's hover actions and its hidden ○: by pointer, not width
  it.each([['mouse', "the composer's mouse", DESKTOP_QUERY], ['touch', 'the rest', `not all and ${DESKTOP_QUERY}`]])(
    "has app.css's %s variant as %s",
    (name, _, want) => assert.equal(new RegExp(`@custom-variant ${name} \\(@media (.+)\\);`).exec(css('app.css'))?.[1], want));
});
