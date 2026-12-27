// @vitest-environment happy-dom
import assert from 'node:assert/strict';
import { it } from 'vitest';

it('says an element by its HTML when a comparison fails, in little memory (setup.ts)', () => {
  assert.notEqual(assert.equal, assert.strictEqual, 'setup.ts is not loaded'); // first: without it the rest takes 3 GB
  const el = document.createElement('p');
  const before = process.resourceUsage().maxRSS;
  assert.throws(() => assert.equal(el, null), /'<p><\/p>'/);
  assert.throws(() => assert.equal(el, el.cloneNode()), { actual: '<p></p>', expected: '<p></p>' });
  assert.throws(() => assert.deepEqual([1, [el]], [1, [null]]), /'<p><\/p>'/);
  assert.throws(() => assert.deepEqual({ a: { el } }, { a: { el: null } }), /el: '<p><\/p>'/);
  assert.ok(process.resourceUsage().maxRSS - before < 100_000, 'under 100 MB more');
});
