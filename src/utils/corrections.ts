// Lay down an incomplete, wrong stroke on a separate patch, abrade the
// patch in short passes, then draw the corrected word over the residue.
// The eraser never touches the ruled paper or the final manuscript.
export function erasedTrace(ctx: CanvasRenderingContext2D, image: HTMLImageElement,
  baseline: number, x: number, y: number, scale: number, rng: () => number) {
  const patch = document.createElement('canvas');
  patch.width = image.width;
  patch.height = image.height;
  const ink = patch.getContext('2d')!;
  ink.drawImage(image, 0, 0);
  ink.globalCompositeOperation = 'destination-out';
  ink.lineCap = 'round';
  for (let row = -3; row < patch.height + 4; row += 2) {
    ink.globalAlpha = 0.15 + rng() * 0.5;
    ink.lineWidth = 3 + 3 * rng();
    ink.beginPath();
    ink.moveTo(0, row + 3);
    ink.lineTo(patch.width, row - 2);
    ink.stroke();
  }
  ctx.save();
  ctx.translate(x - scale * (9 + rng() * 6), y + scale * (rng() * 6 - 2));
  ctx.scale(scale, scale);
  ctx.rotate(-0.12 + rng() * 0.24);
  ctx.globalAlpha = 0.65;
  ctx.drawImage(patch, 0, -baseline);
  ctx.restore();
}
