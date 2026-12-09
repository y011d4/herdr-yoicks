/** main.tsx — the entry (index.html): starts the shell and draws it into #app, over index.html's
 *  static first paint, under Mantine's provider (theme.ts; dark only); registers the service
 *  worker (only a build has a sw.js). A build for the PR screenshots (`vite build --mode shots`) draws
 *  one component alone at #/shot/<name> instead (shots/index.tsx); any other build has neither that route
 *  nor shots/index.tsx: the branch is dead code there, and left out. */
import { MantineProvider } from '@mantine/core';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { theme } from './theme.ts';
import { App, start } from './app/App.tsx';

if (import.meta.env.MODE === 'shots' && location.hash.startsWith('#/shot')) {
  void import('./shots/index.tsx').then((m) => m.mount());
} else {
  start();
  createRoot(document.getElementById('app')!).render(
    <StrictMode><MantineProvider theme={theme} forceColorScheme="dark"><App /></MantineProvider></StrictMode>,
  );

  if (import.meta.env.PROD && window.isSecureContext && 'serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      // SW registration failure is non-fatal
    });
  }
}
