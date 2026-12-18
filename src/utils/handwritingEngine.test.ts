import test from 'node:test';
import assert from 'node:assert/strict';
import {
  alignTranscriptionToInk,
  extractSoftAlphaInk,
  sliceHorizontalLinesFromAlpha,
  refineCropWithInkValleys,
  synthesizeWordHierarchical,
  createSeededRng,
  computeOrganicBaselineWave,
  SynthesisLookupProvider,
} from './handwritingEngine';
import { GlyphSample, GlyphType, HandwritingSpeed } from '../types';
import { GlyphVaultDB } from '../db/GlyphVaultDB';

test('Module 2A: extractSoftAlphaInk strips bright paper background to transparent and keeps dark ink', () => {
  const width = 20;
  const height = 20;
  const src = new Uint8ClampedArray(width * height * 4);

  // Fill with warm cream paper (240, 238, 230, 255)
  for (let i = 0; i < src.length; i += 4) {
    src[i] = 240;
    src[i + 1] = 238;
    src[i + 2] = 230;
    src[i + 3] = 255;
  }

  // Draw a dark blue ink stroke in the center (x=8..11, y=8..11)
  for (let y = 8; y <= 11; y++) {
    for (let x = 8; x <= 11; x++) {
      const idx = (y * width + x) * 4;
      src[idx] = 20;
      src[idx + 1] = 45;
      src[idx + 2] = 130;
      src[idx + 3] = 255;
    }
  }

  const res = extractSoftAlphaInk(src, width, height, 6, 14);
  // Corner paper pixel should be 100% transparent
  assert.equal(res.rgba[3], 0);

  // Center ink pixel should have strong opacity (> 180)
  const centerIdx = (9 * width + 9) * 4;
  assert.ok(res.rgba[centerIdx + 3] > 180, `Expected high alpha for ink, got ${res.rgba[centerIdx + 3]}`);
  // Dominant ink color should have blue channel > red channel
  assert.ok(res.dominantInkColor[2] > res.dominantInkColor[0]);
});

test('Module 2B: sliceHorizontalLinesFromAlpha detects horizontal text strips and baselineY', () => {
  const width = 60;
  const height = 80;
  const rgba = new Uint8ClampedArray(width * height * 4);

  // Line 1 at y = 15..30, with dense core at y = 20..26
  for (let y = 18; y <= 28; y++) {
    for (let x = 10; x < 50; x++) {
      const idx = (y * width + x) * 4;
      rgba[idx + 3] = y >= 20 && y <= 25 ? 250 : 110;
    }
  }

  // Line 2 at y = 50..66
  for (let y = 50; y <= 66; y++) {
    for (let x = 10; x < 50; x++) {
      const idx = (y * width + x) * 4;
      rgba[idx + 3] = y >= 54 && y <= 60 ? 250 : 100;
    }
  }

  const bands = sliceHorizontalLinesFromAlpha(rgba, width, height, 8);
  assert.equal(bands.length, 2);
  assert.ok(bands[0].baselineY > 0 && bands[0].baselineY < bands[0].yEnd - bands[0].yStart);
  assert.ok(bands[1].yStart > bands[0].yEnd);
});

test('Module 3B: refineCropWithInkValleys snaps to local vertical minimum and computes accurate baselineOffset', () => {
  const lineWidth = 100;
  const lineHeight = 40;
  const lineBaselineY = 25;
  const rgba = new Uint8ClampedArray(lineWidth * lineHeight * 4);

  // Draw two characters: char 1 at x=15..32 (y=10..25), valley at x=33..36, char 2 with descender at x=37..55 (y=12..36)
  for (let y = 10; y <= 25; y++) {
    for (let x = 15; x <= 32; x++) {
      rgba[(y * lineWidth + x) * 4 + 3] = 255;
    }
  }
  for (let y = 12; y <= 36; y++) {
    for (let x = 37; x <= 55; x++) {
      rgba[(y * lineWidth + x) * 4 + 3] = 255;
    }
  }

  // Suppose Gemini gave slightly noisy bounds for char 2: xmin=310 (31px, inside char 1 edge), xmax=580 (58px)
  const refined = refineCropWithInkValleys(rgba, lineWidth, lineHeight, lineBaselineY, 310, 580, 8);
  assert.ok(refined !== null);
  // Left cut should have snapped into the empty valley around x=33..37 and trimmed to x=36..37
  assert.ok(refined.xStart >= 33 && refined.xStart <= 37, `Unexpected xStart: ${refined.xStart}`);
  // Since char 2 starts at y=12 (trimmed to yStart=11) and lineBaselineY=25, baselineOffset = 25 - 11 = 14
  assert.equal(refined.baselineOffset, lineBaselineY - refined.yStart);
  // And since char 2 has a descender down to y=36, its height (27) > baselineOffset (14)
  assert.ok(refined.height > refined.baselineOffset);
});

test('Issue 1 & 5: alignTranscriptionToInk separates words via gap ranking and places Viterbi-ordered character cuts + ligatures', () => {
  const lineWidth = 201;
  const lineHeight = 30;
  const rgba = new Uint8ClampedArray(lineWidth * lineHeight * 4);

  // Helper to paint ink blocks
  const paintColumns = (x0: number, x1: number, alpha = 255) => {
    for (let y = 8; y <= 22; y++) {
      for (let x = x0; x <= x1; x++) {
        rgba[(y * lineWidth + x) * 4 + 3] = alpha;
      }
    }
  };

  // Word 1: "in" at x=20..50 -> 'i' at 20..28, thin valley at 29..30, 'n' at 31..50
  paintColumns(20, 28, 255);
  paintColumns(29, 30, 30); // low ink valley between 'i' and 'n'
  paintColumns(31, 50, 255);

  // Large inter-word gap at x=51..89 (length 39)

  // Word 2: "the" at x=90..150 -> 't' at 90..104, valley at 105..106, 'h' at 107..126, valley at 127..128, 'e' at 129..150
  paintColumns(90, 104, 255);
  paintColumns(105, 106, 25);
  paintColumns(107, 126, 255);
  paintColumns(127, 128, 25);
  paintColumns(129, 150, 255);

  const aligned = alignTranscriptionToInk(rgba, lineWidth, lineHeight, 'in the');
  assert.equal(aligned.words.length, 2);
  assert.equal(aligned.words[0].text, 'in');
  assert.equal(aligned.words[1].text, 'the');

  // Verify word 1 ("in") is bounded around x=20..50 -> 100..250 on 0..1000 scale (since width-1 = 200, 1px = 5 norm units)
  assert.equal(aligned.words[0].xmin, 100);
  assert.equal(aligned.words[0].xmax, 250);

  // Verify word 2 ("the") is bounded around x=90..150 -> 450..750 on 0..1000 scale
  assert.equal(aligned.words[1].xmin, 450);
  assert.equal(aligned.words[1].xmax, 750);

  // Verify Viterbi cut inside "in" landed in the valley at x=29..30 (145..150 norm)
  const iSeg = aligned.segments.find((s) => s.text === 'i' && s.type === 'letter');
  const nSeg = aligned.segments.find((s) => s.text === 'n' && s.type === 'letter');
  assert.ok(iSeg && nSeg);
  assert.ok(iSeg.xmax >= 140 && iSeg.xmax <= 155, `Expected i.xmax in valley 145..150, got ${iSeg.xmax}`);
  assert.equal(iSeg.xmax, nSeg.xmin);

  // Verify union ligatures "in", "th", "he", "the" were emitted
  const ligTexts = aligned.segments.filter((s) => s.type === 'ligature').map((s) => s.text);
  assert.ok(ligTexts.includes('in'));
  assert.ok(ligTexts.includes('th'));
  assert.ok(ligTexts.includes('he'));
  assert.ok(ligTexts.includes('the'));
});

test('Issue 3: GlyphVaultDB retrieval policy prioritizes user samples and suppresses starter words/ligatures when user samples exist', async () => {
  const vault = new GlyphVaultDB();
  await vault.clearAll();

  // Add starter 'a', starter ligature 'th', and starter word 'the'
  await vault.addSamplesBatch([
    {
      id: 'starter_a',
      style: 'normal',
      type: 'letter',
      text: 'a',
      imageDataUrl: 'data:,',
      width: 14,
      height: 16,
      baselineOffset: 12,
      source: 'starter',
    },
    {
      id: 'starter_th',
      style: 'normal',
      type: 'ligature',
      text: 'th',
      imageDataUrl: 'data:,',
      width: 24,
      height: 22,
      baselineOffset: 18,
      source: 'starter',
    },
    {
      id: 'starter_the',
      style: 'normal',
      type: 'word',
      text: 'the',
      imageDataUrl: 'data:,',
      width: 36,
      height: 22,
      baselineOffset: 18,
      source: 'starter',
    },
  ]);

  // Before any user samples exist, starter ligature 'th' and word 'the' are returned
  assert.equal(vault.hasUserSamples(), false);
  assert.equal(vault.getSamplesWithFallbackSpeed('normal', 'th', 'ligature').length, 1);
  assert.equal(vault.getSamplesWithFallbackSpeed('normal', 'the', 'word').length, 1);

  // Now add a user sample for 'a' (even in 'fast' speed)
  await vault.addSample({
    id: 'user_a_fast',
    style: 'fast',
    type: 'letter',
    text: 'a',
    imageDataUrl: 'data:,',
    width: 15,
    height: 16,
    baselineOffset: 12,
    source: 'user',
  });

  assert.equal(vault.hasUserSamples(), true);

  // 1. Lookup for 'a' in 'normal' speed must return user_a_fast (via speed fallback) and NOT starter_a
  const aMatches = vault.getSamplesWithFallbackSpeed('normal', 'a', 'letter');
  assert.equal(aMatches.length, 1);
  assert.equal(aMatches[0].id, 'user_a_fast');

  // 2. Lookup for ligature 'th' or word 'the' must return [] so font ligatures are never spliced into user letters
  assert.equal(vault.getSamplesWithFallbackSpeed('normal', 'th', 'ligature').length, 0);
  assert.equal(vault.getSamplesWithFallbackSpeed('normal', 'the', 'word').length, 0);
});

test('Module 4: synthesizeWordHierarchical prioritizes Tier 1 Whole Word, Tier 2 Ligatures, Tier 3 Multi-Sample without consecutive duplicates', () => {
  const mockSamples: GlyphSample[] = [
    // Ligatures for "thinking": "th", "in", "ing"
    { id: 'lig_th_1', style: 'fast', type: 'ligature', text: 'th', imageDataUrl: 'data:,', width: 28, height: 24, baselineOffset: 18, createdAt: 1 },
    { id: 'lig_in_1', style: 'fast', type: 'ligature', text: 'in', imageDataUrl: 'data:,', width: 22, height: 18, baselineOffset: 14, createdAt: 2 },
    { id: 'lig_ing_1', style: 'fast', type: 'ligature', text: 'ing', imageDataUrl: 'data:,', width: 38, height: 28, baselineOffset: 15, createdAt: 3 },
    // Single letter 'k'
    { id: 'let_k_1', style: 'fast', type: 'letter', text: 'k', imageDataUrl: 'data:,', width: 15, height: 24, baselineOffset: 18, createdAt: 4 },
    // Multiple samples for 'a' and 'n' to test "banana" non-repeating variations
    { id: 'let_b_1', style: 'fast', type: 'letter', text: 'b', imageDataUrl: 'data:,', width: 15, height: 24, baselineOffset: 18, createdAt: 5 },
    { id: 'let_a_1', style: 'fast', type: 'letter', text: 'a', imageDataUrl: 'data:,', width: 14, height: 16, baselineOffset: 14, createdAt: 6 },
    { id: 'let_a_2', style: 'fast', type: 'letter', text: 'a', imageDataUrl: 'data:,', width: 15, height: 16, baselineOffset: 14, createdAt: 7 },
    { id: 'let_n_1', style: 'fast', type: 'letter', text: 'n', imageDataUrl: 'data:,', width: 15, height: 16, baselineOffset: 14, createdAt: 8 },
    { id: 'let_n_2', style: 'fast', type: 'letter', text: 'n', imageDataUrl: 'data:,', width: 16, height: 16, baselineOffset: 14, createdAt: 9 },
  ];

  const provider: SynthesisLookupProvider = {
    getSamples(style: HandwritingSpeed, text: string, type?: GlyphType) {
      return mockSamples.filter((s) => s.style === style && s.text === text && (!type || s.type === type));
    },
  };

  // Test 1: "thinking" decomposes into ["th", "in", "k", "ing"]
  const unitThinking = synthesizeWordHierarchical('thinking', provider, {
    targetSpeed: 'fast',
    fastKerningOverlapPx: -3,
    microRotationMaxDeg: 2.0,
    microScaleJitter: 0.04,
    rng: createSeededRng(42),
    lastUsedSampleByText: new Map(),
    missingCharactersSet: new Set(),
  });

  assert.deepEqual(
    unitThinking.tokens.map((t) => t.text),
    ['th', 'in', 'k', 'ing']
  );
  assert.equal(unitThinking.tokens[0].tier, 'tier2_ligature');
  assert.equal(unitThinking.tokens[2].tier, 'tier3_character');
  assert.equal(unitThinking.tokens[3].tier, 'tier2_ligature');

  // Test 2: "banana" picks non-repeating consecutive samples for 'a' and 'n'
  const unitBanana = synthesizeWordHierarchical('banana', provider, {
    targetSpeed: 'fast',
    fastKerningOverlapPx: -2,
    microRotationMaxDeg: 1.5,
    microScaleJitter: 0.03,
    rng: createSeededRng(99),
    lastUsedSampleByText: new Map(),
    missingCharactersSet: new Set(),
  });

  const aTokens = unitBanana.tokens.filter((t) => t.text === 'a');
  assert.equal(aTokens.length, 3);
  assert.notEqual(aTokens[0].sample?.id, aTokens[1].sample?.id);
  assert.notEqual(aTokens[1].sample?.id, aTokens[2].sample?.id);
});

test('Module 5: computeOrganicBaselineWave generates smooth non-zero vertical drift', () => {
  const w0 = computeOrganicBaselineWave(0, 0, 4.0);
  const w1 = computeOrganicBaselineWave(180, 0, 4.0);
  const w2 = computeOrganicBaselineWave(360, 0, 4.0);
  assert.notEqual(w0, w1);
  assert.notEqual(w1, w2);
  assert.ok(Math.abs(w1) <= 4.0);
});
