import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'vitest';
import { parsePrompt, promptIdentity } from './prompt.ts';

// The Go bridge's parsePrompt and promptIdentity are tested against testdata/vectors/prompt.json (written
// by tools/vectors/prompt.ts); this keeps the web copy producing it, so changing either
// side alone fails a test. Regenerate the file after an intended change here.
const vectors = JSON.parse(
  readFileSync(new URL('../../../testdata/vectors/prompt.json', import.meta.url), 'utf8'),
) as Array<{ name: string; input: string; want: unknown; id: string }>;

describe('parsePrompt and promptIdentity produce testdata/vectors/prompt.json', () => {
  it('has vectors', () => assert.ok(vectors.length > 0));
  it.each(vectors)('$name', (v) => {
    assert.deepEqual(parsePrompt(v.input), v.want);
    assert.equal(promptIdentity(v.input), v.id);
  });
});
