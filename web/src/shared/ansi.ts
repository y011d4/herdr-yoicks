/**
 * ansi.ts — pure ANSI→HTML: SGR styles (16, 256 and truecolor) as inline-styled spans, every other CSI/OSC/control
 * sequence stripped.
 */

// 0-7 standard, 8-15 bright
const ANSI_PALETTE_16 = [
  '#000000',
  '#aa0000',
  '#00aa00',
  '#aa5500',
  '#0000aa',
  '#aa00aa',
  '#00aaaa',
  '#aaaaaa',
  '#555555',
  '#ff5555',
  '#55ff55',
  '#ffff55',
  '#5555ff',
  '#ff55ff',
  '#55ffff',
  '#ffffff',
];

/** An xterm-256 palette index's color: 0-15 the 16 colors, 16-231 a 6x6x6 cube, 232-255 a grayscale ramp. */
function xterm256Color(n: number): string {
  if (n < 16) return ANSI_PALETTE_16[n];
  if (n >= 232) {
    const v = 8 + (n - 232) * 10;
    const h = v.toString(16).padStart(2, '0');
    return `#${h}${h}${h}`;
  }
  const idx = n - 16;
  const b = idx % 6;
  const g = Math.floor(idx / 6) % 6;
  const r = Math.floor(idx / 36);
  const toHex = (c: number) => (c === 0 ? '00' : (55 + c * 40).toString(16).padStart(2, '0'));
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

function fgColor(idx: number): string | null {
  return ANSI_PALETTE_16[idx] ?? null;
}
function bgColor(idx: number): string | null {
  return ANSI_PALETTE_16[idx] ?? null;
}

const DEFAULT_FG: string | null = null;
const DEFAULT_BG: string | null = null;

interface SgrState {
  fg: string | null;
  bg: string | null;
  bold: boolean;
  dim: boolean;
  italic: boolean;
  underline: boolean;
  inverse: boolean;
}

/** HTML-escapes raw text (never the spans). */
function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// Inline styles, as 256 and truecolor have no class to name.
function buildSpanStyle(state: SgrState): string {
  const parts: string[] = [];
  let fg = state.fg;
  let bg = state.bg;
  if (state.inverse) {
    // swapped, a default (null) taken as gray on black
    const tmpFg = fg ?? '#aaaaaa';
    fg = bg ?? '#000000';
    bg = tmpFg;
  }
  if (fg !== null) parts.push(`color:${fg}`);
  if (bg !== null) parts.push(`background:${bg}`);
  if (state.bold) parts.push('font-weight:bold');
  if (state.dim) parts.push('opacity:0.6');
  if (state.italic) parts.push('font-style:italic');
  if (state.underline) parts.push('text-decoration:underline');
  return parts.join(';');
}

function makeState(): SgrState {
  return { fg: DEFAULT_FG, bg: DEFAULT_BG, bold: false, dim: false, italic: false, underline: false, inverse: false };
}

function resetState(s: SgrState): void {
  s.fg = DEFAULT_FG;
  s.bg = DEFAULT_BG;
  s.bold = false;
  s.dim = false;
  s.italic = false;
  s.underline = false;
  s.inverse = false;
}

function applySgr(params: number[], state: SgrState): void {
  let i = 0;
  while (i < params.length) {
    const p = params[i];
    if (p === 0 || p === undefined) {
      resetState(state);
    } else if (p === 1) {
      state.bold = true;
    } else if (p === 2) {
      state.dim = true;
    } else if (p === 3) {
      state.italic = true;
    } else if (p === 4) {
      state.underline = true;
    } else if (p === 7) {
      state.inverse = true;
    } else if (p === 22) {
      state.bold = false;
      state.dim = false;
    } else if (p === 23) {
      state.italic = false;
    } else if (p === 24) {
      state.underline = false;
    } else if (p === 27) {
      state.inverse = false;
    } else if (p >= 30 && p <= 37) {
      state.fg = fgColor(p - 30);
    } else if (p === 38) {
      const mode = params[i + 1];
      if (mode === 5) {
        state.fg = xterm256Color(params[i + 2] ?? 0);
        i += 2;
      } else if (mode === 2) {
        const r = params[i + 2] ?? 0;
        const g = params[i + 3] ?? 0;
        const b = params[i + 4] ?? 0;
        state.fg = `rgb(${r},${g},${b})`;
        i += 4;
      }
    } else if (p === 39) {
      state.fg = DEFAULT_FG;
    } else if (p >= 40 && p <= 47) {
      state.bg = bgColor(p - 40);
    } else if (p === 48) {
      const mode = params[i + 1];
      if (mode === 5) {
        state.bg = xterm256Color(params[i + 2] ?? 0);
        i += 2;
      } else if (mode === 2) {
        const r = params[i + 2] ?? 0;
        const g = params[i + 3] ?? 0;
        const b = params[i + 4] ?? 0;
        state.bg = `rgb(${r},${g},${b})`;
        i += 4;
      }
    } else if (p === 49) {
      state.bg = DEFAULT_BG;
    } else if (p >= 90 && p <= 97) {
      state.fg = fgColor(p - 90 + 8);
    } else if (p >= 100 && p <= 107) {
      state.bg = bgColor(p - 100 + 8);
    }
    i++;
  }
}

function isStyled(state: SgrState): boolean {
  return (
    state.fg !== null ||
    state.bg !== null ||
    state.bold ||
    state.dim ||
    state.italic ||
    state.underline ||
    state.inverse
  );
}

/** `str`'s text as escaped HTML, safe for innerHTML, its SGR styles as spans. */
export function ansiToHtml(str: string): string {
  const ESC = '\x1b';

  let html = '';
  const state = makeState();
  let i = 0;

  let spanOpen = false;

  const flushSpan = () => {
    if (spanOpen) {
      html += '</span>';
      spanOpen = false;
    }
  };

  const ensureSpan = () => {
    if (!spanOpen && isStyled(state)) {
      const style = buildSpanStyle(state);
      html += style ? `<span style="${style}">` : '<span>';
      spanOpen = true;
    }
  };

  while (i < str.length) {
    const ch = str[i];

    if (ch === ESC) {
      const next = str[i + 1];
      if (next === '[') {
        // CSI: ESC [ <param bytes 0x30-0x3f> <intermediate bytes 0x20-0x2f> <final byte 0x40-0x7e>
        let j = i + 2;
        while (j < str.length && str.charCodeAt(j) >= 0x20 && str.charCodeAt(j) <= 0x3f) j++;
        const finalByte = str[j];
        const seqInner = str.slice(i + 2, j);
        if (finalByte === 'm') {
          flushSpan();
          const paramStr = seqInner;
          const params = paramStr === '' ? [0] : paramStr.split(';').map((s) => (s === '' ? 0 : parseInt(s, 10)));
          applySgr(params, state);
        }
        i = finalByte !== undefined ? j + 1 : j;
      } else if (next === ']') {
        // OSC: ESC ] ... BEL or ESC \
        let j = i + 2;
        while (j < str.length) {
          if (str[j] === '\x07') {
            j++;
            break;
          }
          if (str[j] === ESC && str[j + 1] === '\\') {
            j += 2;
            break;
          }
          j++;
        }
        i = j;
      } else if (next !== undefined) {
        // another two-char ESC sequence
        i += 2;
      } else {
        // a lone ESC at the end
        i++;
      }
    } else if (ch === '\r') {
      // a terminal overwrites the line from its start; here it is dropped
      i++;
    } else if (ch === '\n') {
      flushSpan();
      html += '\n';
      i++;
    } else if (ch.charCodeAt(0) < 0x20 && ch !== '\t') {
      i++;
    } else {
      ensureSpan();
      html += escapeHtml(ch);
      i++;
    }
  }

  flushSpan();
  return html;
}
