// The app's icons, from the one mark below: node scripts/icons.mjs (needs rsvg-convert).
// Writes into web/public: favicon.svg, favicon.ico (16/32/48 PNG entries), icons/icon-192.png and
// icons/icon-512.png (the favicon's rounded tile), icons/maskable-512.png (full bleed, the hounds inside
// the 80% safe circle), icons/apple-touch-icon.png (180, full bleed: iOS rounds it) and
// icons/lockup.svg (the mark and the "Yoicks" wordmark, for the token screen, Settings and the README
// on a dark theme). And, outside web/public (so the SW doesn't precache them), the Pages site's copies in
// site/docs/public: favicon.svg, lockup.svg and lockup-light.svg (the README's on a light theme too).
// The mark is the same on every ground (it is a whole tile, in the app's accent blue); only the wordmark beside it
// has a color for each.
// The outputs are committed; run it again after changing the mark.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const BG = '#111318'; // style.css's --color-bg: the wordmark on a light ground
const IVORY = '#f2ead6'; // the wordmark on a dark ground
const GROUND = '#4f8ef7'; // the tile: style.css's --color-accent
const TAN = '#d98f4e'; // the lead hound's head
const BROWN = '#4a2c1a'; // its ears
const WHITE = '#fff8ee'; // its blaze and muzzle
const INK = '#1b1310'; // its eyes and nose
const BEHIND = ['#2c5fd0', '#183a8c']; // the two behind it, the near one and the far one, both darker than the tile
const OUT = fileURLToPath(new URL('../web/public/', import.meta.url));

// Three hounds in a line, seen from the front, in a 64×64 tile: a pack. The lead one is a hound's head with
// its ears flung up into a Y, its eyes a shell prompt (">_"), its blaze and muzzle white. Two more stand
// straight behind it, each a step higher and a little smaller, so only their ears and the tops of their heads
// show over it: two silhouettes in darker blues, the far one darker. Around the lead runs a line of the
// tile's blue that parts it from them; the two behind have none between them, as a thin line would be a
// stripe at 16px.
const f = (n) => +n.toFixed(2);
const at = (s, scale, x, y) => `<g transform="translate(${x} ${y}) scale(${scale}) translate(-32 -32)">${s}</g>`;
const mirror = (s) => `<g transform="translate(64 0) scale(-1 1)">${s}</g>`;
// A band along a cubic, `half(t)` wide on each side of it (t from 0 to 1): its outline's points.
const band = ([x0, y0, x1, y1, x2, y2, x3, y3], half) => {
  const a = [];
  const b = [];
  for (let i = 0; i <= 32; i++) {
    const t = i / 32;
    const u = 1 - t;
    const x = u ** 3 * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t ** 3 * x3;
    const y = u ** 3 * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t ** 3 * y3;
    const dx = u * u * (x1 - x0) + 2 * u * t * (x2 - x1) + t * t * (x3 - x2);
    const dy = u * u * (y1 - y0) + 2 * u * t * (y2 - y1) + t * t * (y3 - y2);
    const r = half(t) / Math.hypot(dx, dy);
    a.push([x - dy * r, y + dx * r]);
    b.push([x + dy * r, y - dx * r]);
  }
  return [...a, ...b.reverse()].map((p) => p.map(f).join(' ')).join(' L');
};
// g: grown by that much all round (the line in the tile's blue around the lead). The band is stroked 1.2 wide, so its
// outline is 0.6 past its half width: it ends 0.6 inside the round end (7.0 against 7.6), else its corners stick out of
// the round end, a step where the two meet.
const ear = (c, g) => `<path fill="${c}" stroke="${c}" stroke-width="${1.2 + 2 * g}" stroke-linejoin="round" d="M${band([27, 25, 22, 18.5, 16.5, 12.5, 12.6, 11.2], (t) => 3.2 + 3.8 * t ** 0.9)} Z"/>` +
  `<circle cx="12.6" cy="11.2" r="${7.6 + g}" fill="${c}"/>`;
const ears = (c, g = 0) => ear(c, g) + mirror(ear(c, g));
const head = (c) => `<ellipse cx="32" cy="29.5" rx="13.2" ry="12.2" fill="${c}"/>`;
const muzzle = (c) => `<path d="M29.6 17.5 C30 16.4 34 16.4 34.4 17.5 L35.4 31.5 C39.6 33.2 41 37 41 42.5 V49.5 C41 54.6 37.2 58 32 58 C26.8 58 23 54.6 23 49.5 V42.5 C23 37 24.4 33.2 28.6 31.5 Z" fill="${c}"/>`;
const silhouette = (c, g = 0) => ears(c, g) + `<g stroke="${c}" stroke-width="${2 * g}" stroke-linejoin="round">${head(c)}${muzzle(c)}</g>`;
// The eyes: ">" and "_" 2.25 apart (the ">" stroke's edge to the "_"), as close as a prompt's while a light column
// still parts them at 32px.
const hound = ears(BROWN) + head(TAN) + muzzle(WHITE) +
  `<path d="M24.6 24 L29.6 27.4 L24.6 30.8" fill="none" stroke="${INK}" stroke-width="2.7" stroke-linecap="round" stroke-linejoin="round"/>` +
  `<rect x="33.2" y="28.4" width="7" height="2.9" rx="1.2" fill="${INK}"/>` +
  `<path d="M27.6 47.6 C27.6 45.2 36.4 45.2 36.4 47.6 C36.4 50.4 34 52.2 32 52.2 C30 52.2 27.6 50.4 27.6 47.6 Z" fill="${INK}"/>`;
// The lead at 0.8 of the tile, its middle at (32, 41); each one behind 0.86 of the one in front, the top of
// its ears 9 higher (the ears' top is 28.4 above a hound's middle at full size).
const K = 0.8;
const Y = 41;
const behind = (i) => {
  const k = K * 0.86 ** i;
  return at(silhouette(BEHIND[i - 1]), k, 32, Y - 28.4 * K - 9 * i + 28.4 * k);
};
const MARK = behind(2) + behind(1) + at(silhouette(GROUND, 2.6), K, 32, Y) + at(hound, K, 32, Y);

// "Yoicks" in monoline strokes (no font): baseline 50, x-height 20..50, the Y and the k up to 4.
const wordmark = (color) => `<g fill="none" stroke="${color}" stroke-width="7" stroke-linecap="round" stroke-linejoin="round">
<path d="M0 4 L15 28 L30 4 M15 28 L15 50"/><circle cx="41" cy="35" r="15"/>
<path d="M65 20 L65 50"/><circle cx="65" cy="7" r="4.2" stroke="none" fill="${color}"/>
<path d="M100.5 25.4 A15 15 0 1 0 100.5 44.6"/><path d="M111 4 L111 50 M131 20 L112 37 M120 30 L132.5 50"/>
<path d="M161 24.5 C159 21 156 20 152.5 20 C147 20 144.5 23 144.5 27 C144.5 31.5 148.5 33 152.5 34.5 C157 36 161 38 161 43 C161 47.5 157.5 50 152.5 50 C148.5 50 145.5 48.5 143.5 45.5"/></g>`;

const svg = (viewBox, body) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}">${body}</svg>\n`;
// The tile, its corners rounded by rx (0: full bleed, for an OS that rounds it), the hounds at `scale`.
const tile = (rx, scale = 1) => `<clipPath id="tile"><rect width="64" height="64" rx="${rx}"/></clipPath>` +
  `<g clip-path="url(#tile)"><rect width="64" height="64" fill="${GROUND}"/>${scale === 1 ? MARK : at(MARK, scale, 32, 32)}</g>`;
// The wordmark at 3/4 beside the tile, its cap height (4..50: the Y, the k) centred on the tile's middle, 32 - 27 × .75:
// with no descender, centring the x-height as the lowercase one did left it high.
const lockup = (text) => svg('0 0 209 64', `${tile(14)}<g transform="translate(83 11.75) scale(.75)">${wordmark(text)}</g>`);
const png = (source, width) => execFileSync('rsvg-convert', ['-w', String(width)], { input: source });

const favicon = svg('0 0 64 64', tile(14));
writeFileSync(OUT + 'favicon.svg', favicon);
writeFileSync(OUT + 'icons/lockup.svg', lockup(IVORY));
const SITE = fileURLToPath(new URL('../site/docs/public/', import.meta.url));
writeFileSync(SITE + 'favicon.svg', favicon);
writeFileSync(SITE + 'lockup.svg', lockup(IVORY));
writeFileSync(SITE + 'lockup-light.svg', lockup(BG));
writeFileSync(OUT + 'icons/icon-192.png', png(favicon, 192));
writeFileSync(OUT + 'icons/icon-512.png', png(favicon, 512));
// A maskable icon's safe zone is the circle of 80% of its width: the hounds shrunk to stay inside it.
writeFileSync(OUT + 'icons/maskable-512.png', png(svg('0 0 64 64', tile(0, 0.74)), 512));
writeFileSync(OUT + 'icons/apple-touch-icon.png', png(svg('0 0 64 64', tile(0)), 180));

// An ICO of PNG entries: a 6-byte header, a 16-byte entry per image, then the images.
const sizes = [16, 32, 48];
const images = sizes.map((w) => png(favicon, w));
const header = Buffer.alloc(6 + 16 * sizes.length);
header.writeUInt16LE(1, 2); // type: icon
header.writeUInt16LE(sizes.length, 4);
let offset = header.length;
sizes.forEach((w, i) => {
  const e = 6 + 16 * i;
  header[e] = header[e + 1] = w; // width, height
  header.writeUInt16LE(1, e + 4); // color planes
  header.writeUInt16LE(32, e + 6); // bits per pixel
  header.writeUInt32LE(images[i].length, e + 8);
  header.writeUInt32LE(offset, e + 12);
  offset += images[i].length;
});
writeFileSync(OUT + 'favicon.ico', Buffer.concat([header, ...images]));
