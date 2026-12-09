// theme.ts against the CSS: Mantine's breakpoints are Tailwind's (app.css), and its colors style.css's.
import { readFileSync } from 'node:fs';
import { rem, type MantineTheme } from '@mantine/core';
import { describe, it } from 'vitest';
import assert from 'node:assert/strict';
import { DESKTOP_QUERY } from './shared/composer-keys.ts';
import { WIDE_QUERY, theme } from './theme.ts';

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
    theme.components![name].vars!(theme as MantineTheme, { size } as never, {} as never);

  it("makes a button given no size style.css's touch target tall", () => {
    assert.deepEqual(sized('Button'), { root: { '--button-height': touch(), '--button-fz': 'var(--mantine-font-size-md)' } });
  });

  it("makes an input at its default size (sm) the touch target tall, its text 16px", () => {
    assert.deepEqual(sized('Input', 'sm'), { wrapper: { '--input-height': touch(), '--input-fz': rem(16) } });
  });

  it.each([['Button', 'compact-sm', { root: {} }], ['Input', 'xs', { wrapper: {} }]] as const)(
    'leaves a %s of size %s to Mantine', (name, size, want) => {
      assert.deepEqual(sized(name, size), want);
    });

  it("has the PC layout's width as style.css's last media block", () => {
    assert.equal(css('style.css').match(/@media \(min-width: \d+px\)/g)?.at(-1), `@media ${WIDE_QUERY}`);
  });

  it("has the PC layout's width as the lg breakpoint", () => {
    assert.equal(`(min-width: ${parseFloat(theme.breakpoints!.lg!) * 16}px)`, WIDE_QUERY);
  });

  // a to-do item's hover actions and its hidden ○: by pointer, not width
  it("has app.css's mouse variant as the composer's mouse", () => {
    assert.equal(/@custom-variant mouse \(@media (.+)\);/.exec(css('app.css'))?.[1], DESKTOP_QUERY);
  });

  it("has app.css's touch variant as the rest", () => {
    assert.equal(/@custom-variant touch \(@media (.+)\);/.exec(css('app.css'))?.[1], `not all and ${DESKTOP_QUERY}`);
  });
});
