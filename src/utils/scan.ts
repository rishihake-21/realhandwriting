import type { GlyphSample, GlyphType, HandwritingSpeed, SlicedLineStrip, UploadedHandwritingSheet } from '../types';
import { calibration } from './calibration';
import { alignTranscriptionToInk, extractSoftAlphaInk, sliceHorizontalLinesFromAlpha, TARGET_LIGATURES } from './handwritingEngine';
import { loadImageElement } from './canvasPreprocessor';

export type Crop = Omit<GlyphSample, 'createdAt'>;
export type Scan = { sheet: UploadedHandwritingSheet; crops: Crop[] };
type RGB = [number, number, number];

function surface(width: number, height: number) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas.getContext('2d', { willReadFrequently: true })!;
}

// Estimate blue pigment separately from luminance so curved grey rules and
// the red margin do not enter the alpha channel. Keep the original edge tone.
export function isolateInk(raw: Uint8ClampedArray, width: number, height: number) {
  let blue = 0, dark = 0;
  for (let i = 0; i < raw.length; i += 4) {
    if (raw[i] < 145 && raw[i + 1] < 160 && raw[i + 3] > 128) {
      dark++;
      if (raw[i + 2] - raw[i] > 31) blue++;
    }
  }
  if (blue < 20 || blue < dark * 0.23) return extractSoftAlphaInk(raw, width, height);

  const rgba = new Uint8ClampedArray(raw);
  const sum = [0, 0, 0];
  let count = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
    const saturation = Math.min(1, Math.max(0, (b - r - 14) / 25));
    rgba[i + 3] *= saturation * Math.min(1, Math.max(0, (245 - r) / 191));
    if (rgba[i + 3] > 215) {
      sum[0] += r;
      sum[1] += g;
      sum[2] += b;
      count++;
    }
  }
  const dominantInkColor: RGB = count ? sum.map(n => Math.round(n / count)) as RGB : [25, 47, 107];
  return { rgba, width, height, dominantInkColor };
}

function cropper(source: HTMLCanvasElement, pixels: Uint8ClampedArray, id: string, style: HandwritingSpeed, inkColor: RGB, registered = false) {
  const crops: Crop[] = [];
  function add(text: string, type: GlyphType, left: number, right: number, top: number, bottom: number, baseline: number) {
    // Bounds are half-open. Padding is transparent, never borrowed from a neighbour.
    let x0 = right, x1 = left, y0 = bottom, y1 = top;
    for (let y = Math.max(0, top); y < Math.min(source.height, bottom); y++) {
      for (let x = Math.max(0, left); x < Math.min(source.width, right); x++) {
        if (pixels[(y * source.width + x) * 4 + 3] < 45) continue;
        x0 = Math.min(x, x0);
        x1 = Math.max(x + 1, x1);
        y0 = Math.min(y, y0);
        y1 = Math.max(y + 1, y1);
      }
    }
    if (x1 <= x0 || y1 <= y0) return;
    // Detached ink above or below the main band usually belongs to the
    // adjacent line. Preserve dots on i/j and all punctuation.
    if (type !== 'punctuation' && registered) {
      const occupied = (y: number) => {
        for (let x = x0; x < x1; x++) {
          if (pixels[(y * source.width + x) * 4 + 3] >= 45) return true;
        }
        return false;
      };
      if (!/[ij]/.test(text)) {
        for (let y = baseline - 19; y > y0; y--) {
          if (!occupied(y) && !occupied(y - 1)) { y0 = y + 1; break; }
        }
      }
      for (let y = baseline + 1; y < y1; y++) {
        if (!occupied(y) && !occupied(y + 1)) { y1 = y; break; }
      }
      if (y1 - y0 < 12) return;
    }
    const w = x1 - x0, h = y1 - y0;
    const pad = type === 'punctuation' ? 3 : 2;
    const out = surface(w + 2 * pad, h + 2);
    out.drawImage(source, x0, y0, w, h, pad, 1, w, h);
    const base = type === 'letter' && !/[gjpqy]/.test(text) ? y1 : baseline;
    crops.push({
      id: [id, style, type, text, left, right, baseline].join('_'),
      text, type, style, source: 'user', inkColor, baselineOffset: base - y0 + 1,
      width: out.canvas.width, height: out.canvas.height, imageDataUrl: out.canvas.toDataURL(),
    });
  }
  return { add, crops };
}

function analyze(ctx: CanvasRenderingContext2D, hash: string, page: number, name: string, style: HandwritingSpeed): Scan {
  const { width, height } = ctx.canvas;
  const id = hash + '-' + page;
  const { rgba, dominantInkColor } = isolateInk(ctx.getImageData(0, 0, width, height).data, width, height);
  ctx.putImageData(new ImageData(new Uint8ClampedArray(rgba), width, height), 0, 0);
  const { add, crops } = cropper(ctx.canvas, rgba, id, style, dominantInkColor, !!calibration[hash]);
  const preset = calibration[hash]?.[page - 1];
  if (preset) {
    const factor = width / preset.width;
    for (const [y, label, ...edges] of preset.regions) {
      const base = Math.round(y * factor);
      const cuts = edges.map(x => Math.round(x * factor));
      const top = base - 43;
      const bottom = base + (/[gjpqy?,]/.test(label) ? 20 : 9);
      if (label.length > 1) add(label, 'word', cuts[0], cuts.at(-1)!, top, bottom, base);
      if (cuts.length !== label.length + 1) continue;
      for (let i = 0; i < label.length; i++) {
        const ch = label[i];
        add(ch, /[a-z0-9]/i.test(ch) ? 'letter' : 'punctuation', cuts[i], cuts[i+1], top, bottom, base);
        for (const n of [2, 3]) {
          const group = label.slice(i, i + n);
          if (group.length === n && TARGET_LIGATURES.has(group)) {
            add(group, 'ligature', cuts[i], cuts[i+n], top, bottom, base);
          }
        }
      }
    }
  }

  const slicedLines = sliceHorizontalLinesFromAlpha(rgba, width, height).map((band, index): SlicedLineStrip => {
    const h = band.yEnd - band.yStart + 1;
    const strip = surface(width, h);
    strip.drawImage(ctx.canvas, 0, -band.yStart);
    return {
      id: id + '-' + index, sheetId: id, lineIndex: index, style, width, height: h,
      ...band, cleanInkDataUrl: strip.canvas.toDataURL(), extractedCount: 0, status: 'ready',
    };
  });
  return { sheet: {
    id, name, width, height, style, slicedLines, registered: !!preset,
    status: 'preprocessed', detectedInkColor: dominantInkColor,
  }, crops };
}

export async function alignLine(line: SlicedLineStrip, ink: RGB) {
  const { width, height, baselineY } = line;
  const ctx = surface(width, height);
  ctx.drawImage(await loadImageElement(line.cleanInkDataUrl), 0, 0);
  const rgba = ctx.getImageData(0, 0, width, height).data;
  const alignment = alignTranscriptionToInk(rgba, width, height, line.transcription ?? '');
  const { add, crops } = cropper(ctx.canvas, rgba, line.id, line.style, ink);
  const denorm = (x: number) => Math.round(x / 1000 * (width - 1));
  for (const span of [...alignment.words.map(w => ({ ...w, type: 'word' as const })), ...alignment.segments]) {
    add(span.text, span.type, denorm(span.xmin), denorm(span.xmax) + 1, 0, height, baselineY);
  }
  return crops;
}

// Only one full page is rasterized at once. PDF.js and its worker are both
// bundled by Vite. No document, transcript or pixel data leaves this origin.
export async function scanFile(file: File, style: HandwritingSpeed, progress: (message: string) => void) {
  const bytes = await file.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const hash = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
  if (file.type !== 'application/pdf' && !/\.pdf$/i.test(file.name)) {
    const image = await createImageBitmap(file);
    try {
      const scale = Math.min(1600 / image.width, 3200 / image.height);
      const ctx = surface(Math.round(image.width * scale), Math.round(image.height * scale));
      ctx.drawImage(image, 0, 0, ctx.canvas.width, ctx.canvas.height);
      return [analyze(ctx, hash, 1, file.name, style)];
    } finally {
      image.close();
    }
  }
  const pdf = await import('pdfjs-dist');
  pdf.GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default;
  const task = pdf.getDocument({ data: new Uint8Array(bytes), useWasm: false });
  const pages: Scan[] = [];
  try {
    const doc = await task.promise;
    for (let i = 1; i <= doc.numPages; i++) {
      const label = file.name + ' • ' + i + ' / ' + doc.numPages;
      progress(label);
      const page = await doc.getPage(i);
      const size = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: Math.min(1600 / size.width, 3200 / size.height) });
      const ctx = surface(Math.round(viewport.width), Math.round(viewport.height));
      await page.render({ canvas: ctx.canvas, canvasContext: ctx, viewport }).promise;
      pages.push(analyze(ctx, hash, i, label, style));
      page.cleanup();
      ctx.canvas.width = 0;
    }
  } finally {
    await task.destroy();
  }
  return pages;
}
