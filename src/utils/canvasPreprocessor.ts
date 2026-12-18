import {
  GlyphSample,
  GlyphType,
  HandwritingSpeed,
} from '../types';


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

    const fontName = 'Kalam, cursive';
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
