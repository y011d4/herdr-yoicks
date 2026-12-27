// Node's assert, failing, spells out both sides and keeps memory for the square of their lines: an element (happy-dom's
// leads to its whole page, over a million lines) took all the PC had. Here a failure says an element's own HTML instead,
// in arrays and plain objects too; not in a Map, a NodeList, an event or another class's object.
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';

const brief = (v: unknown): unknown => {
  if (Array.isArray(v)) return v.map(brief);
  if ((v as Node | null)?.nodeType) return ((v as Element).outerHTML ?? (v as Node).nodeName).slice(0, 500);
  if (!v || Object.getPrototypeOf(v) !== Object.prototype) return v;
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, brief(x)]));
};
const guard = (same: (a: unknown, b: unknown) => boolean, operator: string) =>
  function check(a: unknown, b: unknown, message?: string | Error) {
    if (same(a, b)) return;
    if (message instanceof Error) throw message;
    throw new assert.AssertionError({ actual: brief(a), expected: brief(b), message, operator, stackStartFn: check });
  };
Object.assign(assert, {
  equal: guard(Object.is, 'strictEqual'),
  deepEqual: guard(isDeepStrictEqual, 'deepStrictEqual'),
});
