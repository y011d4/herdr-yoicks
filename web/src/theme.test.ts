// theme.ts against the CSS: Mantine's breakpoints are Tailwind's (app.css), and its colors style.css's.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DEFAULT_THEME, type MantineTheme, rem } from '@mantine/core';
import { describe, it } from 'vitest';
import { DESKTOP_QUERY } from './shared/composer-keys.ts';
import { TOPIC_COLORS, theme, WIDE_QUERY } from './theme.ts';

const css = (name: string): string => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');
// each the first set (style.css's :root, not a Desk's color's over it)
const vars = (text: string, prefix: string): Record<string, string> =>
  Object.fromEntries(
    [...text.matchAll(new RegExp(`--${prefix}-([\\w-]+):\\s*([^;]+);`, 'g'))].map((m) => [m[1], m[2].trim()]).reverse(),
  );

describe('theme', () => {
  it("has app.css's breakpoints, the same five", () => {
    const { '*': _all, ...tailwind } = vars(css('app.css'), 'breakpoint');
    assert.deepEqual(tailwind, theme.breakpoints);
  });

  // rules of equal weight go by their order; a component missing from the list is TestWebBuild's (embed_test.go)
  it("lists Mantine's component CSS in Mantine's own order", () => {
    const mantine = (file: string): string => css(`../node_modules/@mantine/core/${file}.css`).trim();
    const files = [...css('app.css').matchAll(/@mantine\/core\/(styles\/[\w-]+)\.layer\.css/g)].map((m) => m[1]);
    const whole = mantine('styles');
    const at = (file: string): number => whole.indexOf(mantine(file));
    assert.deepEqual(
      files.filter((f) => at(f) < 0),
      [],
    );
    assert.deepEqual(
      files,
      [...files].sort((a, b) => at(a) - at(b)),
    );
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
    assert.deepEqual(sized('Button'), {
      root: { '--button-height': touch(), '--button-fz': 'var(--mantine-font-size-md)' },
    });
  });

  it('makes an input at its default size (sm) the touch target tall, its text 16px', () => {
    assert.deepEqual(sized('Input', 'sm'), { wrapper: { '--input-height': touch(), '--input-fz': rem(16) } });
  });

  it.each([
    ['Button', 'compact-sm', { root: {} }],
    ['Input', 'xs', { wrapper: {} }],
  ] as const)('leaves a %s of size %s to Mantine', (name, size, want) => assert.deepEqual(sized(name, size), want));

  it("has the PC layout's width as style.css's last media block", () => {
    assert.equal(
      css('style.css')
        .match(/@media \(min-width: \d+px\)/g)
        ?.at(-1),
      `@media ${WIDE_QUERY}`,
    );
  });

  it("has the PC layout's width as the lg breakpoint", () =>
    assert.equal(`(min-width: ${parseFloat(theme.breakpoints!.lg!) * 16}px)`, WIDE_QUERY));

  // a topic's mark (topics/Topics.tsx's TopicMark), a graphic: WCAG's 3:1 on every surface it sits on, and on white, for
  // a light theme
  describe('topic colors', () => {
    const hex = (c: string): string => {
      const [name, shade] = c.split('.');
      return (theme.colors![name] ?? DEFAULT_THEME.colors[name])![+shade];
    };
    const rgb = (h: string): number[] => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
    const lum = (h: string): number => {
      const [r, g, b] = rgb(h).map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const ratio = (a: string, b: string): number => {
      const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
      return (x + 0.05) / (y + 0.05);
    };
    const over = (top: string, alpha: number, under: string): string =>
      `#${rgb(top)
        .map((v, i) =>
          Math.round(v * alpha + rgb(under)[i] * (1 - alpha))
            .toString(16)
            .padStart(2, '0'),
        )
        .join('')}`;
    const color = vars(css('style.css'), 'color');
    const on: Record<string, string> = {
      white: '#ffffff',
      bg: color.bg,
      surface: color.surface,
      'surface-2': color['surface-2'],
      border: color.border,
      "a menu's pick (dark.5)": theme.colors!.dark![5],
      'a chip on (accent 18% over a reply)': over(color.accent, 0.18, color.surface),
    };

    // the time of a topic updated since the last look (topics/Topics.tsx's When), text on its pill, on each surface of a list
    it.each(['bg', 'surface', 'surface-2', "a menu's pick (dark.5)"])(
      "has an updated topic's time 4.5:1 on its pill on %s",
      (s) => {
        const src = css('src/topics/Topics.tsx');
        const [, tint] = /const PILL = .*bg-\(--color-accent\)\/(\d+)/.exec(src)!;
        const [, own] = /const NEW = .*accent\)_(\d+)%,var\(--color-text\)/.exec(src)!;
        const c = ratio(over(color.accent, +own / 100, color.text), over(color.accent, +tint / 100, on[s]));
        assert.ok(c >= 4.5, c.toFixed(2));
      },
    );

    // the bar over a chat filtered to a topic (topics/Topics.tsx's TopicBar): white words on the topic's color, darkened
    it.each(TOPIC_COLORS)('has white 4.5:1 on the bar filled with %s', (c) => {
      const [, part] = /color-mix\(in_srgb,var\(--topic\)_(\d+)%,#000\)/.exec(css('src/topics/Topics.tsx'))!;
      const r = ratio('#ffffff', over(hex(c), +part / 100, '#000000'));
      assert.ok(r >= 4.5, r.toFixed(2));
    });

    it('has ten, no two alike', () => assert.equal(new Set(TOPIC_COLORS.map(hex)).size, 10));

    it.each(TOPIC_COLORS)('has %s 3:1 on white and on each dark surface', (c) => {
      for (const [name, bg] of Object.entries(on))
        assert.ok(ratio(hex(c), bg) >= 3, `${c} ${hex(c)} on ${name} ${bg}: ${ratio(hex(c), bg).toFixed(2)}`);
    });

    // a Desk's color (Settings): style.css's shade for each of the palette's names (a swatch, a graphic, on the dark surfaces
    // and on white), and what the app takes from it while that Desk is open, as the browser computes it
    describe("a Desk's", () => {
      const style = css('style.css');
      const shades = Object.fromEntries(
        [...style.matchAll(/\[data-desk-color=(\w+)\] \{ --desk: var\(--mantine-color-(\w+)-(\d)\); \}/g)].map((m) => [
          m[1],
          `${m[2]}.${m[3]}`,
        ]),
      );
      const desk = { ...on, rail: theme.colors!.dark![9] };

      // the names: internal/desk's DeskColors (its TestDeskColorsInTheWeb checks them against this file and Settings' list)
      const names = Object.keys(shades);
      it('has eight, each a shade of its own hue, no two alike', () => {
        assert.equal(names.length, 8);
        assert.ok(names.every((c) => shades[c].startsWith(`${c}.`)));
        assert.equal(new Set(Object.values(shades).map(hex)).size, 8);
      });

      it.each(names)('has %s 3:1 on white and on each dark surface', (c) => {
        for (const [name, bg] of Object.entries(desk))
          assert.ok(
            ratio(hex(shades[c]), bg) >= 3,
            `${c} ${shades[c]} on ${name} ${bg}: ${ratio(hex(shades[c]), bg).toFixed(2)}`,
          );
      });

      // sRGB ↔ OKLab (CSS Color 4's), for oklch(from var(--desk) L C h): the Desk's hue at that lightness and chroma
      const lin = (v: number): number => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
      const oklab = (h: string): number[] => {
        const [r, g, b] = rgb(h).map((v) => lin(v / 255));
        const [l, m, s] = [
          [0.4122214708, 0.5363325363, 0.0514459929],
          [0.2119034982, 0.6806995451, 0.1073969566],
          [0.0883024619, 0.2817188376, 0.6299787005],
        ].map(([x, y, z]) => Math.cbrt(x * r + y * g + z * b));
        return [
          0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
          1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
          0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
        ];
      };
      // the linear sRGB channels (out of [0, 1]: out of gamut)
      const fromOklch = (L: number, C: number, hue: number): number[] => {
        const [a, b] = [C * Math.cos(hue), C * Math.sin(hue)];
        const [l, m, s] = [
          L + 0.3963377774 * a + 0.2158037573 * b,
          L - 0.1055613458 * a - 0.0638541728 * b,
          L - 0.0894841775 * a - 1.291485548 * b,
        ].map((v) => v ** 3);
        return [
          4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
          -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
          -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
        ];
      };
      const toHex = (channels: number[]): string =>
        `#${channels
          .map((v) =>
            Math.round(255 * v)
              .toString(16)
              .padStart(2, '0'),
          )
          .join('')}`;
      const encode = (v: number): number => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);
      // color-mix(in srgb, var(--desk) N%, #000)
      const share = (name: string): number =>
        +new RegExp(`${name}: color-mix\\(in srgb, var\\(--desk\\) (\\d+)%, #000\\)`).exec(style)![1] / 100;
      const toned = (h: string, k: number): string => toHex(rgb(h).map((v) => (v / 255) * k));
      const tints = Object.fromEntries(
        [
          ...style.matchAll(/--mantine-color-dark-(\d): oklch\(from var\(--desk\) ([\d.]+) ([\d.]+) h\) !important;/g),
        ].map((m) => [m[1], [+m[2], +m[3]]]),
      );
      const dimmed = /--mantine-color-dark-2: (#\w{6}) !important;/.exec(style)![1];
      const open = (c: string): Record<string, string> => {
        const [, a, b] = oklab(hex(shades[c]));
        return {
          ...Object.fromEntries(
            Object.entries(tints).map(([n, [L, C]]) => [
              `dark.${n}`,
              toHex(fromOklch(L, C, Math.atan2(b, a)).map(encode)),
            ]),
          ),
          'dark.9, the frame': toned(hex(shades[c]), share('--mantine-color-dark-9')),
        };
      };

      it('tints dark.4 to dark.8 at their own lightness, each in sRGB for every color', () => {
        assert.deepEqual(Object.keys(tints), ['4', '5', '6', '7', '8']);
        for (const [n, [L, C]] of Object.entries(tints)) {
          assert.equal(L, +oklab(theme.colors!.dark![+n])[0].toFixed(3), `dark.${n}`);
          for (const c of names) {
            const [, a, b] = oklab(hex(shades[c]));
            assert.ok(
              fromOklch(L, C, Math.atan2(b, a)).every((v) => v >= -1e-4 && v <= 1 + 1e-4),
              `dark.${n} in ${c}`,
            );
          }
        }
      });

      // the text on them (AA, 4.5:1): the text, the dimmed one (lifted while a Desk has a color), the links and the
      // statuses that are text; a topic's mark 3:1, as on the dark surfaces
      const texts = {
        text: theme.colors!.dark![0],
        dimmed,
        accent: color.accent,
        blocked: color.blocked,
        done: color.done,
      };
      it.each(names)('keeps the text AA and the topics 3:1 on the surfaces %s tints', (c) => {
        for (const [surface, bg] of Object.entries(open(c)).filter(([n]) => !/dark\.[45]$/.test(n))) {
          for (const [name, fg] of Object.entries(texts))
            assert.ok(ratio(fg, bg) >= 4.5, `${name} on ${c}'s ${surface} ${bg}: ${ratio(fg, bg).toFixed(2)}`);
          for (const t of TOPIC_COLORS)
            assert.ok(ratio(hex(t), bg) >= 3, `topic ${t} on ${c}'s ${surface} ${bg}: ${ratio(hex(t), bg).toFixed(2)}`);
        }
      });

      // a Desk's square on the rail: its letter on its tones (running, on show)
      it.each(names)("keeps a square's letter AA on %s's tones", (c) => {
        for (const name of ['--on', '--color-surface-2']) {
          const bg = toned(hex(shades[c]), share(name));
          assert.ok(ratio(theme.colors!.dark![0], bg) >= 4.5, `${c}'s ${name} ${bg}`);
        }
      });
    });
  });

  // a to-do item's hover actions and its hidden ○: by pointer, not width
  it.each([
    ['mouse', "the composer's mouse", DESKTOP_QUERY],
    ['touch', 'the rest', `not all and ${DESKTOP_QUERY}`],
  ])("has app.css's %s variant as %s", (name, _, want) =>
    assert.equal(new RegExp(`@custom-variant ${name} \\(@media (.+)\\);`).exec(css('app.css'))?.[1], want),
  );
});
