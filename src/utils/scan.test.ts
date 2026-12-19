import assert from 'node:assert/strict';
import test from 'node:test';
import { calibration } from './calibration';
import { isolateInk } from './scan';
import { alignTranscriptionToInk } from './handwritingEngine';

test('all six reference pages have valid cuts and together cover lowercase a-z', () => {
  const chars = new Set<string>();
  const pages = Object.values(calibration).flat();
  assert.equal(pages.length, 6);
  for (const [hash, registered] of Object.entries(calibration)) {
    assert.match(hash, /^[0-9a-f]{64}$/);
    for (const page of registered) {
      assert.ok(page.regions.length);
      for (const [y, word, ...cuts] of page.regions) {
        assert.ok(y > 0 && y < page.width * 1.42);
        assert.ok(cuts.length === 2 || cuts.length === word.length + 1, word);
        assert.ok(cuts.every((x, i) => x >= 0 && x <= page.width && (!i || x > cuts[i-1])), word);
        if (cuts.length === word.length + 1) for (const ch of word) chars.add(ch);
      }
    }
  }
  for (const ch of 'abcdefghijklmnopqrstuvwxyz') assert.ok(chars.has(ch), ch);
});

test('blue ink survives grey ruling, red margins and cream paper', () => {
  const pixels = new Uint8ClampedArray(40 * 4);
  for (let i = 0; i < 40; i++) pixels.set([22, 44, 100, 255], i * 4);
  pixels.set([99, 99, 99, 255, 145, 50, 60, 255, 255, 250, 240, 255, 130, 159, 185, 255]);
  const { rgba } = isolateInk(pixels, 8, 5);
  assert.deepEqual([rgba[3], rgba[7], rgba[11]], [0, 0, 0]);
  assert.ok(rgba[15] > 0 && rgba[15] < rgba[19]);
  assert.equal(rgba[19], 255);
});

test('monochrome scans fall back to local contrast', () => {
  const pixels = new Uint8ClampedArray(20 * 20 * 4).fill(255);
  pixels.set([35, 35, 35, 255], 160);
  const { rgba } = isolateInk(pixels, 20, 20);
  assert.equal(rgba[163], 255);
  assert.equal(rgba[3], 0);
});

test('punctuation cannot contaminate a whole-word sample', () => {
  const pixels = new Uint8ClampedArray(40 * 10 * 4).fill(255);
  const result = alignTranscriptionToInk(pixels, 40, 10, 'ink.');
  assert.equal(result.words.length, 0);
  assert.ok(result.segments.some(s => s.text === '.' && s.type === 'punctuation'));
});

test('a tiny ink fragment cannot supply overlapping copies of an OCR token', () => {
  const pixels = new Uint8ClampedArray(80 * 20 * 4);
  for (let x = 0; x < 80; x++) {
    if (x < 3 || x > 35) pixels[x * 4 + 3] = 255;
  }
  const result = alignTranscriptionToInk(pixels, 80, 20, 'letter ink');
  assert.deepEqual(result.words.map(w => w.text), ['ink']);
  assert.ok(!result.segments.some(s => s.text === 't'));
});
