/// <reference types="vitest/config" />
// The web UI's build (web/ → web/dist, which the Go binary embeds), dev server and tests.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { promisify } from 'node:util';
import { brotliCompress, gzip } from 'node:zlib';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin, type ResolvedConfig, transformWithOxc } from 'vite';

export default defineConfig(({ command, mode }) => ({
  root: 'web',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    // One CSS file; the JS is the entry (index.html's) and a chunk per rarely opened screen
    // (web/src/app/lazy.tsx: loaded on idle, so an open PWA that outlives a deploy, whose
    // bridge has no old chunk, holds them already; embed_test.go checks the layout). Not in
    // --mode shots: tools/e2e/shots.ts serves the entry under a fixed name, which a chunk
    // importing it by its own would load twice.
    cssCodeSplit: false,
    // no polyfill of <link rel="modulepreload">: index.html has no such link, and before an import() a browser without
    // them (Safari 16) gets rel="preload" instead, Vite's own fallback
    modulePreload: { polyfill: false },
    rolldownOptions: { output: { codeSplitting: mode !== 'shots' } },
  },
  plugins: [jsxNames(), noDisplayNames(), react(), tailwindcss(), sw(), precompress()],
  server: {
    port: 5174,
    strictPort: true,
    allowedHosts: ['.ts.net'],
    // Vitest reads this config as command=serve, mode=test: no bridge needed there.
    proxy: command === 'serve' && mode !== 'test' ? bridgeProxy() : undefined,
  },
  // `pnpm test --coverage`: every source file, read or not by a test
  test: {
    setupFiles: ['test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}', 'test/**/*.test.{ts,tsx}'],
    coverage: { include: ['src/**/*.{ts,tsx}'] },
  },
}));

// pnpm run dev talks to a running bridge: /api and /ws go to YOICKS_DEV_BRIDGE.
function bridgeProxy() {
  const target = process.env.YOICKS_DEV_BRIDGE;
  if (!target) {
    throw new Error(
      'pnpm run dev needs YOICKS_DEV_BRIDGE, the bridge to proxy /api and /ws to (e.g. YOICKS_DEV_BRIDGE=http://127.0.0.1:8394)',
    );
  }
  return { '/api': target, '/ws': { target, ws: true } };
}

// jsxNames() makes each JSX element's call short: react/jsx-runtime is CommonJS, so the bundle called it as
// (0,x.jsx)(…), over 1,000 times; by its names in an ES module of their own, it's j(…). They are React's own functions,
// called as before, in no syntax a target browser lacks. Builds only: the dev server and the tests keep React's
// development runtime with its warnings.
function jsxNames(): Plugin {
  const id = '\0yoicks-jsx-names';
  return {
    name: 'yoicks-jsx-names',
    apply: 'build',
    enforce: 'pre',
    resolveId: (source, importer) => (source === 'react/jsx-runtime' && importer !== id ? id : undefined),
    load: (path) =>
      path === id
        ? "import * as r from 'react/jsx-runtime'; export const jsx = r.jsx, jsxs = r.jsxs, Fragment = r.Fragment;"
        : undefined,
  };
}

// noDisplayNames() drops the name each Mantine component carries for React's tools and warnings (X.displayName =
// '@mantine/core/X'), over 5 kB that no user sees. A few of Mantine's parts find their children by it (Card,
// EmptyState, Persona, Stat in 9.9): the build fails once one that is drawn does, or once a name is written so that this
// overlooks it.
function noDisplayNames(): Plugin {
  const ours = (id: string) => id.includes('/node_modules/@mantine/');
  return {
    name: 'yoicks-no-display-names',
    apply: 'build',
    transform: (code, id) =>
      ours(id) ? { code: code.replace(/^\s*[\w.]+\.displayName = .*;$/gm, ''), map: null } : undefined,
    generateBundle(_options, bundle) {
      for (const out of Object.values(bundle)) {
        for (const [id, m] of Object.entries(out.type === 'chunk' ? out.modules : {})) {
          if (ours(id) && m.code?.includes('displayName'))
            this.error(`${id} goes by displayName: see noDisplayNames()`);
        }
      }
    },
  };
}

// sw() emits sw.js from web/src/sw.ts with what the build produced: STATIC_ASSETS = every
// output and public file, CACHE_VERSION = 'herdr-yoicks-' + 8 hex of a sha256 over their
// sorted names and contents (and sw.ts's own code). A change to any served file renames
// the cache, so a phone picks the new build up; an identical build keeps it.
function sw(): Plugin {
  let config: ResolvedConfig;
  return {
    name: 'yoicks-sw',
    apply: 'build',
    configResolved(resolved) {
      config = resolved;
    },
    generateBundle: {
      order: 'post',
      async handler(_options, bundle) {
        const files = new Map<string, string | Uint8Array>();
        for (const [name, out] of Object.entries(bundle)) {
          files.set(name, out.type === 'chunk' ? out.code : out.source);
        }
        for (const entry of readdirSync(config.publicDir, { recursive: true, withFileTypes: true })) {
          if (!entry.isFile()) continue;
          const path = join(entry.parentPath, entry.name);
          files.set(relative(config.publicDir, path), readFileSync(path));
        }
        const source = readFileSync(join(config.root, 'src/sw.ts'), 'utf8');
        const { code } = await transformWithOxc(source, 'sw.ts');
        const names = [...files.keys()].sort();
        const hash = createHash('sha256').update(code);
        for (const name of names) hash.update(`${name}\0`).update(files.get(name)!).update('\0');
        const version = 'herdr-yoicks-' + hash.digest('hex').slice(0, 8);
        const assets = ['/', ...names.map((name) => `/${name}`)];
        this.emitFile({
          type: 'asset',
          fileName: 'sw.js',
          source: code
            .replace(/\b__SW_VERSION__\b/g, JSON.stringify(version))
            .replace(/\b__SW_ASSETS__\b/g, JSON.stringify(assets)),
        });
      },
    },
  };
}

// precompress() writes each text file's brotli (.br, quality 11: Node's default) and gzip
// (.gz, level 9) copy next to it, each only when smaller: the bridge sends the one the
// client accepts (internal/httpapi/static.go). At writeBundle, after sw() has listed and hashed
// the files, so the SW neither precaches nor versions the copies.
function precompress(): Plugin {
  const encoders: [string, (data: Buffer) => Promise<Buffer>][] = [
    ['.br', promisify(brotliCompress)],
    ['.gz', (data) => promisify(gzip)(data, { level: 9 })],
  ];
  return {
    name: 'yoicks-precompress',
    apply: 'build',
    async writeBundle({ dir }) {
      const writes = [];
      for (const entry of readdirSync(dir!, { recursive: true, withFileTypes: true })) {
        if (!entry.isFile() || !/\.(html|js|css|webmanifest|svg)$/.test(entry.name)) continue;
        const path = join(entry.parentPath, entry.name);
        const data = readFileSync(path);
        for (const [ext, encode] of encoders) {
          writes.push(encode(data).then((z) => z.length < data.length && writeFileSync(path + ext, z)));
        }
      }
      await Promise.all(writes);
    },
  };
}
