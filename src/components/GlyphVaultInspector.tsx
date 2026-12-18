import React, { useMemo, useRef, useState } from 'react';
import {
  Search,
  Trash2,
  Plus,
  SlidersHorizontal,
  RotateCcw,
  Check,
  Eraser,
} from 'lucide-react';
import { GlyphSample, GlyphType, HandwritingSpeed } from '../types';
import { glyphVault } from '../db/GlyphVaultDB';

interface GlyphVaultInspectorProps {
  samples: GlyphSample[];
  onVaultUpdated: () => void;
  onResetStarterVault: () => void;
}

export const GlyphVaultInspector: React.FC<GlyphVaultInspectorProps> = ({
  samples,
  onVaultUpdated,
  onResetStarterVault,
}) => {
  const [selectedStyle, setSelectedStyle] = useState<HandwritingSpeed>('normal');
  const [selectedType, setSelectedType] = useState<GlyphType | 'all'>('letter');
  const [searchQuery, setSearchQuery] = useState('');
  const [editingSample, setEditingSample] = useState<GlyphSample | null>(null);
  const [isAddingManual, setIsAddingManual] = useState(false);

  // Manual Freehand Glyph Drawing Pad state
  const [manualText, setManualText] = useState('a');
  const [manualType, setManualType] = useState<GlyphType>('letter');
  const [manualStyle, setManualStyle] = useState<HandwritingSpeed>('normal');
  const padCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const isDrawingRef = useRef(false);

  const filteredSamples = useMemo(() => {
    return samples.filter((s) => {
      if (s.style !== selectedStyle) return false;
      if (selectedType !== 'all' && s.type !== selectedType) return false;
      if (searchQuery.trim() !== '') {
        return s.text.toLowerCase().includes(searchQuery.trim().toLowerCase());
      }
      return true;
    });
  }, [samples, selectedStyle, selectedType, searchQuery]);

  // Group filtered samples by exact text string (case-sensitive)
  const groupedByText = useMemo(() => {
    const map = new Map<string, GlyphSample[]>();
    for (const s of filteredSamples) {
      const list = map.get(s.text) || [];
      list.push(s);
      map.set(s.text, list);
    }
    return Array.from(map.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  }, [filteredSamples]);

  const styleCounts = useMemo(() => {
    const counts: Record<HandwritingSpeed, number> = {
      normal: 0,
      fast: 0,
      very_fast: 0,
    };
    for (const s of samples) {
      counts[s.style] = (counts[s.style] || 0) + 1;
    }
    return counts;
  }, [samples]);

  const handleDeleteSample = async (id: string) => {
    await glyphVault.deleteSample(id);
    if (editingSample?.id === id) setEditingSample(null);
    onVaultUpdated();
  };

  const handleUpdateBaselineOffset = async (sample: GlyphSample, newOffset: number) => {
    const updated: GlyphSample = {
      ...sample,
      baselineOffset: newOffset,
    };
    setEditingSample(updated);
    await glyphVault.updateSample(updated);
    onVaultUpdated();
  };

  const clearDrawingPad = () => {
    const canvas = padCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d')!;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  };

  const handlePadPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = padCanvasRef.current;
    if (!canvas) return;
    isDrawingRef.current = true;
    const rect = canvas.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * canvas.width;
    const y = ((e.clientY - rect.top) / rect.height) * canvas.height;
    const ctx = canvas.getContext('2d')!;
    ctx.strokeStyle = '#182b59';
    ctx.lineWidth = 3.2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(x, y);
  };

  const handlePadPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isDrawingRef.current) return;
    const canvas = padCanvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * canvas.width;
    const y = ((e.clientY - rect.top) / rect.height) * canvas.height;
    const ctx = canvas.getContext('2d')!;
    ctx.lineTo(x, y);
    ctx.stroke();
  };

  const handlePadPointerUp = () => {
    isDrawingRef.current = false;
  };

  const handleSaveManualGlyph = async () => {
    const canvas = padCanvasRef.current;
    if (!canvas || !manualText.trim()) return;
    const ctx = canvas.getContext('2d')!;
    const w = canvas.width;
    const h = canvas.height;
    const padBaselineY = 90; // Drawn guide line in pad

    const imgData = ctx.getImageData(0, 0, w, h);
    let minX = w - 1;
    let maxX = 0;
    let minY = h - 1;
    let maxY = 0;
    let hasInk = false;

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (imgData.data[(y * w + x) * 4 + 3] > 20) {
          hasInk = true;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }

    if (!hasInk) return;

    minX = Math.max(0, minX - 2);
    maxX = Math.min(w - 1, maxX + 2);
    minY = Math.max(0, minY - 2);
    maxY = Math.min(h - 1, maxY + 2);

    const cropW = maxX - minX + 1;
    const cropH = maxY - minY + 1;
    const baselineOffset = padBaselineY - minY;

    const cropCanvas = document.createElement('canvas');
    cropCanvas.width = cropW;
    cropCanvas.height = cropH;
    cropCanvas.getContext('2d')!.drawImage(canvas, minX, minY, cropW, cropH, 0, 0, cropW, cropH);

    await glyphVault.addSample({
      style: manualStyle,
      type: manualType,
      text: manualText.trim(),
      imageDataUrl: cropCanvas.toDataURL('image/png'),
      width: cropW,
      height: cropH,
      baselineOffset,
      inkColor: [24, 43, 89],
      source: 'user',
    });

    clearDrawingPad();
    setIsAddingManual(false);
    setSelectedStyle(manualStyle);
    onVaultUpdated();
  };

  return (
    <div className="space-y-6">
      {/* Header & Filter Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div>
            <h2 className="text-xl font-bold text-slate-900 tracking-tight">
              IndexedDB Multi-Sample Glyph Vault Inspector ({samples.length} total samples)
            </h2>
            <p className="text-xs text-slate-600 mt-1">
              Inspect extracted transparent RGBA ink samples grouped by writing speed and token type. Adjust{' '}
              <span className="font-mono font-semibold text-slate-800">baselineOffset</span> for accurate
              descender alignment (<span className="font-mono">g, y, p, j, q</span>), prune bad crops, or
              draw custom glyph variations.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => setIsAddingManual((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              {isAddingManual ? 'Close Freehand Pad' : 'Add / Draw Custom Glyph'}
            </button>

            <button
              type="button"
              onClick={onResetStarterVault}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-slate-100 border border-slate-300 rounded-lg hover:bg-slate-200 transition-colors whitespace-nowrap shrink-0"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Rebuild Multi-Speed Starter Vault
            </button>
          </div>
        </div>

        {/* Speed Style Tabs & Type Filters */}
        <div className="flex flex-wrap items-center justify-between gap-4 pt-3 border-t border-slate-100">
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg border border-slate-200">
            {(['normal', 'fast', 'very_fast'] as HandwritingSpeed[]).map((spd) => (
              <button
                key={spd}
                type="button"
                onClick={() => setSelectedStyle(spd)}
                className={`px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  selectedStyle === spd
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {spd === 'normal' ? 'Normal Speed' : spd === 'fast' ? 'Fast Speed' : 'Very Fast Speed'} (
                <span className="font-mono">{styleCounts[spd]}</span>)
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg border border-slate-200">
              {(['all', 'letter', 'ligature', 'word', 'punctuation', 'mistake'] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setSelectedType(t)}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md capitalize transition-colors whitespace-nowrap shrink-0 ${
                    selectedType === t
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {t === 'all' ? 'All Types' : `${t}s`}
                </button>
              ))}
            </div>

            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter letter, ligature, word..."
                aria-label="Filter glyphs by text"
                className="pl-8 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:border-slate-900 w-52"
              />
            </div>
          </div>
        </div>
      </div>

      {/* Optional Manual Freehand Glyph Creator */}
      {isAddingManual && (
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-slate-900">
              Draw or Add Custom Handwriting Sample into IndexedDB
            </h3>
            <span className="text-xs text-slate-500">
              Draw directly on the cyan writing baseline below; descenders hang below the cyan line.
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-12 gap-6 items-center">
            <div className="md:col-span-5 space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Token Text (Case-Sensitive, e.g. &ldquo;a&rdquo;, &ldquo;th&rdquo;, &ldquo;ing&rdquo;, &ldquo;the&rdquo;)
                </label>
                <input
                  type="text"
                  value={manualText}
                  onChange={(e) => setManualText(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Speed Style</label>
                  <select
                    value={manualStyle}
                    onChange={(e) => setManualStyle(e.target.value as HandwritingSpeed)}
                    className="w-full px-2.5 py-2 text-xs border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="normal">Normal</option>
                    <option value="fast">Fast</option>
                    <option value="very_fast">Very Fast</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Token Type</label>
                  <select
                    value={manualType}
                    onChange={(e) => setManualType(e.target.value as GlyphType)}
                    className="w-full px-2.5 py-2 text-xs border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="letter">Single Letter</option>
                    <option value="ligature">Connected Ligature</option>
                    <option value="word">Whole Word</option>
                    <option value="punctuation">Punctuation</option>
                    <option value="mistake">Strikethrough Mistake</option>
                  </select>
                </div>
              </div>

              <div className="flex items-center gap-2 pt-2">
                <button
                  type="button"
                  onClick={handleSaveManualGlyph}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-indigo-600 rounded-lg hover:bg-indigo-500"
                >
                  <Check className="w-3.5 h-3.5" />
                  Save Sample to Vault
                </button>
                <button
                  type="button"
                  onClick={clearDrawingPad}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-slate-100 rounded-lg hover:bg-slate-200"
                >
                  <Eraser className="w-3.5 h-3.5" />
                  Clear Pad
                </button>
              </div>
            </div>

            <div className="md:col-span-7 flex flex-col items-center">
              <div className="relative border-2 border-slate-300 rounded-xl bg-checkerboard overflow-hidden">
                {/* Visual Baseline Indicator at Y=90 */}
                <div
                  className="absolute left-0 right-0 border-b border-dashed border-sky-500 pointer-events-none"
                  style={{ top: '90px' }}
                />
                <span
                  className="absolute right-2 text-[10px] font-mono text-sky-600 pointer-events-none"
                  style={{ top: '74px' }}
                >
                  Writing Baseline (Y=90px)
                </span>
                <canvas
                  ref={padCanvasRef}
                  width={360}
                  height={140}
                  onPointerDown={handlePadPointerDown}
                  onPointerMove={handlePadPointerMove}
                  onPointerUp={handlePadPointerUp}
                  onPointerLeave={handlePadPointerUp}
                  className="cursor-crosshair touch-none block"
                />
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Selected Sample Baseline Offset Calibrator */}
      {editingSample && (
        <div className="bg-slate-900 text-white rounded-xl p-5 flex flex-col md:flex-row items-center justify-between gap-6">
          <div className="flex items-center gap-4">
            <div className="relative w-24 h-20 bg-checkerboard rounded-lg border border-slate-700 flex items-center justify-center overflow-hidden">
              <img
                src={editingSample.imageDataUrl}
                alt={editingSample.text}
                referrerPolicy="no-referrer"
                className="object-contain"
              />
              {/* Red baseline preview bar */}
              <div
                className="absolute left-0 right-0 h-0.5 bg-rose-500 pointer-events-none"
                style={{
                  top: `${Math.min(
                    76,
                    Math.max(4, (editingSample.baselineOffset / Math.max(1, editingSample.height)) * 64 + 8)
                  )}px`,
                }}
              />
            </div>
            <div>
              <div className="text-sm font-bold">
                Calibrating Baseline Offset for &ldquo;{editingSample.text}&rdquo; ({editingSample.type})
              </div>
              <div className="text-xs text-slate-300 font-mono mt-0.5">
                Dimensions: {editingSample.width}×{editingSample.height}px · Current Baseline Offset:{' '}
                {editingSample.baselineOffset}px from crop top
              </div>
            </div>
          </div>

          <div className="flex items-center gap-4 w-full md:w-auto">
            <label className="text-xs font-mono text-slate-300 whitespace-nowrap">
              Baseline Y ({editingSample.baselineOffset}px):
            </label>
            <input
              type="range"
              min={0}
              max={editingSample.height + 10}
              value={editingSample.baselineOffset}
              onChange={(e) => handleUpdateBaselineOffset(editingSample, Number(e.target.value))}
              className="w-44 accent-indigo-400"
            />
            <button
              type="button"
              onClick={() => setEditingSample(null)}
              className="px-3 py-1.5 text-xs font-semibold bg-white text-slate-900 rounded-lg"
            >
              Done
            </button>
          </div>
        </div>
      )}

      {/* Multi-Sample Character & N-Gram Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
        {groupedByText.map(([textKey, groupSamples]) => (
          <div
            key={textKey}
            className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col justify-between space-y-3"
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-2">
              <div className="flex items-baseline gap-2">
                <span className="text-base font-bold font-mono text-slate-900">
                  &ldquo;{textKey}&rdquo;
                </span>
                <span className="text-xs text-slate-500 capitalize">{groupSamples[0].type}</span>
              </div>
              <span className="text-xs font-mono text-slate-600 tabular-nums">
                {groupSamples.length} {groupSamples.length === 1 ? 'sample' : 'samples'}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {groupSamples.map((sample, idx) => (
                <div
                  key={sample.id}
                  className="group relative bg-checkerboard border border-slate-200 rounded-lg p-2 flex flex-col items-center min-w-[60px]"
                >
                  <div className="h-10 flex items-center justify-center relative">
                    <img
                      src={sample.imageDataUrl}
                      alt={`${sample.text} variation ${idx + 1}`}
                      referrerPolicy="no-referrer"
                      className="max-h-9 object-contain"
                    />
                  </div>
                  <div className="mt-1 text-[10px] font-mono text-slate-500">
                    v{idx + 1} · b:{sample.baselineOffset}
                  </div>

                  {/* Hover actions: Adjust baseline or delete crop */}
                  <div className="mt-1 flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setEditingSample(sample)}
                      title="Calibrate baselineOffset"
                      aria-label={`Calibrate baseline for ${sample.text} sample ${idx + 1}`}
                      className="p-1 text-slate-500 hover:text-indigo-600 rounded"
                    >
                      <SlidersHorizontal className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteSample(sample.id)}
                      title="Delete bad crop"
                      aria-label={`Delete ${sample.text} sample ${idx + 1}`}
                      className="p-1 text-slate-400 hover:text-rose-600 rounded"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};
