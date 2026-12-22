import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { env, js, sleep } from './util.ts';

// A fresh runner has no CJK font (a fixture's Japanese was shot as boxes), and a desk has whichever it has. So this
// tool's Chrome gets a fontconfig file of its own: the machine's fonts as they are, plus Noto Sans JP (its variable
// font: every weight), fetched once and checked by its SHA-256, and no other font that has kana, Han characters or CJK
// punctuation. Such text is then drawn from that one file wherever the tool runs; all other text as before (but where
// the machine's own default font is one of those: its Latin text then comes from the next). Linux only: elsewhere
// Chrome takes no fontconfig file, and the system has CJK fonts. Without the font (no network, and none cached) the
// machine's fonts are used as they are: only what draws CJK text then fails, where they have none.
const CJK_FONT = {
  file: 'NotoSansJP-VF.otf',
  sha256: '85e5ef353081175fb9f764f037c550dd4b5ad913cb030c0de98a5d4d4018014b',
  // notofonts/noto-cjk at its Sans2.004 release (SIL OFL 1.1)
  url: 'https://raw.githubusercontent.com/notofonts/noto-cjk/523d033d6cb47f4a80c58a35753646f5c3608a78/Sans/Variable/OTF/Subset/NotoSansJP-VF.otf',
};

/** The fontconfig file for this tool's Chrome (none off Linux, or when the font can't be fetched), the font fetched when
 *  the cache doesn't have it. */
export async function fontsConf(): Promise<string | undefined> {
  if (process.platform !== 'linux') return undefined;
  const dir = path.join(
    process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'),
    'herdr-yoicks-e2e',
    `fonts-${CJK_FONT.sha256.slice(0, 12)}`,
  );
  const file = path.join(dir, CJK_FONT.file);
  const sum = (b: Buffer) => createHash('sha256').update(b).digest('hex');
  if (!fs.existsSync(file) || sum(fs.readFileSync(file)) !== CJK_FONT.sha256) {
    let got: Buffer | null = null;
    let why = '';
    for (let i = 0; i < 3 && !got; i++) {
      if (i) await sleep(2000 * i);
      try {
        const r = await fetch(CJK_FONT.url, { signal: AbortSignal.timeout(30_000) }); // the body too
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        got = Buffer.from(await r.arrayBuffer());
      } catch (e) {
        why = (e as Error).message;
      }
    }
    if (!got) {
      console.error(`the CJK font: ${why} (${CJK_FONT.url}): CJK text is left to this machine's fonts`);
      return undefined;
    }
    if (sum(got) !== CJK_FONT.sha256)
      throw env(`the CJK font: its SHA-256 is ${sum(got)}, not ${CJK_FONT.sha256} (${CJK_FONT.url})`);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(`${file}.${process.pid}`, got);
    fs.renameSync(`${file}.${process.pid}`, file);
  }
  // a font other than that file having あ, 一 or 、 is out (by what it has: some CJK fonts name no CJK language)
  const x = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const conf = path.join(dir, 'fonts.conf');
  const text = `<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd">
<fontconfig>
  <include ignore_missing="yes">/etc/fonts/fonts.conf</include>
  <dir>${x(dir)}</dir>
  <selectfont>
    <acceptfont><pattern><patelt name="file"><string>${x(file)}</string></patelt></pattern></acceptfont>
    <rejectfont>
${[0x3042, 0x4e00, 0x3001].map((c) => `      <pattern><patelt name="charset"><charset><int>0x${c.toString(16)}</int></charset></patelt></pattern>`).join('\n')}
    </rejectfont>
  </selectfont>
</fontconfig>
`;
  // whole, and only when it isn't there as it should be: another run's Chrome may be reading it
  if (!fs.existsSync(conf) || fs.readFileSync(conf, 'utf8') !== text) {
    fs.writeFileSync(`${conf}.${process.pid}`, text);
    fs.renameSync(`${conf}.${process.pid}`, conf);
  }
  return conf;
}

/** A page's expression: 'ok' when its Chrome draws each of `chars` as a character: none of them as the box drawn for
 *  a character no font has, or as nothing (nor the first two alike: that box, were the one compared with not it). */
export const cjkDrawn = (
  chars: string,
) => `(() => { const c = document.createElement('canvas'); c.width = c.height = 48; const g = c.getContext('2d');
  g.font = '32px system-ui, sans-serif'; g.textBaseline = 'top';
  const draw = (s) => { g.clearRect(0, 0, 48, 48); g.fillText(s, 4, 4); return c.toDataURL(); };
  const none = [draw('\\u0378'), draw(' ')], all = [...new Set(${js(chars)})].map((ch) => [ch, draw(ch)]);
  const bad = all.filter(([, d], i) => none.includes(d) || (i === 1 && d === all[0][1])).map(([ch]) => ch);
  return bad.length ? 'no font draws ' + bad.slice(0, 12).join(' ') : 'ok'; })()`;
export const CJK = /[\u3001-\u30ff\u4e00-\u9fff\uff01-\uff9f]/g; // kana, Han, their punctuation, full-width forms
