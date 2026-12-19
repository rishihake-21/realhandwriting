import {
  LineAlignment,
  GlyphSample,
  GlyphType,
  HandwritingSpeed,
  SynthesizedGlyphToken,
  SynthesizedWordUnit,
} from '../types';

/**
 * Pure algorithmic engine for RealScribe Studio:
 * - Step 2A: Soft-Alpha Adaptive Background & Notebook-Line Suppression
 * - Step 2B: Horizontal Ink-Density Projection Histogram & Baseline Estimator
 * - Step 3B: JS Ink-Valley Refiner (±12px local vertical minimum snapping & top/bottom trim)
 * - Module 4: 3-Tier Hierarchical N-Gram & Multi-Sample Synthesis Engine
 * - Module 5: 1D Perlin/Sine Baseline Drift & Deterministic Pseudo-Random Physics
 */

export interface SoftAlphaResult {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  dominantInkColor: [number, number, number];
}

/**
 * Step 2A: Soft-Alpha Ink Extraction
 * Uses an integral image (summed-area table) of luminance with local block window
 * to strip away uneven lighting, shadows, paper texture, and horizontal ruled notebook lines.
 * Converts paper pixels to 100% transparent (alpha = 0) and ink pixels to smooth
 * anti-aliased opacity (alpha = 0..255) while preserving true ink RGB color.
 */
export function extractSoftAlphaInk(
  srcRgba: Uint8ClampedArray,
  width: number,
  height: number,
  blockRadius = 18,
  contrastThreshold = 14
): SoftAlphaResult {
  const out = new Uint8ClampedArray(srcRgba.length);
  const lum = new Float32Array(width * height);

  for (let i = 0, p = 0; i < srcRgba.length; i += 4, p++) {
    const r = srcRgba[i];
    const g = srcRgba[i + 1];
    const b = srcRgba[i + 2];
    lum[p] = 0.299 * r + 0.587 * g + 0.114 * b;
  }

  // Build integral image of luminance for O(1) local mean background calculation
  const stride = width + 1;
  const integral = new Float64Array((width + 1) * (height + 1));

  for (let y = 1; y <= height; y++) {
    let rowSum = 0;
    for (let x = 1; x <= width; x++) {
      rowSum += lum[(y - 1) * width + (x - 1)];
      integral[y * stride + x] = integral[(y - 1) * stride + x] + rowSum;
    }
  }

  // Pre-detect faint horizontal ruled lines by scanning row-wide median darkness
  const rowRuleScore = new Float32Array(height);
  for (let y = 0; y < height; y++) {
    let blueGreyRuleCount = 0;
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const r = srcRgba[idx];
      const g = srcRgba[idx + 1];
      const b = srcRgba[idx + 2];
      const l = lum[y * width + x];
      // Notebook rules are typically light blue/cyan or faint grey spanning >55% of width
      if (l > 115 && l < 235 && b >= r - 10) {
        blueGreyRuleCount++;
      }
    }
    rowRuleScore[y] = blueGreyRuleCount / Math.max(1, width);
  }

  let inkRTotal = 0;
  let inkGTotal = 0;
  let inkBTotal = 0;
  let inkWeightTotal = 0;

  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - blockRadius);
    const y1 = Math.min(height - 1, y + blockRadius);
    const isLikelyRuledLineRow = rowRuleScore[y] > 0.62;

    for (let x = 0; x < width; x++) {
      const x0 = Math.max(0, x - blockRadius);
      const x1 = Math.min(width - 1, x + blockRadius);
      const area = (x1 - x0 + 1) * (y1 - y0 + 1);

      const sum =
        integral[(y1 + 1) * stride + (x1 + 1)] -
        integral[y0 * stride + (x1 + 1)] -
        integral[(y1 + 1) * stride + x0] +
        integral[y0 * stride + x0];

      const localBgLum = sum / area;
      const p = y * width + x;
      const idx = p * 4;

      const r = srcRgba[idx];
      const g = srcRgba[idx + 1];
      const b = srcRgba[idx + 2];
      const srcAlpha = srcRgba[idx + 3];

      if (srcAlpha < 16) {
        out[idx + 3] = 0;
        continue;
      }

      const pixelLum = lum[p];
      const diff = localBgLum - pixelLum;

      // Suppress faint horizontal notebook lines unless the pixel is significantly darker (handwriting stroke crossing the rule)
      const effectiveThreshold = isLikelyRuledLineRow ? contrastThreshold + 22 : contrastThreshold;

      if (diff <= effectiveThreshold) {
        out[idx] = 0;
        out[idx + 1] = 0;
        out[idx + 2] = 0;
        out[idx + 3] = 0;
      } else {
        // Smooth S-curve anti-aliased alpha transition
        const maxRange = Math.max(25, localBgLum * 0.55);
        const norm = Math.min(1, (diff - effectiveThreshold) / maxRange);
        const smoothAlpha = Math.round(Math.pow(norm, 0.85) * 255);

        // Deepen ink RGB slightly so background paper bleed doesn't wash out edges
        const darkenFactor = 0.88;
        const ir = Math.max(0, Math.min(255, Math.round(r * darkenFactor)));
        const ig = Math.max(0, Math.min(255, Math.round(g * darkenFactor)));
        const ib = Math.max(0, Math.min(255, Math.round(b * darkenFactor)));

        out[idx] = ir;
        out[idx + 1] = ig;
        out[idx + 2] = ib;
        out[idx + 3] = smoothAlpha;

        if (smoothAlpha > 140) {
          inkRTotal += ir * smoothAlpha;
          inkGTotal += ig * smoothAlpha;
          inkBTotal += ib * smoothAlpha;
          inkWeightTotal += smoothAlpha;
        }
      }
    }
  }

  const dominantInkColor: [number, number, number] =
    inkWeightTotal > 0
      ? [
          Math.round(inkRTotal / inkWeightTotal),
          Math.round(inkGTotal / inkWeightTotal),
          Math.round(inkBTotal / inkWeightTotal),
        ]
      : [24, 43, 89]; // Classic ballpoint blue default

  return {
    rgba: out,
    width,
    height,
    dominantInkColor,
  };
}

export interface DetectedLineBand {
  yStart: number;
  yEnd: number;
  baselineY: number; // Relative to yStart (0 .. yEnd - yStart)
  peakDensity: number;
}

/**
 * Step 2B: Automatic Horizontal Line Slicer & Baseline Locator
 * Calculates the horizontal ink-density projection histogram across the Y-axis,
 * smooths it, splits into distinct horizontal text line strips, and computes
 * the primary writing baseline Y-coordinate (bottom edge of the dense x-height core zone).
 */
export function sliceHorizontalLinesFromAlpha(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  minLineHeight = 14
): DetectedLineBand[] {
  const rowDensity = new Float32Array(height);
  for (let y = 0; y < height; y++) {
    let sum = 0;
    for (let x = 0; x < width; x++) {
      const alpha = rgba[(y * width + x) * 4 + 3];
      if (alpha > 25) {
        sum += alpha / 255;
      }
    }
    rowDensity[y] = sum;
  }

  // Smooth histogram with a 5-tap moving window
  const smoothed = new Float32Array(height);
  for (let y = 0; y < height; y++) {
    let s = 0;
    let c = 0;
    for (let dy = -2; dy <= 2; dy++) {
      const ny = y + dy;
      if (ny >= 0 && ny < height) {
        s += rowDensity[ny];
        c++;
      }
    }
    smoothed[y] = s / c;
  }

  let maxDensity = 0;
  for (let y = 0; y < height; y++) {
    if (smoothed[y] > maxDensity) maxDensity = smoothed[y];
  }

  if (maxDensity <= 0.5) return [];

  const activeThreshold = Math.max(1.2, maxDensity * 0.045);
  const rawBands: Array<{ start: number; end: number }> = [];
  let inBand = false;
  let bandStart = 0;

  for (let y = 0; y < height; y++) {
    if (!inBand && smoothed[y] >= activeThreshold) {
      inBand = true;
      bandStart = y;
    } else if (inBand && smoothed[y] < activeThreshold) {
      inBand = false;
      if (y - bandStart >= minLineHeight) {
        rawBands.push({ start: bandStart, end: y });
      }
    }
  }
  if (inBand && height - bandStart >= minLineHeight) {
    rawBands.push({ start: bandStart, end: height - 1 });
  }

  const results: DetectedLineBand[] = [];
  const padY = 6;

  for (const b of rawBands) {
    const yStart = Math.max(0, b.start - padY);
    const yEnd = Math.min(height - 1, b.end + padY);
    const bandHeight = yEnd - yStart + 1;

    // Locate the peak ink density core (x-height zone) and find its lower inflection as the writing baseline
    let peakY = b.start;
    let peakVal = -1;
    for (let y = b.start; y <= b.end; y++) {
      if (smoothed[y] > peakVal) {
        peakVal = smoothed[y];
        peakY = y;
      }
    }

    // Walk downward from peakY until density drops below 48% of peakVal (bottom of main x-height body, above descender tips)
    let baselineAbsY = peakY;
    for (let y = peakY; y <= b.end; y++) {
      if (smoothed[y] >= peakVal * 0.48) {
        baselineAbsY = y;
      } else {
        break;
      }
    }

    const baselineY = Math.max(4, Math.min(bandHeight - 4, baselineAbsY - yStart));
    results.push({
      yStart,
      yEnd,
      baselineY,
      peakDensity: peakVal,
    });
  }

  return results;
}

export interface RefinedCropBox {
  xStart: number;
  xEnd: number;
  yStart: number;
  yEnd: number;
  width: number;
  height: number;
  baselineOffset: number; // Distance from yStart (top of trimmed crop) to the line's baselineY
}

/**
 * Step 3B: JS Ink-Valley Refiner
 * Given a 0..1000 normalized [xmin, xmax] interval on a line strip,
 * scans ±searchRadiusPx (±12px by default) around the target pixel X coordinates
 * to snap the cut to the local minimum vertical ink density (whitespace or thin join stroke).
 * Then trims empty top/bottom transparent padding while recording exact `baselineOffset`.
 */
export function refineCropWithInkValleys(
  lineRgba: Uint8ClampedArray,
  lineWidth: number,
  lineHeight: number,
  lineBaselineY: number,
  xminNorm: number,
  xmaxNorm: number,
  searchRadiusPx = 12
): RefinedCropBox | null {
  const rawXMin = Math.round((Math.max(0, Math.min(1000, xminNorm)) / 1000) * (lineWidth - 1));
  const rawXMax = Math.round((Math.max(0, Math.min(1000, xmaxNorm)) / 1000) * (lineWidth - 1));

  if (rawXMax <= rawXMin) return null;

  // Compute vertical column ink density across the line strip
  const colDensity = new Float32Array(lineWidth);
  for (let x = 0; x < lineWidth; x++) {
    let sum = 0;
    for (let y = 0; y < lineHeight; y++) {
      sum += lineRgba[(y * lineWidth + x) * 4 + 3];
    }
    colDensity[x] = sum;
  }

  const snapToLocalValley = (targetX: number): number => {
    const lo = Math.max(0, targetX - searchRadiusPx);
    const hi = Math.min(lineWidth - 1, targetX + searchRadiusPx);
    let bestX = targetX;
    let bestScore = Infinity;

    for (let x = lo; x <= hi; x++) {
      // Slight distance penalty so ties prefer the closest point to targetX
      const distPenalty = Math.abs(x - targetX) * 2.5;
      const score = colDensity[x] + distPenalty;
      if (score < bestScore) {
        bestScore = score;
        bestX = x;
      }
    }
    return bestX;
  };

  let snappedX0 = snapToLocalValley(rawXMin);
  let snappedX1 = snapToLocalValley(rawXMax);

  if (snappedX1 <= snappedX0 + 2) {
    snappedX0 = Math.max(0, rawXMin);
    snappedX1 = Math.min(lineWidth - 1, Math.max(rawXMin + 3, rawXMax));
  }

  // Trim any completely empty outer left/right columns inside [snappedX0, snappedX1]
  while (snappedX0 < snappedX1 && colDensity[snappedX0] < 15) {
    snappedX0++;
  }
  while (snappedX1 > snappedX0 && colDensity[snappedX1] < 15) {
    snappedX1--;
  }

  // Find tight top (yStart) and bottom (yEnd) bounding rows within [snappedX0, snappedX1]
  let yStart = lineHeight - 1;
  let yEnd = 0;
  let hasInk = false;

  for (let y = 0; y < lineHeight; y++) {
    for (let x = snappedX0; x <= snappedX1; x++) {
      const alpha = lineRgba[(y * lineWidth + x) * 4 + 3];
      if (alpha > 20) {
        hasInk = true;
        if (y < yStart) yStart = y;
        if (y > yEnd) yEnd = y;
      }
    }
  }

  if (!hasInk || yEnd < yStart) {
    return null;
  }

  // Add 1px breathing room without exceeding strip bounds
  yStart = Math.max(0, yStart - 1);
  yEnd = Math.min(lineHeight - 1, yEnd + 1);
  snappedX0 = Math.max(0, snappedX0 - 1);
  snappedX1 = Math.min(lineWidth - 1, snappedX1 + 1);

  const width = snappedX1 - snappedX0 + 1;
  const height = yEnd - yStart + 1;
  const baselineOffset = lineBaselineY - yStart;

  return {
    xStart: snappedX0,
    xEnd: snappedX1,
    yStart,
    yEnd,
    width,
    height,
    baselineOffset,
  };
}

export const TARGET_LIGATURES = new Set([
  'th', 'he', 'in', 'er', 'an', 're', 'on', 'at', 'en', 'nd',
  'es', 'or', 'te', 'of', 'ed', 'is', 'it', 'al', 'ar', 'st',
  'to', 'nt', 'ng', 'ha', 'ou', 'le', 've', 'co', 'me', 'de',
  'ea', 'ch', 'll', 'be', 'oo', 'ee', 'ing', 'the', 'and', 'ion',
  'ent', 'for', 'her', 'ter', 'tha', 'ere', 'all',
]);

export function getCharWidthWeight(ch: string): number {
  if ("ilj.,!':;|()".includes(ch)) return 0.55;
  if ('rtfI1-"'.includes(ch)) return 0.72;
  if ('mwMW@'.includes(ch)) return 1.48;
  if (/^[A-Z]$/.test(ch)) return 1.22;
  return 1.0;
}

/**
 * Forced alignment of a known transcript onto the alpha channel of a line strip.
 * - Projects vertical ink density col[x] = Σ_y α(x,y)/255 and trims to ink extent (INK_MIN = 0.6).
 * - Ranks maximal below-threshold gaps to select the N-1 longest gaps as word boundaries
 *   (falling back to width-weighted proportional split when words are joined).
 * - Uses a Viterbi dynamic programming pass with proportional character weights w_c
 *   and ordered constraint x_i >= x_{i-1} + 2 to find globally optimal letter cuts.
 * - Emits unioned consecutive letter spans matching TARGET_LIGATURES.
 * - Normalizes coordinates to the 0..1000 scale.
 */
export function alignTranscriptionToInk(
  lineRgba: Uint8ClampedArray,
  lineWidth: number,
  lineHeight: number,
  transcription: string
): LineAlignment {
  const cleanLine = transcription.trim();
  const rawWords = cleanLine.split(/\s+/).filter(Boolean);
  if (!cleanLine || rawWords.length === 0 || lineWidth <= 4) {
    return { line_transcription: cleanLine, words: [], segments: [] };
  }

  const INK_MIN = 0.6;
  const col = new Float32Array(lineWidth);
  for (let x = 0; x < lineWidth; x++) {
    let s = 0;
    for (let y = 0; y < lineHeight; y++) {
      s += lineRgba[(y * lineWidth + x) * 4 + 3] / 255;
    }
    col[x] = s;
  }

  let inkStart = 0;
  while (inkStart < lineWidth - 1 && col[inkStart] < INK_MIN) {
    inkStart++;
  }
  let inkEnd = lineWidth - 1;
  while (inkEnd > inkStart && col[inkEnd] < INK_MIN) {
    inkEnd--;
  }

  if (inkEnd <= inkStart + 4) {
    inkStart = 0;
    inkEnd = lineWidth - 1;
  }

  // Find maximal interior runs of columns below INK_MIN inside [inkStart, inkEnd]
  const gaps: Array<{ start: number; end: number; len: number }> = [];
  let inGap = false;
  let gapStart = inkStart;

  for (let x = inkStart; x <= inkEnd; x++) {
    if (col[x] < INK_MIN) {
      if (!inGap) {
        inGap = true;
        gapStart = x;
      }
    } else if (inGap) {
      inGap = false;
      const gapEnd = x - 1;
      if (gapStart > inkStart && gapEnd < inkEnd) {
        gaps.push({ start: gapStart, end: gapEnd, len: gapEnd - gapStart + 1 });
      }
    }
  }

  const N = rawWords.length;
  const wordSpansPx: Array<{ a: number; b: number }> = [];

  if (N === 1) {
    wordSpansPx.push({ a: inkStart, b: inkEnd });
  } else if (gaps.length >= N - 1) {
    // Pick the N-1 longest gaps by rank, then sort them left-to-right
    const chosenGaps = [...gaps]
      .sort((g1, g2) => g2.len - g1.len)
      .slice(0, N - 1)
      .sort((g1, g2) => g1.start - g2.start);

    let curA = inkStart;
    for (let i = 0; i < N - 1; i++) {
      const g = chosenGaps[i];
      let a = curA;
      let b = Math.max(a + 2, g.start - 1);
      while (a < b && col[a] < INK_MIN * 0.25) a++;
      while (b > a && col[b] < INK_MIN * 0.25) b--;
      wordSpansPx.push({ a, b });
      curA = Math.min(inkEnd, g.end + 1);
    }
    let lastA = curA;
    let lastB = inkEnd;
    while (lastA < lastB && col[lastA] < INK_MIN * 0.25) lastA++;
    while (lastB > lastA && col[lastB] < INK_MIN * 0.25) lastB--;
    wordSpansPx.push({ a: lastA, b: lastB });
  } else {
    // Fallback when fewer than N-1 gaps exist: width-weighted proportional split
    const wordWeights = rawWords.map((w) =>
      w.split('').reduce((acc, c) => acc + getCharWidthWeight(c), 0)
    );
    const spacerWeight = 0.8;
    const totalW =
      wordWeights.reduce((a, b) => a + b, 0) + spacerWeight * Math.max(0, N - 1);
    const totalSpan = Math.max(N * 4, inkEnd - inkStart);

    let accW = 0;
    for (let i = 0; i < N; i++) {
      const a = Math.round(inkStart + (accW / totalW) * totalSpan);
      accW += wordWeights[i];
      const b = Math.max(a + 2, Math.round(inkStart + (accW / totalW) * totalSpan));
      wordSpansPx.push({
        a: Math.max(0, Math.min(lineWidth - 2, a)),
        b: Math.max(1, Math.min(lineWidth - 1, b)),
      });
      accW += spacerWeight;
    }
  }

  const toNorm = (xPx: number): number =>
    Math.max(0, Math.min(1000, Math.round((xPx / Math.max(1, lineWidth - 1)) * 1000)));

  const wordsOut: LineAlignment['words'] = [];
  const segmentsOut: LineAlignment['segments'] = [];

  for (let wIdx = 0; wIdx < N; wIdx++) {
    const token = rawWords[wIdx];
    const { a, b } = wordSpansPx[wIdx];
    // A stray dot or a missed word space can leave an OCR token with
    // too little ink for distinct cuts. Never reuse one sliver for many letters.
    if (token.length > 1 && b - a < token.length * 2) continue;
    const span = b - a;

    const strippedWord = token.replace(/^[^a-zA-Z0-9]+|[^a-zA-Z0-9]+$/g, '');
    if (strippedWord.length >= 2 && strippedWord === token) {
      wordsOut.push({
        text: strippedWord,
        xmin: toNorm(a),
        xmax: toNorm(b),
      });
    }

    const nChars = token.length;
    if (nChars === 1) {
      const ch = token[0];
      const isPunct = /^[^a-zA-Z0-9]$/.test(ch);
      segmentsOut.push({
        text: ch,
        type: isPunct ? 'punctuation' : 'letter',
        xmin: toNorm(a),
        xmax: toNorm(b),
      });
      continue;
    }

    // Viterbi forced alignment for the nChars-1 internal cuts inside [a, b]
    const charWeights = token.split('').map(getCharWidthWeight);
    const totalCharWeight = charWeights.reduce((s, v) => s + v, 0);
    const avgCharWidth = Math.max(2, span / nChars);
    const R = Math.max(3, Math.round(0.5 * avgCharWidth));

    let maxColInWord = 1e-3;
    for (let x = a; x <= b; x++) {
      if (col[x] > maxColInWord) maxColInWord = col[x];
    }

    const numCuts = nChars - 1;
    const expectedCuts: number[] = [];
    let cumW = 0;
    for (let i = 0; i < numCuts; i++) {
      cumW += charWeights[i];
      const t_i = Math.round(a + (span * cumW) / totalCharWeight);
      expectedCuts.push(t_i);
    }

    const candidatesPerCut: number[][] = [];
    for (let i = 0; i < numCuts; i++) {
      const t_i = expectedCuts[i];
      const minAllowed = a + (i + 1) * 2;
      const maxAllowed = b - (numCuts - i) * 2;
      const lo = Math.max(minAllowed, t_i - R);
      const hi = Math.min(maxAllowed, t_i + R);
      const cands: number[] = [];
      if (lo <= hi) {
        for (let x = lo; x <= hi; x++) cands.push(x);
      } else {
        cands.push(Math.max(a + 1, Math.min(b - 1, t_i)));
      }
      candidatesPerCut.push(cands);
    }

    const dp: Float64Array[] = [];
    const backptr: Int32Array[] = [];

    for (let i = 0; i < numCuts; i++) {
      const cands = candidatesPerCut[i];
      const t_i = expectedCuts[i];
      const costs = new Float64Array(cands.length);
      const ptrs = new Int32Array(cands.length).fill(-1);

      for (let j = 0; j < cands.length; j++) {
        const x_i = cands[j];
        const dev = (x_i - t_i) / avgCharWidth;
        const unaryCost = col[x_i] / maxColInWord + 0.5 * (dev * dev);

        if (i === 0) {
          costs[j] = unaryCost;
        } else {
          const prevCands = candidatesPerCut[i - 1];
          const prevCosts = dp[i - 1];
          let bestPrev = Infinity;
          let bestIdx = -1;
          for (let k = 0; k < prevCands.length; k++) {
            if (x_i >= prevCands[k] + 2) {
              if (prevCosts[k] < bestPrev) {
                bestPrev = prevCosts[k];
                bestIdx = k;
              }
            }
          }
          // Fallback if window constraints were tight
          if (bestIdx === -1) {
            for (let k = 0; k < prevCands.length; k++) {
              if (x_i > prevCands[k] && prevCosts[k] < bestPrev) {
                bestPrev = prevCosts[k];
                bestIdx = k;
              }
            }
          }
          costs[j] = (bestIdx !== -1 ? bestPrev : 1000) + unaryCost;
          ptrs[j] = bestIdx !== -1 ? bestIdx : 0;
        }
      }

      dp.push(costs);
      backptr.push(ptrs);
    }

    // Backtrack globally optimal cut sequence
    const optimalCuts = new Array<number>(numCuts);
    const lastCosts = dp[numCuts - 1];
    let bestLastIdx = 0;
    let bestLastVal = Infinity;
    for (let j = 0; j < lastCosts.length; j++) {
      if (lastCosts[j] < bestLastVal) {
        bestLastVal = lastCosts[j];
        bestLastIdx = j;
      }
    }

    let curIdx = bestLastIdx;
    for (let i = numCuts - 1; i >= 0; i--) {
      optimalCuts[i] = candidatesPerCut[i][curIdx];
      curIdx = backptr[i][curIdx];
      if (curIdx < 0) curIdx = 0;
    }

    // Build per-character intervals [charStart_i, charEnd_i]
    const charSpans: Array<{ x0: number; x1: number }> = [];
    for (let i = 0; i < nChars; i++) {
      const x0 = i === 0 ? a : optimalCuts[i - 1];
      const x1 = i === nChars - 1 ? b : optimalCuts[i];
      charSpans.push({ x0, x1: Math.max(x0 + 1, x1) });

      const ch = token[i];
      const isPunct = /^[^a-zA-Z0-9]$/.test(ch);
      segmentsOut.push({
        text: ch,
        type: isPunct ? 'punctuation' : 'letter',
        xmin: toNorm(x0),
        xmax: toNorm(Math.max(x0 + 1, x1)),
      });
    }

    // Ligatures: union of consecutive letter spans filtered through TARGET_LIGATURES
    for (const n of [3, 2]) {
      for (let i = 0; i + n <= nChars; i++) {
        const sub = token.slice(i, i + n);
        if (TARGET_LIGATURES.has(sub.toLowerCase()) && /^[a-zA-Z]+$/.test(sub)) {
          const lx0 = charSpans[i].x0;
          const lx1 = charSpans[i + n - 1].x1;
          segmentsOut.push({
            text: sub,
            type: 'ligature',
            xmin: toNorm(lx0),
            xmax: toNorm(lx1),
          });
        }
      }
    }
  }

  return {
    line_transcription: cleanLine,
    words: wordsOut,
    segments: segmentsOut,
  };
}

/**
 * Deterministic PRNG (Mulberry32) for repeatable physics layout & multi-sample selection
 */
export function createSeededRng(seed: number): () => number {
  let a = seed >>> 0;
  return function () {
    let t = (a += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 1D Coherent Perlin/Harmonic Wave for organic baseline drift across a page line
 */
export function computeOrganicBaselineWave(
  xPx: number,
  lineIndex: number,
  amplitudePx: number,
  frequency = 0.0045,
  seed = 101
): number {
  if (amplitudePx <= 0) return 0;
  const phase1 = (lineIndex * 1.73 + seed * 0.37) % (Math.PI * 2);
  const phase2 = (lineIndex * 3.11 + seed * 0.83) % (Math.PI * 2);
  const primary = Math.sin(xPx * frequency + phase1) * 0.65;
  const harmonic = Math.sin(xPx * frequency * 2.37 + phase2) * 0.35;
  return (primary + harmonic) * amplitudePx;
}

/**
 * Module 4: 3-Tier Hierarchical N-Gram & Multi-Sample Synthesis Engine
 * Given an input word and a lookup callback from the GlyphVaultDB,
 * synthesizes the word using:
 * - Tier 1: Exact Whole Word Match (picking a random variation, never repeating the exact same sample ID consecutively)
 * - Tier 2: Greedy Connected Ligature / N-Gram Match (3-letter then 2-letter extracted ligatures from left to right, e.g., "thinking" -> ["th"] + ["in"] + ["k"] + ["ing"])
 * - Tier 3: Multi-Sample Single Character Match (never picking the same sample variation consecutively for repeated letters like "banana")
 * - Live Fallback: Flags missing characters so the renderer can draw an organic stroke-warped fallback.
 */
export interface SynthesisLookupProvider {
  getSamples(style: HandwritingSpeed, text: string, type?: GlyphType): GlyphSample[];
}

export interface WordSynthesisOptions {
  targetSpeed: HandwritingSpeed;
  fastKerningOverlapPx: number;
  microRotationMaxDeg: number;
  microScaleJitter: number;
  rng: () => number;
  lastUsedSampleByText: Map<string, string>;
  missingCharactersSet: Set<string>;
}

export function synthesizeWordHierarchical(
  word: string,
  provider: SynthesisLookupProvider,
  options: WordSynthesisOptions
): SynthesizedWordUnit {
  const {
    targetSpeed,
    fastKerningOverlapPx,
    microRotationMaxDeg,
    microScaleJitter,
    rng,
    lastUsedSampleByText,
    missingCharactersSet,
  } = options;

  const pickNonRepeatingSample = (samples: GlyphSample[], key: string): GlyphSample => {
    if (samples.length === 1) {
      lastUsedSampleByText.set(key, samples[0].id);
      return samples[0];
    }
    const lastId = lastUsedSampleByText.get(key);
    const candidates = lastId ? samples.filter((s) => s.id !== lastId) : samples;
    const pool = candidates.length > 0 ? candidates : samples;
    const chosen = pool[Math.floor(rng() * pool.length)];
    lastUsedSampleByText.set(key, chosen.id);
    return chosen;
  };

  const makeMicroTransforms = () => {
    const rot = (rng() * 2 - 1) * microRotationMaxDeg;
    const sx = 1 + (rng() * 2 - 1) * microScaleJitter;
    const sy = 1 + (rng() * 2 - 1) * microScaleJitter;
    const dy = (rng() * 2 - 1) * (targetSpeed === 'very_fast' ? 1.8 : targetSpeed === 'fast' ? 1.1 : 0.5);
    return { rot, sx, sy, dy };
  };

  const tokens: SynthesizedGlyphToken[] = [];

  // TIER 1: Exact Whole Word Match (for words of length >= 2)
  if (word.length >= 2) {
    const wordSamples = provider.getSamples(targetSpeed, word, 'word');
    if (wordSamples.length > 0) {
      const sample = pickNonRepeatingSample(wordSamples, `word:${word}`);
      const { rot, sx, sy, dy } = makeMicroTransforms();
      tokens.push({
        text: word,
        tier: 'tier1_word',
        sample,
        kerningOffset: 0,
        rotationDeg: rot * 0.6,
        scaleX: sx,
        scaleY: sy,
        verticalJitterPx: dy,
      });
      return {
        originalWord: word,
        tokens,
        totalWidth: Math.round(sample.width * sx),
      };
    }
  }

  // TIER 2 (Greedy 3-gram and 2-gram Ligature Match) + TIER 3 (Multi-Sample Single Character Match)
  let cursor = 0;
  let totalWidth = 0;

  const isConnectedSpeed = targetSpeed === 'fast' || targetSpeed === 'very_fast';
  const baseKerning = isConnectedSpeed ? fastKerningOverlapPx : 0;

  while (cursor < word.length) {
    let matchedLigatureSample: GlyphSample | null = null;
    let matchedLength = 0;

    // Try 3-character ligature first, then 2-character ligature
    for (const n of [3, 2]) {
      if (cursor + n <= word.length) {
        const sub = word.slice(cursor, cursor + n);
        if (/^[a-zA-Z]+$/.test(sub)) {
          const ligSamples = provider.getSamples(targetSpeed, sub, 'ligature');
          if (ligSamples.length > 0) {
            matchedLigatureSample = pickNonRepeatingSample(ligSamples, `lig:${sub}`);
            matchedLength = n;
            break;
          }
        }
      }
    }

    if (matchedLigatureSample && matchedLength > 0) {
      const subText = word.slice(cursor, cursor + matchedLength);
      const { rot, sx, sy, dy } = makeMicroTransforms();
      const kern = cursor === 0 ? 0 : baseKerning;
      tokens.push({
        text: subText,
        tier: 'tier2_ligature',
        sample: matchedLigatureSample,
        kerningOffset: kern,
        rotationDeg: rot,
        scaleX: sx,
        scaleY: sy,
        verticalJitterPx: dy,
      });
      totalWidth += Math.max(4, Math.round(matchedLigatureSample.width * sx) + kern);
      cursor += matchedLength;
      continue;
    }

    // Tier 3: Single character or punctuation match
    const ch = word[cursor];
    const isPunct = /^[^a-zA-Z0-9]$/.test(ch);
    let charSamples = provider.getSamples(targetSpeed, ch, isPunct ? 'punctuation' : 'letter');
    if (charSamples.length === 0) {
      // Also check unfiltered type in case punctuation was stored as letter or vice versa
      charSamples = provider.getSamples(targetSpeed, ch);
    }

    const { rot, sx, sy, dy } = makeMicroTransforms();
    const kern = cursor === 0 || isPunct ? 0 : baseKerning;

    if (charSamples.length > 0) {
      if (charSamples[0].source === 'starter') missingCharactersSet.add(ch);
      const sample = pickNonRepeatingSample(charSamples, `char:${ch}`);
      tokens.push({
        text: ch,
        tier: 'tier3_character',
        sample,
        kerningOffset: kern,
        rotationDeg: rot,
        scaleX: sx,
        scaleY: sy,
        verticalJitterPx: dy,
      });
      totalWidth += Math.max(3, Math.round(sample.width * sx) + kern);
    } else {
      // Live Procedural Fallback
      missingCharactersSet.add(ch);
      const estWidth = /[MWm@]/.test(ch) ? 24 : /[il.,!':;|]/.test(ch) ? 10 : 17;
      tokens.push({
        text: ch,
        tier: 'fallback_procedural',
        kerningOffset: kern,
        rotationDeg: rot,
        scaleX: sx,
        scaleY: sy,
        verticalJitterPx: dy,
      });
      totalWidth += Math.max(4, Math.round(estWidth * sx) + kern);
    }

    cursor += 1;
  }

  return {
    originalWord: word,
    tokens,
    totalWidth,
  };
}
