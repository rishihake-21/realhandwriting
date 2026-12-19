import assert from 'node:assert/strict';
import test from 'node:test';
import { estimateSlope, textRegions } from './ocr';

test('OCR regions are ordered, clipped to the page and separated between rows', () => {
  const region = (left: number, top: number) => ({
    frame: { left, top, width: 90, height: 40 }, score: 0.95, text: ' ink ',
  });
  const boxes = textRegions([region(0, 28), region(120, -4), region(-5, 0), region(300, 10)], 200, 60);
  assert.equal(boxes.length, 3);
  assert.deepEqual(boxes.map(b => [b.left, b.top, b.right, b.bottom]), [
    [120, 0, 200, 36], [0, 0, 85, 34], [0, 34, 90, 60],
  ]);
});

test('slight page skew can be measured without tilting a blank or level page', () => {
  const pixels = new Uint8ClampedArray(800 * 200 * 4);
  assert.equal(estimateSlope(pixels, 800, 200), 0);
  for (const slope of [0, 0.04, -0.025]) {
    pixels.fill(0);
    for (let x = 0; x < 800; x++) {
      for (let y = 40; y < 160; y += 35) {
        pixels[((y + Math.round(slope * x)) * 800 + x) * 4 + 3] = 255;
      }
    }
    assert.ok(Math.abs(estimateSlope(pixels, 800, 200) - slope) < 0.005);
  }
});
