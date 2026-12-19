import type { TextResult } from '@rustors/web';

export type Recognition = Pick<TextResult, 'frame' | 'text' | 'score'>;

// Pages are processed sequentially. Reuse the worker and model for a file,
// then release its WASM memory even if a page failed to render.
export class PageReader {
  private worker?: Worker;

  read(image: ImageData): Promise<Recognition[]> {
    const worker = this.worker ??= new Worker(new URL('./ocr.worker.ts', import.meta.url), { type: 'module' });
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.close();
        reject(Error('Recognition timed out'));
      }, 120000);
      worker.onerror = event => {
        clearTimeout(timeout);
        reject(Error(event.message));
      };
      worker.onmessage = ({ data }) => {
        clearTimeout(timeout);
        if (data.error) reject(Error(data.error));
        else resolve(data.lines);
      };
      worker.postMessage(image, [image.data.buffer]);
    });
  }

  close() {
    this.worker?.terminate();
    this.worker = undefined;
  }
}

// Detector boxes include padding for recognition. Clip overlapping rows at
// their midpoint so ascenders and descenders don't leak into adjacent crops.
export function textRegions(results: Recognition[], width: number, height: number) {
  const boxes = results.map(({ frame, text, score }) => ({
    left: Math.max(0, Math.floor(frame.left)),
    right: Math.min(width, Math.ceil(frame.left + frame.width)),
    top: Math.max(0, Math.floor(frame.top)),
    bottom: Math.min(height, Math.ceil(frame.top + frame.height)),
    center: frame.top + frame.height / 2,
    text: text.trim(), score,
  })).filter(b => b.right - b.left > 4 && b.bottom - b.top > 4)
    .sort((a, b) => a.center - b.center || a.left - b.left);

  return boxes.map(box => {
    let { top, bottom } = box;
    for (const other of boxes) {
      if (other.right <= box.left || other.left >= box.right) continue;
      const middle = Math.round((box.center + other.center) / 2);
      if (other.center < box.top && other.bottom > box.top) top = Math.max(top, middle);
      if (other.center > box.bottom && other.top < box.bottom) bottom = Math.min(bottom, middle);
    }
    return { ...box, top, bottom };
  });
}

// Lines produce the sharpest row-density peaks when level. Sample the inner
// page to avoid scanner borders, and require a clear gain before resampling.
export function estimateSlope(ink: Uint8ClampedArray, width: number, height: number) {
  const points: number[] = [];
  for (let y = 0; y < height; y++) {
    for (let x = Math.floor(width * 0.08); x < width * 0.92; x += 4) {
      if (ink[(y * width + x) * 4 + 3] > 100) points.push(x - width / 2, y);
    }
  }
  if (points.length < 200) return 0;
  const pad = Math.ceil(width * 0.04);
  const rows = new Uint32Array(Math.ceil((height + 2 * pad) / 4) + 1);
  function score(slope: number) {
    rows.fill(0);
    for (let i = 0; i < points.length; i += 2) {
      rows[Math.round((points[i + 1] - slope * points[i] + pad) / 4)]++;
    }
    return rows.reduce((sum, n) => sum + n * n, 0);
  }
  let best = score(0) * 1.06;
  let slope = 0;
  for (let step = -32; step <= 32; step++) {
    const value = score(step / 400);
    if (value > best) {
      slope = step / 400;
      best = value;
    }
  }
  return slope;
}
