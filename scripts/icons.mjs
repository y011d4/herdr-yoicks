// The app's icons, from the one mark below: node scripts/icons.mjs (needs rsvg-convert).
// Writes into web/public: favicon.svg, favicon.ico (16/32/48 PNG entries), icons/icon-192.png and
// icons/icon-512.png (the favicon's rounded tile), icons/maskable-512.png (full bleed, the mark inside
// the 80% safe circle), icons/apple-touch-icon.png (180, full bleed: iOS rounds it) and
// icons/lockup.svg (the mark and the "yoicks" wordmark, for the token screen, Settings and the README
// on a dark theme). And, outside web/public (so the SW doesn't precache them), the Pages site's copies in
// site/docs/public: favicon.svg, lockup.svg and lockup-light.svg (the README's on a light theme too).
// The mark is the same on every ground; only the wordmark beside it has a color for each.
// The outputs are committed; run it again after changing the mark.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const BG = '#111318'; // style.css's --color-bg: the tile, and the edge of the mark's two shapes
const BRASS = '#ddb04a'; // the horn
const IVORY = '#f2ead6'; // the whistle, and the wordmark on a dark ground (on a light one it is BG)
const OUT = fileURLToPath(new URL('../web/public/', import.meta.url));

// A hunting horn and, behind it, a whistle, drawn as a lowercase "y" and the "o" after it, in a 64×64
// box. The horn is the y's long stroke: one outline along a curve from the bell's mouth (cut
// flat) down and to the left. The whistle's barrel is the "o" and its mouthpiece the y's short stroke,
// which passes behind the horn and bends into the barrel at its edge, as a whistle's tube does (not
// at its middle).
// Each shape has an edge in the tile's color: on the dark tile that is the gap between them, on a
// light ground the line around them, so the one mark serves both. No smaller parts: at 16px a stroke
// here is 2 pixels.
const f = (n) => +n.toFixed(2);
// A closed outline, 1 + `more` fatter than its points, its corners round.
const outline = (color, more, points) => `<path fill="${color}" stroke="${color}" stroke-width="${f(2 + 2 * more)}" stroke-linejoin="round" d="M${points.map((p) => p.map(f).join(' ')).join(' L')} Z"/>`;
// The two sides of a band along a cubic, `half(t)` wide on each side of it (t from 0 to 1).
const sides = ([x0, y0, x1, y1, x2, y2, x3, y3], half) => {
  const out = [[], []];
  for (let i = 0; i <= 24; i++) {
    const t = i / 24;
    const u = 1 - t;
    const [x, y] = [u ** 3 * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t ** 3 * x3, u ** 3 * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t ** 3 * y3];
    const [dx, dy] = [u * u * (x1 - x0) + 2 * u * t * (x2 - x1) + t * t * (x3 - x2), u * u * (y1 - y0) + 2 * u * t * (y2 - y1) + t * t * (y3 - y2)];
    const r = half(t) / Math.hypot(dx, dy);
    out[0].push([x - dy * r, y + dx * r]);
    out[1].push([x + dy * r, y - dx * r]);
  }
  return out;
};
// The horn: a narrow tube, the bell flaring at its end.
const HORN = (([left, right]) => [...left, ...right.reverse()])(sides([46.5, 10.5, 36, 30, 23, 57, 7.5, 52.5], (t) => 2.3 + 7.5 * (1 - t) ** 3.4));
const horn = (color, more) => outline(color, more, HORN);
// The whistle's barrel: its middle, the middle of its wall and the wall's width.
const BARREL = [48.74, 46.74];
const RING = 9.8;
const WALL = 7.6;
// Its mouthpiece, 10 wide: it runs down the y's short stroke from the lips at the top left, passes
// behind the horn, flattens, and arrives heading 20° below level with its lower edge flush with the
// barrel's outline (the barrel sits on it): its middle line ends as a tangent of the circle 5 inside
// that outline. Its side toward the barrel stops in the wall and its end follows the wall's middle,
// so nothing of it shows in the hole.
const MOUTHPIECE = (() => {
  const reach = RING + WALL / 2 - 5;
  const [cos, sin] = [Math.cos(20 * Math.PI / 180), Math.sin(20 * Math.PI / 180)];
  const end = [BARREL[0] - reach * sin, BARREL[1] + reach * cos];
  const from = ([x, y]) => Math.hypot(x - BARREL[0], y - BARREL[1]);
  const angle = ([x, y]) => Math.atan2(y - BARREL[1], x - BARREL[0]);
  const [a, b] = sides([14.5, 10, 14.5 + 0.551 * 16, 10 + 0.835 * 16, end[0] - 14 * cos, end[1] - 14 * sin, ...end], () => 4);
  const [far, near] = from(a[24]) > from(b[24]) ? [a, b] : [b, a];
  const kept = near.filter((p) => from(p) >= RING);
  let turn = angle(kept[kept.length - 1]) - angle(end);
  turn -= 2 * Math.PI * Math.round(turn / (2 * Math.PI));
  const wall = Array.from({ length: 9 }, (_, i) => [BARREL[0] + RING * Math.cos(angle(end) + turn * i / 8), BARREL[1] + RING * Math.sin(angle(end) + turn * i / 8)]);
  return [...far, ...wall, ...kept.reverse()];
})();
const whistle = (color, more) => outline(color, more, MOUTHPIECE) +
  `<circle cx="${BARREL[0]}" cy="${BARREL[1]}" r="${RING}" fill="none" stroke="${color}" stroke-width="${f(WALL + 2 * more)}"/>`;
const edged = (shape, color) => shape(BG, 2.2) + shape(color, 0);
// Moved so the barrel's middle is at (47, 47), a pixel corner of the 16px favicon (a pixel is 5 wide
// there, the first corner at 2): its hole is whole pixels where a tab shows it smallest. Of the
// places that do that, this one leaves the mark nearest the middle of the box.
const MARK = `<g transform="translate(-1.74 0.26)">${edged(whistle, IVORY)}${edged(horn, BRASS)}</g>`;

// "yoicks" in monoline strokes (no font): baseline 50, x-height 20..50.
const wordmark = (color) => `<g fill="none" stroke="${color}" stroke-width="7" stroke-linecap="round" stroke-linejoin="round">
<path d="M0 20 L13 50 M26 20 L7.8 62"/><circle cx="47" cy="35" r="15"/>
<path d="M71 20 L71 50"/><circle cx="71" cy="7" r="4.2" stroke="none" fill="${color}"/>
<path d="M106.5 25.4 A15 15 0 1 0 106.5 44.6"/><path d="M117 4 L117 50 M137 20 L118 37 M126 30 L138.5 50"/>
<path d="M167 24.5 C165 21 162 20 158.5 20 C153 20 150.5 23 150.5 27 C150.5 31.5 154.5 33 158.5 34.5 C163 36 167 38 167 43 C167 47.5 163.5 50 158.5 50 C154.5 50 151.5 48.5 149.5 45.5"/></g>`;

const svg = (viewBox, body) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}">${body}</svg>\n`;
const icon = (scale, rx = 0) => svg('0 0 64 64',
  `<rect width="64" height="64" rx="${rx}" fill="${BG}"/><g transform="translate(32 32) scale(${scale}) translate(-32 -32)">${MARK}</g>`);
const lockup = (text) => svg('0 0 214 64', `${MARK}<g transform="translate(83 5.75) scale(.75)">${wordmark(text)}</g>`);
const png = (source, width) => execFileSync('rsvg-convert', ['-w', String(width)], { input: source });

const favicon = icon(0.8, 14);
writeFileSync(OUT + 'favicon.svg', favicon);
writeFileSync(OUT + 'icons/lockup.svg', lockup(IVORY));
const SITE = fileURLToPath(new URL('../site/docs/public/', import.meta.url));
writeFileSync(SITE + 'favicon.svg', favicon);
writeFileSync(SITE + 'lockup.svg', lockup(IVORY));
writeFileSync(SITE + 'lockup-light.svg', lockup(BG));
writeFileSync(OUT + 'icons/icon-192.png', png(favicon, 192));
writeFileSync(OUT + 'icons/icon-512.png', png(favicon, 512));
writeFileSync(OUT + 'icons/maskable-512.png', png(icon(0.55), 512));
writeFileSync(OUT + 'icons/apple-touch-icon.png', png(icon(0.64), 180));

// An ICO of PNG entries: a 6-byte header, a 16-byte entry per image, then the images.
const sizes = [16, 32, 48];
const images = sizes.map((w) => png(favicon, w));
const head = Buffer.alloc(6 + 16 * sizes.length);
head.writeUInt16LE(1, 2); // type: icon
head.writeUInt16LE(sizes.length, 4);
let offset = head.length;
sizes.forEach((w, i) => {
  const e = 6 + 16 * i;
  head[e] = head[e + 1] = w; // width, height
  head.writeUInt16LE(1, e + 4); // color planes
  head.writeUInt16LE(32, e + 6); // bits per pixel
  head.writeUInt32LE(images[i].length, e + 8);
  head.writeUInt32LE(offset, e + 12);
  offset += images[i].length;
});
writeFileSync(OUT + 'favicon.ico', Buffer.concat([head, ...images]));
