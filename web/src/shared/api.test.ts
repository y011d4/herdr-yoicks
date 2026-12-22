// @vitest-environment happy-dom
// loadToken: the token comes in by the connect link and leaves the address at once.

import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import { loadToken } from './api.ts';

const address = (): string => location.pathname + location.search + location.hash;

describe('loadToken', () => {
  it("keeps the connect link's #token= and takes it out of the address", () => {
    history.replaceState(null, '', '/#token=abc');
    assert.equal(loadToken(), 'abc');
    assert.equal(localStorage.getItem('herdr_token'), 'abc');
    assert.equal(address(), '/');
  });

  it('trims what the link carries, as the token screen does', () => {
    history.replaceState(null, '', '/#token=abc%20');
    assert.equal(loadToken(), 'abc');
  });

  it("still reads an older link's ?token=, the rest of the address left as it was", () => {
    history.replaceState(null, '', '/?token=old&x=1#/desk/a');
    assert.equal(loadToken(), 'old');
    assert.equal(address(), '/?x=1#/desk/a');
  });

  it('reads a route as no token: the stored one, the route left as it was', () => {
    localStorage.setItem('herdr_token', 'old');
    history.replaceState(null, '', '/#/desk/a');
    assert.equal(loadToken(), 'old');
    assert.equal(address(), '/#/desk/a');
  });
});
