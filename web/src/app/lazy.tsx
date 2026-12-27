/**
 * app/lazy.tsx — the rarely opened screens (Settings, a Desk's Rules and Schedules sheets, what its Clear asks, its list
 * of pages), each in a chunk of its own (Vite splits at each `import()`), out of the cold open. Their sheets stay in the entry, so a sheet opens at once, its
 * body a spinner until its chunk is in. main.tsx loads them all on idle after the shell's first render
 * (`prefetchScreens`): a page that outlives a deploy then holds them already, as the bridge no longer has an old build's
 * chunks (the service worker precaches every chunk of its build, so offline they come from it). One that still fails to
 * load says so, with Reload: the app as deployed now.
 */
import { Button, Center, Loader, Stack, Text } from '@mantine/core';
import { type ComponentType, useEffect, useState } from 'react';

const loaders: (() => Promise<unknown>)[] = [];

/** Loads every lazy screen's chunk (each once; a failed one again on its next use). */
export const prefetchScreens = (): Promise<unknown> => Promise.all(loaders.map((load) => load()));

/** A component loaded by `load` as it first mounts (or before, prefetchScreens): drawn at once when loaded already. */
export function lazyScreen<P extends object>(load: () => Promise<ComponentType<P>>): ComponentType<P> {
  let loaded: ComponentType<P> | undefined;
  let pending: Promise<ComponentType<P>> | undefined;
  const get = (): Promise<ComponentType<P>> =>
    (pending ??= load().then(
      (c) => (loaded = c),
      (err: unknown) => {
        pending = undefined;
        throw err;
      },
    ));
  loaders.push(get);
  return function Lazy(props: P) {
    // a function in state: set as one (() => c), so React doesn't call it
    const [Screen, setScreen] = useState(() => loaded);
    const [failed, setFailed] = useState(false);
    useEffect(() => {
      if (Screen) return;
      let live = true;
      get().then(
        (c) => {
          if (live) setScreen(() => c);
        },
        () => {
          if (live) setFailed(true);
        },
      );
      return () => {
        live = false;
      };
    }, [Screen]);
    if (Screen) return <Screen {...props} />;
    return (
      <Center p="xl" data-lazy={failed ? 'failed' : 'loading'}>
        {failed ? (
          <Stack align="center" gap="xs">
            <Text c="dimmed" fz="sm">
              Couldn’t load this part of the app.
            </Text>
            <Button variant="default" onClick={() => location.reload()}>
              Reload
            </Button>
          </Stack>
        ) : (
          <Loader size={20} />
        )}
      </Center>
    );
  };
}
