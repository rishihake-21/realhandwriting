import {
  GeminiLineExtractionResult,
  GlyphSample,
  GlyphType,
  HandwritingSpeed,
  SlicedLineStrip,
  UploadedHandwritingSheet,
} from '../types';
import {
  alignTranscriptionToInk,
  extractSoftAlphaInk,
  refineCropWithInkValleys,
  sliceHorizontalLinesFromAlpha,
} from './handwritingEngine';

/**
 * Loads an image DataURL into an HTMLImageElement
 */
export function loadImageElement(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = (e) => reject(e);
    img.src = dataUrl;
  });
}

/**
 * Step 2C: Visual Ruler Overlay for Precision Gemini Slicing
 * Creates a ruler-annotated image strip (white backdrop for high contrast, blue baseline indicator,
 * and a clear red tick-mark ruler along the top edge labeled from 0 to 1000 every 25/50 units with
 * faint vertical guide ticks).
 * Meanwhile, the actual glyph cropping is always performed on the clean un-annotated transparent ink canvas!
 */
export function renderRulerAnnotatedLineStrip(
  cleanLineCanvas: HTMLCanvasElement,
  baselineY: number
): string {
  const rulerHeaderHeight = 28;
  const w = cleanLineCanvas.width;
  const h = cleanLineCanvas.height + rulerHeaderHeight;

  const outCanvas = document.createElement('canvas');
  outCanvas.width = w;
  outCanvas.height = h;
  const ctx = outCanvas.getContext('2d')!;

  // High-contrast warm ivory backdrop so Gemini reads dark ink + red ruler effortlessly
  ctx.fillStyle = '#fcfbf7';
  ctx.fillRect(0, 0, w, h);

  // Subtle horizontal baseline reference line in soft cyan
  const absBaselineY = rulerHeaderHeight + baselineY;
  ctx.strokeStyle = 'rgba(14, 165, 233, 0.35)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, absBaselineY);
  ctx.lineTo(w, absBaselineY);
  ctx.stroke();

  // Draw the clean extracted handwriting ink strip below the ruler header
  ctx.drawImage(cleanLineCanvas, 0, rulerHeaderHeight);

  // Top Ruler Bar Background
  ctx.fillStyle = '#fff1f2';
  ctx.fillRect(0, 0, w, rulerHeaderHeight);
  ctx.strokeStyle = '#e11d48';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(0, rulerHeaderHeight);
  ctx.lineTo(w, rulerHeaderHeight);
  ctx.stroke();

  // Draw tick marks from 0 to 1000 every 25 units, labels every 50 units
  ctx.font = 'bold 10px "JetBrains Mono", monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';

  for (let unit = 0; unit <= 1000; unit += 25) {
    const x = Math.round((unit / 1000) * (w - 1));
    const isMajor50 = unit % 50 === 0;
    const isMajor100 = unit % 100 === 0;

    // Vertical faint guide line down through the handwriting strip
    ctx.strokeStyle = isMajor100
      ? 'rgba(225, 29, 72, 0.24)'
      : isMajor50
      ? 'rgba(225, 29, 72, 0.14)'
      : 'rgba(225, 29, 72, 0.07)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, rulerHeaderHeight);
    ctx.lineTo(x, h);
    ctx.stroke();

    // Top red ruler tick mark
    ctx.strokeStyle = '#e11d48';
    ctx.lineWidth = isMajor50 ? 1.5 : 1;
    const tickLen = isMajor100 ? 10 : isMajor50 ? 7 : 4;
    ctx.beginPath();
    ctx.moveTo(x, rulerHeaderHeight - tickLen);
    ctx.lineTo(x, rulerHeaderHeight);
    ctx.stroke();

    if (isMajor50) {
      ctx.fillStyle = isMajor100 ? '#be123c' : '#e11d48';
      const clampedX = Math.max(14, Math.min(w - 14, x));
      ctx.fillText(String(unit), clampedX, 3);
    }
  }

  return outCanvas.toDataURL('image/png');
}

/**
 * Full Module 2 Preprocessor:
 * Takes a raw uploaded handwriting sheet photo, runs Soft-Alpha Ink Extraction (2A),
 * slices horizontal line strips and finds each line's writing baseline (2B),
 * and produces both the clean transparent ink strip and the 0..1000 Ruler-Annotated strip (2C).
 */
export async function preprocessHandwritingSheet(
  sheetId: string,
  name: string,
  style: HandwritingSpeed,
  originalDataUrl: string
): Promise<UploadedHandwritingSheet> {
  const img = await loadImageElement(originalDataUrl);
  const maxDim = 1400;
  let w = img.naturalWidth || img.width;
  let h = img.naturalHeight || img.height;
  if (w > maxDim) {
    const scale = maxDim / w;
    w = Math.round(w * scale);
    h = Math.round(h * scale);
  }

  const workCanvas = document.createElement('canvas');
  workCanvas.width = w;
  workCanvas.height = h;
  const ctx = workCanvas.getContext('2d')!;
  ctx.drawImage(img, 0, 0, w, h);

  const srcImageData = ctx.getImageData(0, 0, w, h);
  const softAlpha = extractSoftAlphaInk(srcImageData.data, w, h, 18, 14);

  // Put clean transparent ink onto workCanvas
  const cleanImageData = new ImageData(new Uint8ClampedArray(softAlpha.rgba), w, h);
  ctx.putImageData(cleanImageData, 0, 0);
  const cleanInkDataUrl = workCanvas.toDataURL('image/png');

  // Step 2B: Slice into horizontal lines
  const lineBands = sliceHorizontalLinesFromAlpha(softAlpha.rgba, w, h, 14);
  const slicedLines: SlicedLineStrip[] = [];

  for (let i = 0; i < lineBands.length; i++) {
    const band = lineBands[i];
    const lineH = band.yEnd - band.yStart + 1;

    const lineCanvas = document.createElement('canvas');
    lineCanvas.width = w;
    lineCanvas.height = lineH;
    const lineCtx = lineCanvas.getContext('2d')!;
    lineCtx.drawImage(workCanvas, 0, band.yStart, w, lineH, 0, 0, w, lineH);

    const cleanStripUrl = lineCanvas.toDataURL('image/png');
    const rulerAnnotatedUrl = renderRulerAnnotatedLineStrip(lineCanvas, band.baselineY);

    slicedLines.push({
      id: `${sheetId}_line_${i + 1}`,
      sheetId,
      lineIndex: i,
      style,
      yStart: band.yStart,
      yEnd: band.yEnd,
      width: w,
      height: lineH,
      baselineY: band.baselineY,
      cleanInkDataUrl: cleanStripUrl,
      rulerAnnotatedDataUrl: rulerAnnotatedUrl,
      extractedCount: 0,
      status: 'ready',
    });
  }

  return {
    id: sheetId,
    name,
    style,
    originalDataUrl,
    cleanInkDataUrl,
    width: w,
    height: h,
    detectedInkColor: softAlpha.dominantInkColor,
    slicedLines,
    status: 'preprocessed',
  };
}

/**
 * Step 3B Execution: Crops words, connected ligatures, letters, punctuation, and mistakes
 * from the UN-ANNOTATED clean transparent line strip using `refineCropWithInkValleys`.
 */
export async function cropGlyphSamplesFromLineStrip(
  lineStrip: SlicedLineStrip,
  geminiResult: GeminiLineExtractionResult,
  inkColor: [number, number, number],
  snapRadiusPx = 12
): Promise<Array<Omit<GlyphSample, 'id' | 'createdAt'>>> {
  const cleanImg = await loadImageElement(lineStrip.cleanInkDataUrl);
  const w = cleanImg.naturalWidth || lineStrip.width;
  const h = cleanImg.naturalHeight || lineStrip.height;

  const srcCanvas = document.createElement('canvas');
  srcCanvas.width = w;
  srcCanvas.height = h;
  const srcCtx = srcCanvas.getContext('2d')!;
  srcCtx.drawImage(cleanImg, 0, 0);
  const lineImageData = srcCtx.getImageData(0, 0, w, h);

  const extracted: Array<Omit<GlyphSample, 'id' | 'createdAt'>> = [];

  const sliceAndPackage = (text: string, type: GlyphType, xmin: number, xmax: number) => {
    const cleanText = text.trim();
    if (!cleanText) return;

    const box = refineCropWithInkValleys(
      lineImageData.data,
      w,
      h,
      lineStrip.baselineY,
      xmin,
      xmax,
      snapRadiusPx
    );
    if (!box || box.width < 3 || box.height < 3) return;

    const cropCanvas = document.createElement('canvas');
    cropCanvas.width = box.width;
    cropCanvas.height = box.height;
    const cropCtx = cropCanvas.getContext('2d')!;
    cropCtx.drawImage(
      srcCanvas,
      box.xStart,
      box.yStart,
      box.width,
      box.height,
      0,
      0,
      box.width,
      box.height
    );

    extracted.push({
      style: lineStrip.style,
      type,
      text: cleanText,
      imageDataUrl: cropCanvas.toDataURL('image/png'),
      width: box.width,
      height: box.height,
      baselineOffset: box.baselineOffset,
      inkColor,
      source: 'user',
    });
  };

  // 1. Extract all whole words
  for (const wordItem of geminiResult.words || []) {
    if (wordItem.text && typeof wordItem.xmin === 'number' && typeof wordItem.xmax === 'number') {
      // Strip trailing punctuation if attached to word
      const coreWord = wordItem.text.replace(/^[^a-zA-Z0-9]+|[^a-zA-Z0-9]+$/g, '');
      if (coreWord.length >= 2) {
        sliceAndPackage(coreWord, 'word', wordItem.xmin, wordItem.xmax);
      }
    }
  }

  // 2. Extract all granular segments (letters, connected ligatures, punctuation, mistakes)
  for (const seg of geminiResult.segments || []) {
    if (seg.text && typeof seg.xmin === 'number' && typeof seg.xmax === 'number') {
      const validType: GlyphType = ['letter', 'ligature', 'punctuation', 'mistake', 'word'].includes(
        seg.type
      )
        ? seg.type
        : seg.text.length > 1
        ? 'ligature'
        : 'letter';
      sliceAndPackage(seg.text, validType, seg.xmin, seg.xmax);
    }
  }

  return extracted;
}

/**
 * Loads the clean transparent line strip canvas and runs `alignTranscriptionToInk`
 * directly on its pixel alpha data.
 */
export async function alignLineStripWithTranscript(
  lineStrip: SlicedLineStrip,
  transcription: string
): Promise<GeminiLineExtractionResult> {
  const cleanImg = await loadImageElement(lineStrip.cleanInkDataUrl);
  const w = cleanImg.naturalWidth || lineStrip.width;
  const h = cleanImg.naturalHeight || lineStrip.height;

  const srcCanvas = document.createElement('canvas');
  srcCanvas.width = w;
  srcCanvas.height = h;
  const srcCtx = srcCanvas.getContext('2d')!;
  srcCtx.drawImage(cleanImg, 0, 0);
  const lineImageData = srcCtx.getImageData(0, 0, w, h);

  return alignTranscriptionToInk(lineImageData.data, w, h, transcription);
}

/**
 * Generates realistic multi-speed handwritten sample sheets on an HTML5 Canvas
 * (simulating notebook paper with ruled blue lines, lighting gradient, and natural handwriting across
 * "normal", "fast", and "very_fast" speeds), plus a rich pre-extracted multi-sample starter vault
 * so the user can test every pipeline stage immediately or upload their own 10-20 photos.
 */
export interface GeneratedDemoCalibrationSheet {
  name: string;
  style: HandwritingSpeed;
  dataUrl: string;
  groundTruthLines: string[];
}

export function generateDemoHandwritingSheets(): GeneratedDemoCalibrationSheet[] {
  const specs: Array<{
    name: string;
    style: HandwritingSpeed;
    inkRgb: string;
    slantDeg: number;
    lines: string[];
  }> = [
    {
      name: 'Calibration_Sheet_01_Normal_Careful.png',
      style: 'normal',
      inkRgb: '#172b5e',
      slantDeg: -1.5,
      lines: [
        'The quick brown fox jumps over the lazy dog.',
        'RealScribe clones authentic human handwriting with physics!',
        'Packing twelve boxes of quartz, vinyl, and jade.',
      ],
    },
    {
      name: 'Calibration_Sheet_02_Fast_NoteTaking.png',
      style: 'fast',
      inkRgb: '#132654',
      slantDeg: -6.5,
      lines: [
        'thinking and writing everything with connected ligatures',
        'the morning weather brings bright sunlight through trees',
        'fast lecture notes capture essential ideas quickly?',
      ],
    },
    {
      name: 'Calibration_Sheet_03_VeryFast_Rush.png',
      style: 'very_fast',
      inkRgb: '#1e293b',
      slantDeg: -11.5,
      lines: [
        'rushing through the final examination questions today!',
        'every connected stroke flows seamlessly across paper',
        'checking baseline drift and organic micro-warping.',
      ],
    },
  ];

  return specs.map((spec) => {
    const w = 960;
    const h = 340;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d')!;

    // Warm notebook paper background with realistic lighting shadow gradient
    const bgGrad = ctx.createLinearGradient(0, 0, w, h);
    bgGrad.addColorStop(0, '#f8f6f0');
    bgGrad.addColorStop(0.6, '#f1eee4');
    bgGrad.addColorStop(1, '#e5e0d3');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, w, h);

    // Draw faint blue horizontal notebook rules (which Step 2A will strip away!)
    ctx.strokeStyle = 'rgba(125, 175, 225, 0.42)';
    ctx.lineWidth = 1;
    for (let y = 55; y < h; y += 85) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }

    // Write each line with authentic organic jitter
    ctx.fillStyle = spec.inkRgb;
    const fontFamily =
      spec.style === 'very_fast'
        ? '"Reenie Beanie", "Caveat", cursive'
        : '"Caveat", cursive';
    const fontSize = spec.style === 'very_fast' ? 40 : 36;

    spec.lines.forEach((lineText, lineIdx) => {
      const baseY = 85 + lineIdx * 85;
      let cursorX = 48;

      for (let i = 0; i < lineText.length; i++) {
        const ch = lineText[i];
        ctx.save();
        const jitterY = Math.sin(i * 0.7 + lineIdx) * (spec.style === 'very_fast' ? 2.8 : 1.2);
        const rot = ((spec.slantDeg + Math.cos(i * 1.3) * 2.2) * Math.PI) / 180;
        ctx.translate(cursorX, baseY + jitterY);
        ctx.rotate(rot);
        ctx.font = `${spec.style === 'normal' ? 600 : 500} ${fontSize}px ${fontFamily}`;
        ctx.fillText(ch, 0, 0);
        const metrics = ctx.measureText(ch);
        ctx.restore();
        const step =
          Math.max(10, metrics.width) +
          (spec.style === 'very_fast' ? -1.8 : spec.style === 'fast' ? -1.0 : 0.6);
        cursorX += step;
      }
    });

    return {
      name: spec.name,
      style: spec.style,
      dataUrl: canvas.toDataURL('image/png'),
      groundTruthLines: spec.lines,
    };
  });
}

/**
 * Deterministic Local Computer-Vision Fallback Segmenter
 * If the user does not have a live Gemini API key or clicks "Fast Local CV + Known Text Extract",
 * segments the line strip using vertical ink-valley projection histograms and maps tokens
 * to letters, connected ligatures ("th", "he", "in", "er", "an", "ing", "ed", "es", "ou", "ll", "oo", "st", "the"),
 * words, and punctuation on the 0..1000 ruler scale.
 */
export function buildDeterministicExtractionFromLine(
  lineTextHint: string,
  lineWidth: number
): GeminiLineExtractionResult {
  const cleanLine =
    lineTextHint.trim() ||
    'The quick brown fox jumps over the lazy dog thinking fast.';
  const rawTokens = cleanLine.split(/\s+/).filter(Boolean);

  const words: GeminiLineExtractionResult['words'] = [];
  const segments: GeminiLineExtractionResult['segments'] = [];

  const totalChars = Math.max(1, cleanLine.length);
  const leftPadNorm = 45;
  const usableSpanNorm = 910;

  const targetLigatures = new Set([
    'th', 'he', 'in', 'er', 'an', 're', 'on', 'at', 'en', 'nd',
    'es', 'or', 'te', 'of', 'ed', 'is', 'it', 'al', 'ar', 'st',
    'to', 'nt', 'ng', 'ha', 'ou', 'le', 've', 'co', 'me', 'de',
    'ea', 'ch', 'll', 'be', 'oo', 'ee', 'ing', 'the', 'and', 'ion',
    'ent', 'for', 'her', 'ter', 'tha', 'ere', 'all',
  ]);

  let charCursor = 0;

  for (const token of rawTokens) {
    const startIdx = cleanLine.indexOf(token, charCursor);
    const actualStart = startIdx >= 0 ? startIdx : charCursor;
    const actualEnd = actualStart + token.length;
    charCursor = actualEnd;

    const wXmin = Math.round(leftPadNorm + (actualStart / totalChars) * usableSpanNorm);
    const wXmax = Math.round(leftPadNorm + (actualEnd / totalChars) * usableSpanNorm);

    const strippedWord = token.replace(/^[^a-zA-Z0-9]+|[^a-zA-Z0-9]+$/g, '');
    if (strippedWord.length >= 2) {
      words.push({
        text: strippedWord,
        xmin: Math.max(0, wXmin),
        xmax: Math.min(1000, wXmax),
      });
    }

    // Emit individual character segments
    const tokenSpan = Math.max(10, wXmax - wXmin);
    for (let i = 0; i < token.length; i++) {
      const ch = token[i];
      const cXmin = Math.round(wXmin + (i / token.length) * tokenSpan);
      const cXmax = Math.round(wXmin + ((i + 1) / token.length) * tokenSpan);
      const isPunct = /^[^a-zA-Z0-9]$/.test(ch);
      segments.push({
        text: ch,
        type: isPunct ? 'punctuation' : 'letter',
        xmin: Math.max(0, cXmin),
        xmax: Math.min(1000, cXmax),
      });
    }

    // Also emit connected 2-letter and 3-letter ligatures inside the word
    for (const n of [3, 2]) {
      for (let i = 0; i + n <= token.length; i++) {
        const sub = token.slice(i, i + n);
        if (targetLigatures.has(sub.toLowerCase()) && /^[a-zA-Z]+$/.test(sub)) {
          const lXmin = Math.round(wXmin + (i / token.length) * tokenSpan);
          const lXmax = Math.round(wXmin + ((i + n) / token.length) * tokenSpan);
          segments.push({
            text: sub,
            type: 'ligature',
            xmin: Math.max(0, lXmin),
            xmax: Math.min(1000, lXmax),
          });
        }
      }
    }
  }

  return {
    line_transcription: cleanLine,
    words,
    segments,
  };
}

/**
 * Generates an immediate, rich multi-sample handwriting library across all 3 speeds
 * ("normal", "fast", "very_fast") with multiple organic variations per character (a-z, A-Z, 0-9, punctuation),
 * connected cursive ligatures ("th", "he", "in", "er", "an", "ing", "ed", "es", "ou", "ll", "oo", "st", "the", "and"),
 * common whole words, and authentic strikethrough mistake scribbles.
 * Every sample is rendered as a true transparent RGBA ink crop with exact `baselineOffset` so
 * descenders (g, y, p, j, q) hang below the baseline and ascenders rise naturally.
 */
export function buildStarterMultiSpeedGlyphSamples(): Array<
  Omit<GlyphSample, 'id' | 'createdAt'>
> {
  if (typeof document === 'undefined') return [];

  const samples: Array<Omit<GlyphSample, 'id' | 'createdAt'>> = [];
  const styles: HandwritingSpeed[] = ['normal', 'fast', 'very_fast'];

  const lowercase = 'abcdefghijklmnopqrstuvwxyz'.split('');
  const uppercase = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
  const digitsAndPunct = '0123456789.,!?\'"-;:()'.split('');
  const ligatures = [
    'th', 'he', 'in', 'er', 'an', 're', 'on', 'at', 'en', 'nd',
    'es', 'or', 'te', 'of', 'ed', 'is', 'it', 'al', 'ar', 'st',
    'to', 'nt', 'ng', 'ou', 'll', 'oo', 'ee', 'ch', 'sh', 'ing',
    'the', 'and', 'ion', 'ent', 'for', 'her', 'ter',
  ];
  const wholeWords = [
    'the', 'and', 'that', 'with', 'from', 'this', 'have', 'not',
    'but', 'what', 'all', 'were', 'when', 'there', 'can', 'more',
    'thinking', 'handwriting', 'notes', 'page', 'quick', 'physics',
  ];

  const renderOrganicInkSample = (
    text: string,
    type: GlyphType,
    style: HandwritingSpeed,
    variationIdx: number
  ): Omit<GlyphSample, 'id' | 'createdAt'> | null => {
    const canvasW = Math.max(48, text.length * 32 + 28);
    const canvasH = 76;
    const baselineY = 46; // Fixed reference baseline inside temporary canvas

    const canvas = document.createElement('canvas');
    canvas.width = canvasW;
    canvas.height = canvasH;
    const ctx = canvas.getContext('2d')!;

    const slantDeg =
      (style === 'very_fast' ? -11 : style === 'fast' ? -6 : -1.5) +
      (variationIdx - 1) * 2.4;
    const scaleVarX = 1 + (variationIdx - 1) * 0.05;
    const scaleVarY = 1 - (variationIdx - 1) * 0.04;

    ctx.save();
    ctx.translate(14, baselineY);
    ctx.rotate((slantDeg * Math.PI) / 180);
    ctx.scale(scaleVarX, scaleVarY);

    const fontName =
      style === 'very_fast'
        ? '"Reenie Beanie", "Caveat", cursive'
        : '"Caveat", cursive';
    const fontSize = style === 'very_fast' ? 40 : style === 'fast' ? 36 : 34;
    ctx.font = `${style === 'normal' ? 600 : 500} ${fontSize}px ${fontName}`;
    ctx.fillStyle = '#182b59';
    ctx.textBaseline = 'alphabetic';

    if (type === 'mistake') {
      // Draw a realistic scratched-out word with two energetic horizontal/diagonal ink slashes
      ctx.fillText(text, 0, 0);
      const m = ctx.measureText(text);
      const w = Math.max(28, m.width);
      ctx.strokeStyle = '#182b59';
      ctx.lineWidth = 2.4;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(-3, -10);
      ctx.quadraticCurveTo(w * 0.5, -14, w + 4, -8);
      ctx.moveTo(-2, -5);
      ctx.quadraticCurveTo(w * 0.45, -2, w + 3, -11);
      ctx.stroke();
    } else {
      ctx.fillText(text, 0, 0);
      // Add subtle connecting entry/exit ligature tail in fast & very_fast modes
      if ((style === 'fast' || style === 'very_fast') && type !== 'punctuation') {
        const m = ctx.measureText(text);
        ctx.strokeStyle = 'rgba(24, 43, 89, 0.72)';
        ctx.lineWidth = 1.6;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(Math.max(4, m.width - 2), -4);
        ctx.quadraticCurveTo(m.width + 2, -2, m.width + 4.5, -5);
        ctx.stroke();
      }
    }
    ctx.restore();

    // Tightly trim transparent edges while tracking baselineOffset relative to baselineY=46
    const imgData = ctx.getImageData(0, 0, canvasW, canvasH);
    const data = imgData.data;
    let minX = canvasW - 1;
    let maxX = 0;
    let minY = canvasH - 1;
    let maxY = 0;
    let hasInk = false;

    for (let y = 0; y < canvasH; y++) {
      for (let x = 0; x < canvasW; x++) {
        const a = data[(y * canvasW + x) * 4 + 3];
        if (a > 18) {
          hasInk = true;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }

    if (!hasInk) return null;

    minX = Math.max(0, minX - 1);
    maxX = Math.min(canvasW - 1, maxX + 1);
    minY = Math.max(0, minY - 1);
    maxY = Math.min(canvasH - 1, maxY + 1);

    const cropW = maxX - minX + 1;
    const cropH = maxY - minY + 1;
    const baselineOffset = baselineY - minY;

    const cropCanvas = document.createElement('canvas');
    cropCanvas.width = cropW;
    cropCanvas.height = cropH;
    const cropCtx = cropCanvas.getContext('2d')!;
    cropCtx.drawImage(canvas, minX, minY, cropW, cropH, 0, 0, cropW, cropH);

    return {
      style,
      type,
      text,
      imageDataUrl: cropCanvas.toDataURL('image/png'),
      width: cropW,
      height: cropH,
      baselineOffset,
      inkColor: [24, 43, 89],
      source: 'starter',
    };
  };

  for (const style of styles) {
    // 3 distinct sample variations for every lowercase letter so repeated letters ("banana") never repeat
    for (const ch of lowercase) {
      for (let v = 0; v < 3; v++) {
        const s = renderOrganicInkSample(ch, 'letter', style, v);
        if (s) samples.push(s);
      }
    }
    // 2 sample variations for uppercase letters
    for (const ch of uppercase) {
      for (let v = 0; v < 2; v++) {
        const s = renderOrganicInkSample(ch, 'letter', style, v);
        if (s) samples.push(s);
      }
    }
    // Digits & punctuation
    for (const ch of digitsAndPunct) {
      const isPunct = /^[^a-zA-Z0-9]$/.test(ch);
      for (let v = 0; v < 2; v++) {
        const s = renderOrganicInkSample(ch, isPunct ? 'punctuation' : 'letter', style, v);
        if (s) samples.push(s);
      }
    }
    // 2 variations for every common connected ligature
    for (const lig of ligatures) {
      for (let v = 0; v < 2; v++) {
        const s = renderOrganicInkSample(lig, 'ligature', style, v);
        if (s) samples.push(s);
      }
    }
    // Whole words (Tier 1)
    for (const w of wholeWords) {
      for (let v = 0; v < 2; v++) {
        const s = renderOrganicInkSample(w, 'word', style, v);
        if (s) samples.push(s);
      }
    }
    // Strikethrough mistake scribbles
    for (const errText of ['thn', 'wri', 'exm', 'not']) {
      const s = renderOrganicInkSample(errText, 'mistake', style, 0);
      if (s) samples.push(s);
    }
  }

  return samples;
}
