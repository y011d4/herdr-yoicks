import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import { fitImages, fitSize, type ImageAttachment, MAX_IMAGE_BYTES } from './image.ts';

const of = (bytes: number): ImageAttachment => ({ mediaType: 'image/jpeg', data: 'A'.repeat((bytes / 3) * 4) });

describe('fitSize', () => {
  it.each([
    ['a phone photo to about 1.15 megapixels', 4032, 3024, { w: 1238, h: 929 }],
    ['a long strip to 1568 px on its long side', 3000, 300, { w: 1568, h: 157 }],
    ['a small image not at all', 800, 600, { w: 800, h: 600 }],
    ['a line to at least a pixel across', 100000, 1, { w: 1568, h: 1 }],
  ])('scales %s', (_, w, h, want) => assert.deepEqual(fitSize(w, h), want));
});

describe('fitImages', () => {
  it('keeps to 4 images', () =>
    assert.equal(
      fitImages(
        [],
        Array.from({ length: 5 }, () => of(3)),
      ).length,
      4,
    ));

  it('keeps to 1 MiB in all, in order, leaving out one too big', () => {
    const half = of(MAX_IMAGE_BYTES / 2 - 1),
      small = of(3);
    assert.deepEqual(fitImages([half], [of(MAX_IMAGE_BYTES), half, small]), [half, half, small]);
  });
});
