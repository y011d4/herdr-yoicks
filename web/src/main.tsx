/** main.tsx — the entry (index.html): starts the shell and draws it into #app, over index.html's
 *  static first paint, under Mantine's provider (theme.ts; dark only); registers the service
 *  worker (only a build has a sw.js) and, on idle after the shell's first render, loads the rarely opened screens' chunks
 *  (app/lazy.tsx). A build for the PR screenshots (`vite build --mode shots`) draws
 *  one component alone at #/shot/<name> instead (shots/index.tsx); any other build has neither that route
 *  nor shots/: the branch is dead code there, and left out. */
import { MantineProvider } from '@mantine/core';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App, start } from './app/App.tsx';
import { prefetchScreens } from './app/lazy.tsx';
import { theme } from './theme.ts';

if (import.meta.env.MODE === 'shots' && location.hash.startsWith('#/shot')) {
  void import('./shots/index.tsx').then((m) => m.mount());
} else {
  start();
  createRoot(document.getElementById('app')!).render(
    <StrictMode>
      <MantineProvider theme={theme} forceColorScheme="dark">
        <App />
      </MantineProvider>
    </StrictMode>,
  );
  // on idle, within 3 s (without requestIdleCallback, as in Safari: a second on); a failure is tried again as its screen opens
  const prefetch = (): void => {
    prefetchScreens().catch(() => {});
  };
  if ('requestIdleCallback' in window) requestIdleCallback(prefetch, { timeout: 3_000 });
  else setTimeout(prefetch, 1_000);

  if (import.meta.env.PROD && window.isSecureContext && 'serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      // SW registration failure is non-fatal
    });
  }
}
