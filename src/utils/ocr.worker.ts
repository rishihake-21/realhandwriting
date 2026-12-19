// The package's ESM entry isn't shipped in 0.4.1. Use its RTen binding
// directly so Vite bundles only the CPU runtime and local English models.
import init, { RtenOcrPipeline } from '../../node_modules/@rustors/web/dist/wasm/rusto_rten.js';
import detection from '@rustors/model-ppocrv5-mobile/models/det.rten?url';
import recognition from '@rustors/model-ppocrv5-mobile/models/rec_en.rten?url';
import dictionary from '@rustors/model-ppocrv5-mobile/models/dict_en.txt?raw';

async function weights(url: string) {
  const response = await fetch(url);
  if (!response.ok) throw Error('Could not load recognition model');
  return new Uint8Array(await response.arrayBuffer());
}

async function initialize() {
  const [det, rec] = await Promise.all([weights(detection), weights(recognition), init()]);
  return new RtenOcrPipeline(det, rec, dictionary);
}

let pipeline: ReturnType<typeof initialize>;
self.onmessage = async ({ data }: MessageEvent<ImageData>) => {
  try {
    pipeline ??= initialize();
    const engine = await pipeline;
    const result = engine.detectText(new Uint8Array(data.data.buffer), data.width, data.height, 4, null,
      JSON.stringify({ detection: { limitSideLen: 1152 }, postDetection: { unclipRatio: 1 } }));
    self.postMessage({ lines: JSON.parse(result) });
  } catch (error) {
    self.postMessage({ error: String(error) });
  }
};
