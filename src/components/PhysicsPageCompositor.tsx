import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Download,
  FileText,
  Shuffle,
  Sliders,
  Upload,
  AlertTriangle,
  Eye,
  Layers,
} from 'lucide-react';
import { erasedTrace } from '../utils/corrections';
import {
  GlyphSample,
  GlyphType,
  HandwritingSpeed,
  PagePhysicsConfig,
  PaperBackgroundStyle,
  SynthesizedWordUnit,
} from '../types';
import {
  computeOrganicBaselineWave,
  createSeededRng,
  SynthesisLookupProvider,
  synthesizeWordHierarchical,
} from '../utils/handwritingEngine';
import { glyphVault } from '../db/GlyphVaultDB';
import { loadImageElement } from '../utils/canvasPreprocessor';

interface PhysicsPageCompositorProps {
  samples: GlyphSample[];
  detectedInkColor: [number, number, number];
}

const DEFAULT_MANUSCRIPT_TEXT = `A walk in the garden

This morning I took a quiet walk along the river. The air was cool and the path was still damp from the rain. A small bird hopped from one branch to the next.

I sat down under a tree and opened my notebook. I wanted to remember the little things, the smell of wet grass, the ripples in the water and the sound of leaves moving in the wind.

By the time I got home the sun was out. I think I will take the same path again tomorrow.`;

export const PhysicsPageCompositor: React.FC<PhysicsPageCompositorProps> = ({
  samples,
  detectedInkColor,
}) => {
  const [inputText, setInputText] = useState(DEFAULT_MANUSCRIPT_TEXT);
  const [showTierInspector, setShowTierInspector] = useState(false);

  const [config, setConfig] = useState<PagePhysicsConfig>({
    targetSpeed: 'normal',
    paperStyle: 'college_ruled',
    inkColorMode: 'extracted',
    customInkHex: '#182b59',
    lineSpacingPx: 64,
    fontSizeScale: 0.90,
    wordSpacingPx: 22,
    fastKerningOverlapPx: -3,
    baselineWaveAmplitudePx: 2.8,
    baselineWaveFrequency: 0.0045,
    leftMarginBasePx: 195,
    leftMarginDriftRate: 0.35,
    lineTiltMaxDeg: 0.36,
    microRotationMaxDeg: 2.2,
    microScaleJitter: 0.04,
    correctionStyle: 'erase',
    mistakeProbabilityPct: 4.0,
    inkPressureDropoff: 0.18,
    lightingVignetteIntensity: 0.08,
    cameraLensBlurPx: 0.2,
    randomSeed: 4208,
  });

  const [tierStats, setTierStats] = useState<{
    tier1Words: number;
    tier2Ligatures: number;
    tier3Characters: number;
    proceduralFallbacks: number;
    injectedMistakes: number;
    missingChars: string[];
  }>({
    tier1Words: 0,
    tier2Ligatures: 0,
    tier3Characters: 0,
    proceduralFallbacks: 0,
    injectedMistakes: 0,
    missingChars: [],
  });

  const [sampleTokensPreview, setSampleTokensPreview] = useState<SynthesizedWordUnit[]>([]);
  const [pageIndex, setPageIndex] = useState(0);
  const [pageCount, setPageCount] = useState(1);
  const [ready, setReady] = useState(false);
  const painter = useRef<((target: CanvasRenderingContext2D, page: number) => void) | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const imageCacheRef = useRef<Map<string, HTMLImageElement>>(new Map());
  const customPaperInputRef = useRef<HTMLInputElement | null>(null);

  // Adjust default physics parameters when the user switches target speed
  const handleSelectSpeed = (speed: HandwritingSpeed) => {
    if (speed === 'normal') {
      setConfig((prev) => ({
        ...prev,
        targetSpeed: 'normal',
        fastKerningOverlapPx: 0,
        baselineWaveAmplitudePx: 1.2,
        lineTiltMaxDeg: 0.8,
        microRotationMaxDeg: 1.6,
        microScaleJitter: 0.03,
      }));
    } else if (speed === 'fast') {
      setConfig((prev) => ({
        ...prev,
        targetSpeed: 'fast',
        fastKerningOverlapPx: -3,
        baselineWaveAmplitudePx: 2.8,
        lineTiltMaxDeg: 1.3,
        microRotationMaxDeg: 2.2,
        microScaleJitter: 0.045,
      }));
    } else {
      setConfig((prev) => ({
        ...prev,
        targetSpeed: 'very_fast',
        fastKerningOverlapPx: -4.5,
        baselineWaveAmplitudePx: 4.8,
        lineTiltMaxDeg: 2.2,
        microRotationMaxDeg: 2.5,
        microScaleJitter: 0.05,
      }));
    }
  };

  const handleUploadCustomPaper = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      setConfig((prev) => ({
        ...prev,
        paperStyle: 'custom_photo',
        customPaperDataUrl: String(reader.result),
      }));
    };
    reader.readAsDataURL(file);
  };

  const resolvedInkRgb = useMemo((): [number, number, number] => {
    if (config.inkColorMode === 'extracted') return detectedInkColor;
    if (config.inkColorMode === 'ballpoint_blue') return [22, 46, 112];
    if (config.inkColorMode === 'obsidian_black') return [24, 27, 32];
    if (config.inkColorMode === 'graphite_pencil') return [68, 72, 78];

    const hex = config.customInkHex.replace('#', '');
    if (hex.length === 6) {
      return [
        parseInt(hex.slice(0, 2), 16) || 24,
        parseInt(hex.slice(2, 4), 16) || 43,
        parseInt(hex.slice(4, 6), 16) || 89,
      ];
    }
    return [24, 43, 89];
  }, [config.inkColorMode, config.customInkHex, detectedInkColor]);

  // High-Resolution A4 / Letter Physics Compositor Loop (1480 x 2093 px)
  useEffect(() => {
    let cancelled = false;

    setReady(false);
    const renderPage = async () => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const PAGE_W = 1480;
      const PAGE_H = 2093; // True A4 ratio at 2000px+ height

      // Decode in parallel and discard images removed from the library.
      const keys = new Set(samples.map(s => s.id));
      for (const key of imageCacheRef.current.keys()) {
        if (!keys.has(key)) imageCacheRef.current.delete(key);
      }
      await Promise.all(samples.map(async s => {
        if (!imageCacheRef.current.has(s.id) && s.imageDataUrl.startsWith('data:image')) {
          try {
            const img = await loadImageElement(s.imageDataUrl);
            if (!cancelled) imageCacheRef.current.set(s.id, img);
          } catch {
            // continue
          }
        }
      }));
      if (cancelled) return;

      // 1. RENDER PHOTOREALISTIC PAPER BACKGROUND
      ctx.save();
      ctx.filter = 'none';
      ctx.globalCompositeOperation = 'source-over';

      if (config.paperStyle === 'custom_photo' && config.customPaperDataUrl) {
        try {
          const bgImg = await loadImageElement(config.customPaperDataUrl);
          if (cancelled) return;
          ctx.drawImage(bgImg, 0, 0, PAGE_W, PAGE_H);
        } catch {
          ctx.fillStyle = '#faf8f2';
          ctx.fillRect(0, 0, PAGE_W, PAGE_H);
        }
      } else {
        // Base warm paper tone
        const baseGrad = ctx.createLinearGradient(0, 0, PAGE_W, PAGE_H);
        if (config.paperStyle === 'engineering_grid') {
          baseGrad.addColorStop(0, '#f9fbf9');
          baseGrad.addColorStop(1, '#eff4ef');
        } else {
          baseGrad.addColorStop(0, '#fcfaf5');
          baseGrad.addColorStop(0.5, '#f8f5ec');
          baseGrad.addColorStop(1, '#f1ede2');
        }
        ctx.fillStyle = baseGrad;
        ctx.fillRect(0, 0, PAGE_W, PAGE_H);

        // Procedural organic paper fiber grain
        const fiberRng = createSeededRng(1337);
        ctx.fillStyle = 'rgba(120, 110, 95, 0.025)';
        for (let i = 0; i < 2400; i++) {
          const fx = fiberRng() * PAGE_W;
          const fy = fiberRng() * PAGE_H;
          const fw = 1 + fiberRng() * 3;
          const fh = 1 + fiberRng() * 2;
          ctx.fillRect(fx, fy, fw, fh);
        }

        // Draw notebook rules or grid lines
        const topHeaderY = 190;
        if (config.paperStyle === 'college_ruled') {
          // Horizontal blue college-ruled lines
          ctx.strokeStyle = 'rgba(110, 165, 220, 0.45)';
          ctx.lineWidth = 1.5;
          for (let y = topHeaderY; y < PAGE_H - 90; y += config.lineSpacingPx) {
            ctx.beginPath();
            ctx.moveTo(0, y);
            ctx.lineTo(PAGE_W, y);
            ctx.stroke();
          }

          // Vertical double red margin line on the left
          ctx.strokeStyle = 'rgba(225, 105, 120, 0.48)';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(config.leftMarginBasePx - 22, 0);
          ctx.lineTo(config.leftMarginBasePx - 22, PAGE_H);
          ctx.moveTo(config.leftMarginBasePx - 16, 0);
          ctx.lineTo(config.leftMarginBasePx - 16, PAGE_H);
          ctx.stroke();
        } else if (config.paperStyle === 'engineering_grid') {
          const gridStep = Math.round(config.lineSpacingPx / 2);
          ctx.strokeStyle = 'rgba(115, 168, 145, 0.30)';
          ctx.lineWidth = 1;
          for (let y = gridStep; y < PAGE_H; y += gridStep) {
            ctx.beginPath();
            ctx.moveTo(0, y);
            ctx.lineTo(PAGE_W, y);
            ctx.stroke();
          }
          for (let x = gridStep; x < PAGE_W; x += gridStep) {
            ctx.beginPath();
            ctx.moveTo(x, 0);
            ctx.lineTo(x, PAGE_H);
            ctx.stroke();
          }
        }
      }
      ctx.restore();

      // 2. SYNTHESIZE TEXT USING MODULE 4 HIERARCHICAL 3-TIER ENGINE
      const rng = createSeededRng(config.randomSeed);
      const lastUsedSampleByText = new Map<string, string>();
      const missingCharactersSet = new Set<string>();

      const cache = new Map<string, GlyphSample[]>();
      const provider: SynthesisLookupProvider = {
        getSamples(style: HandwritingSpeed, text: string, type?: GlyphType) {
          const key = JSON.stringify([style, text, type]);
          if (!cache.has(key)) cache.set(key, glyphVault.getSamplesWithFallbackSpeed(style, text, type));
          return cache.get(key)!;
        },
      };

      const mistakeSamples = glyphVault.getMistakeSamples(config.targetSpeed);

      const source = glyphVault.hasUserSamples() ? 'user' : 'starter';
      const wrongLetters = samples.filter(s => s.source === source && s.type === 'letter' && /^[a-z]$/.test(s.text));
      const correctionRng = createSeededRng(config.randomSeed + 67);
      let t1Count = 0;
      let t2Count = 0;
      let t3Count = 0;
      let fbCount = 0;
      let mistakeCount = 0;

      const paragraphs = inputText.split('\n');
      const maxRightX = PAGE_W - 105 - Math.max(0, config.leftMarginDriftRate * 28);

      // Layout lines of SynthesizedWordUnits
      const pageLines: Array<{
        words: SynthesizedWordUnit[];
        lineIndex: number;
      }> = [];

      let globalLineIdx = 0;
      const previewWordsCollector: SynthesizedWordUnit[] = [];

      for (const para of paragraphs) {
        if (para.trim() === '') {
          pageLines.push({ words: [], lineIndex: globalLineIdx++ });
          continue;
        }

        const rawWords = para.trim().split(/\s+/);
        let currentLineWords: SynthesizedWordUnit[] = [];
        let currentLineX = config.leftMarginBasePx;

        for (const rawWord of rawWords) {
          const correct = rawWord.length >= 4 && correctionRng() * 100 < config.mistakeProbabilityPct;
          if (
            correct && config.correctionStyle === 'strike' && mistakeSamples.length > 0
          ) {
            const errSample = mistakeSamples[Math.floor(rng() * mistakeSamples.length)];
            const errUnit: SynthesizedWordUnit = {
              originalWord: `~${rawWord.slice(0, 3)}~`,
              isMistakeInjected: true,
              totalWidth: Math.round(errSample.width * config.fontSizeScale),
              tokens: [
                {
                  text: rawWord.slice(0, 3),
                  tier: 'mistake_scribble',
                  sample: errSample,
                  kerningOffset: 0,
                  rotationDeg: (rng() * 2 - 1) * config.microRotationMaxDeg,
                  scaleX: 1,
                  scaleY: 1,
                  verticalJitterPx: 0,
                },
              ],
            };
            mistakeCount++;
            if (currentLineX + errUnit.totalWidth > maxRightX && currentLineWords.length > 0) {
              pageLines.push({ words: currentLineWords, lineIndex: globalLineIdx++ });
              currentLineWords = [];
              currentLineX = config.leftMarginBasePx;
            }
            currentLineWords.push(errUnit);
            currentLineX += errUnit.totalWidth + config.wordSpacingPx;
          }

          const synthUnit = synthesizeWordHierarchical(rawWord, provider, {
            targetSpeed: config.targetSpeed,
            fastKerningOverlapPx: config.fastKerningOverlapPx,
            microRotationMaxDeg: config.microRotationMaxDeg,
            microScaleJitter: config.microScaleJitter,
            rng,
            lastUsedSampleByText,
            missingCharactersSet,
          });

          if (correct && config.correctionStyle === 'erase') {
            const choices = wrongLetters.filter(s => s.text !== rawWord[0]);
            if (choices.length) {
              synthUnit.erasedLetter = choices[Math.floor(correctionRng() * choices.length)];
              mistakeCount++;
            }
          }

          const availableWidth = maxRightX - config.leftMarginBasePx;
          const intrinsicWidth = synthUnit.totalWidth * config.fontSizeScale;
          if (intrinsicWidth > availableWidth) {
            // Break unusually long tokens instead of letting them run off the paper.
            let part: SynthesizedWordUnit = { ...synthUnit, tokens: [], totalWidth: 0 };
            for (const tok of synthUnit.tokens) {
              const width = Math.ceil(((tok.sample?.width ?? 34) * tok.scaleX + tok.kerningOffset) * config.fontSizeScale);
              if (part.totalWidth + width > availableWidth && part.tokens.length) {
                currentLineWords.push(part);
                pageLines.push({ words: currentLineWords, lineIndex: globalLineIdx++ });
                currentLineWords = [];
                part = { originalWord: rawWord, tokens: [], totalWidth: 0 };
              } else if (!part.tokens.length && currentLineWords.length) {
                pageLines.push({ words: currentLineWords, lineIndex: globalLineIdx++ });
                currentLineWords = [];
              }
              part.tokens.push(tok);
              part.totalWidth += width;
            }
            currentLineWords = [part];
            currentLineX = config.leftMarginBasePx + part.totalWidth + config.wordSpacingPx;
            continue;
          }
          const scaledWordWidth = Math.round(intrinsicWidth);
          synthUnit.totalWidth = scaledWordWidth;

          for (const tok of synthUnit.tokens) {
            if (tok.tier === 'tier1_word') t1Count++;
            else if (tok.tier === 'tier2_ligature') t2Count++;
            else if (tok.tier === 'tier3_character') t3Count++;
            else if (tok.tier === 'fallback_procedural') fbCount++;
          }

          if (previewWordsCollector.length < 28) {
            previewWordsCollector.push(synthUnit);
          }

          if (currentLineX + scaledWordWidth > maxRightX && currentLineWords.length > 0) {
            pageLines.push({ words: currentLineWords, lineIndex: globalLineIdx++ });
            currentLineWords = [synthUnit];
            currentLineX = config.leftMarginBasePx + scaledWordWidth + config.wordSpacingPx;
          } else {
            currentLineWords.push(synthUnit);
            currentLineX += scaledWordWidth + config.wordSpacingPx;
          }
        }

        if (currentLineWords.length > 0) {
          pageLines.push({ words: currentLineWords, lineIndex: globalLineIdx++ });
        }
      }

      setTierStats({
        tier1Words: t1Count,
        tier2Ligatures: t2Count,
        tier3Characters: t3Count,
        proceduralFallbacks: fbCount,
        injectedMistakes: mistakeCount,
        missingChars: Array.from(missingCharactersSet),
      });
      setSampleTokensPreview(previewWordsCollector);

      const paper = document.createElement('canvas');
      paper.width = PAGE_W;
      paper.height = PAGE_H;
      paper.getContext('2d')!.drawImage(canvas, 0, 0);
      const linesPerPage = Math.floor((PAGE_H - 90 - 190) / config.lineSpacingPx) + 1;
      const pages = Math.max(1, Math.ceil(pageLines.length / linesPerPage));
      // Repaint on demand, keeping only one page of pixel buffers in memory.
      const paint = (ctx: CanvasRenderingContext2D, page: number) => {
        ctx.drawImage(paper, 0, 0);
        const rng = createSeededRng(config.randomSeed + 31 * page);
        const inkLayerCanvas = document.createElement('canvas');
        inkLayerCanvas.width = PAGE_W;
        inkLayerCanvas.height = PAGE_H;
        const inkCtx = inkLayerCanvas.getContext('2d')!;

        const topBaselineStart = 190;

        const start = page * linesPerPage;
        for (let i = 0; i < linesPerPage && start + i < pageLines.length; i++) {
          const lineObj = pageLines[start + i];
          const baseLineY = topBaselineStart + i * config.lineSpacingPx;
          if (baseLineY > PAGE_H - 75) break;

          // Progressive Left-Margin Drift + Random Jitter
          const progressiveCreep =
            i * config.leftMarginDriftRate + (rng() * 2 - 1) * (config.targetSpeed === 'very_fast' ? 9 : 4);
          let cursorX = config.leftMarginBasePx + progressiveCreep;

          // Overall Line Tilt Angle (±0.8 deg in normal, ±2.2 deg in very_fast)
          const lineTiltRad = (((rng() * 2 - 1) * config.lineTiltMaxDeg) * Math.PI) / 180;

          inkCtx.save();
          inkCtx.translate(config.leftMarginBasePx, baseLineY);
          inkCtx.rotate(lineTiltRad);
          inkCtx.translate(-config.leftMarginBasePx, -baseLineY);

          for (const wordUnit of lineObj.words) {
            const trace = wordUnit.erasedLetter;
            const wrongImage = trace && imageCacheRef.current.get(trace.id);
            if (trace && wrongImage) {
              erasedTrace(inkCtx, wrongImage, trace.baselineOffset, cursorX, baseLineY, config.fontSizeScale, rng);
            }
            // Subtle ink pressure drop-off cyclic variation across words
            const pressureAlpha =
              1 -
              config.inkPressureDropoff *
                (0.5 + 0.5 * Math.sin(cursorX * 0.008 + i * 1.7));

            for (let tIdx = 0; tIdx < wordUnit.tokens.length; tIdx++) {
              const tok = wordUnit.tokens[tIdx];
              cursorX += tok.kerningOffset * config.fontSizeScale;

              // 1D Perlin/Harmonic Baseline Wave Drift at current X position
              const waveOffsetY = computeOrganicBaselineWave(
                cursorX,
                i,
                config.baselineWaveAmplitudePx,
                config.baselineWaveFrequency,
                config.randomSeed
              );

              const targetBaselineY = baseLineY + waveOffsetY + tok.verticalJitterPx;

              inkCtx.save();
              inkCtx.globalAlpha = Math.max(0.55, Math.min(1, pressureAlpha));

              // Micro-Warp per glyph (rotation & scale jitter around the writing baseline)
              inkCtx.translate(cursorX, targetBaselineY);
              inkCtx.rotate((tok.rotationDeg * Math.PI) / 180);
              inkCtx.scale(
                tok.scaleX * config.fontSizeScale,
                tok.scaleY * config.fontSizeScale
              );

              if (tok.sample && imageCacheRef.current.has(tok.sample.id)) {
                const imgEl = imageCacheRef.current.get(tok.sample.id)!;
                // CRITICAL: Draw glyph at Y = -sample.baselineOffset so its stored baseline sits strictly on targetBaselineY!
                // Descenders (g, y, p, j, q) have height > baselineOffset and naturally hang below Y=0.
                inkCtx.drawImage(imgEl, 0, -tok.sample.baselineOffset);
                inkCtx.restore();
                cursorX += tok.sample.width * tok.scaleX * config.fontSizeScale;
              } else {
                // Live Organic Stroke-Warped Fallback matching user's exact extracted ink color & stroke thickness
                const [ir, ig, ib] = resolvedInkRgb;
                inkCtx.fillStyle = `rgb(${ir}, ${ig}, ${ib})`;
                inkCtx.font = "34px Kalam, cursive";
                inkCtx.textBaseline = 'alphabetic';
                inkCtx.fillText(tok.text, 0, 0);
                const measuredW = Math.max(12, inkCtx.measureText(tok.text).width);
                inkCtx.restore();
                cursorX += measuredW * tok.scaleX * config.fontSizeScale;
              }
            }

            // Word spacing with slight organic jitter
            const wordSpaceJitter = 1 + (rng() * 2 - 1) * 0.18;
            cursorX += config.wordSpacingPx * wordSpaceJitter;
          }

          inkCtx.restore();
        }

        // Recolor the ink layer to the user's selected ink RGB while preserving smooth extracted alpha
        inkCtx.globalCompositeOperation = 'source-in';
        inkCtx.fillStyle = 'rgb(' + resolvedInkRgb.join(',') + ')';
        inkCtx.fillRect(0, 0, PAGE_W, PAGE_H);

        // 4. COMPOSITE INK LAYER ONTO PAPER WITH MULTIPLY INK-ABSORPTION & CAMERA LENS SOFTNESS
        ctx.save();
        ctx.globalCompositeOperation = 'multiply';
        if (config.cameraLensBlurPx > 0) {
          ctx.filter = `blur(${config.cameraLensBlurPx}px)`;
        }
        ctx.drawImage(inkLayerCanvas, 0, 0);
        ctx.restore();

        // 5. OPTIONAL DESK-LAMP LIGHTING VIGNETTE GRADIENT
        if (config.lightingVignetteIntensity > 0) {
          ctx.save();
          ctx.globalCompositeOperation = 'multiply';
          const radGrad = ctx.createRadialGradient(
            PAGE_W * 0.38,
            PAGE_H * 0.28,
            PAGE_W * 0.2,
            PAGE_W * 0.5,
            PAGE_H * 0.5,
            PAGE_H * 0.82
          );
          radGrad.addColorStop(0, 'rgba(255, 253, 248, 1)');
          radGrad.addColorStop(
            0.65,
            `rgba(244, 239, 228, ${1 - config.lightingVignetteIntensity * 0.12})`
          );
          radGrad.addColorStop(
            1,
            `rgba(185, 176, 160, ${1 - config.lightingVignetteIntensity * 0.45})`
          );
          ctx.fillStyle = radGrad;
          ctx.fillRect(0, 0, PAGE_W, PAGE_H);
          ctx.restore();
        }
      };
      painter.current = paint;
      const current = Math.min(pageIndex, pages - 1);
      paint(ctx, current);
      setPageCount(pages);
      setPageIndex(current);
      setReady(true);
    };

    renderPage();

    return () => {
      cancelled = true;
    };
  }, [inputText, config, samples, resolvedInkRgb, pageIndex]);

  const handleExportPNG = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const link = document.createElement('a');
    link.download = `RealScribe_${config.targetSpeed}_${Date.now()}.png`;
    link.href = canvas.toDataURL('image/png');
    link.click();
  };

  const handleExportPDF = async () => {
    const { jsPDF } = await import('jspdf');
    const paint = painter.current;
    if (!paint) return;
    const canvas = document.createElement('canvas');
    canvas.width = 1480;
    canvas.height = 2093;
    const pdf = new jsPDF({
      orientation: 'portrait',
      unit: 'mm',
      format: 'a4',
    });
    for (let page = 0; page < pageCount; page++) {
      if (page) pdf.addPage();
      paint(canvas.getContext('2d')!, page);
      pdf.addImage(canvas.toDataURL('image/jpeg', 0.95), 'JPEG', 0, 0, 210, 297);
    }
    pdf.save(`RealScribe_${config.targetSpeed}_${Date.now()}.pdf`);
  };

  return (
    <div className="space-y-6">
      {/* Synthesis Telemetry & N-Gram Decomposition Summary Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 flex-wrap">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-lg font-bold text-slate-900">
              Writing desk
            </h2>
            <span className="text-xs text-slate-500 font-mono">
              A4 preview
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600 font-mono tabular-nums">
            <span>
              Whole words <strong className="text-slate-900">{tierStats.tier1Words}</strong>
            </span>
            <span>·</span>
            <span>
              Letter groups{' '}
              <strong className="text-indigo-700">{tierStats.tier2Ligatures}</strong>
            </span>
            <span>·</span>
            <span>
              Letters{' '}
              <strong className="text-emerald-700">{tierStats.tier3Characters}</strong>
            </span>
            <span>·</span>
            <span>
              Corrections{' '}
              <strong className="text-amber-700">{tierStats.injectedMistakes}</strong>
            </span>
            {tierStats.proceduralFallbacks > 0 && (
              <>
                <span>·</span>
                <span className="text-rose-600">
                  Missing characters <strong>{tierStats.proceduralFallbacks}</strong> (Missing:{' '}
                  {tierStats.missingChars.join(' ')})
                </span>
              </>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => setShowTierInspector((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-800 bg-slate-100 border border-slate-300 rounded-lg hover:bg-slate-200 transition-colors whitespace-nowrap shrink-0"
          >
            <Layers className="w-3.5 h-3.5" />
            {showTierInspector ? 'Hide samples' : 'Inspect samples'}
          </button>

          <button
            type="button"
            onClick={() =>
              setConfig((prev) => ({
                ...prev,
                randomSeed: Math.floor(Math.random() * 90000) + 1000,
              }))
            }
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-800 bg-slate-100 border border-slate-300 rounded-lg hover:bg-slate-200 transition-colors whitespace-nowrap shrink-0"
          >
            <Shuffle className="w-3.5 h-3.5" />
            Shuffle writing
          </button>

          <button
            type="button"
            disabled={!ready}
            onClick={handleExportPNG}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" />
            Export PNG
          </button>

          <button
            type="button"
            disabled={!ready}
            onClick={handleExportPDF}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-indigo-600 rounded-lg hover:bg-indigo-500 transition-colors whitespace-nowrap shrink-0"
          >
            <FileText className="w-3.5 h-3.5" />
            Export Print PDF
          </button>
        </div>
      </div>

      {/* Collapsible Hierarchical samples Drawer */}
      {showTierInspector && (
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-slate-900">
              Live 3-Tier Hierarchical Word Decomposition (First {sampleTokensPreview.length} Words)
            </h3>
            <div className="flex items-center gap-4 text-xs text-slate-600">
              <span>
                <strong className="text-slate-900">T1:</strong> Exact Whole Word
              </span>
              <span>·</span>
              <span>
                <strong className="text-indigo-700">T2:</strong> Greedy 3-gram / 2-gram Ligature
              </span>
              <span>·</span>
              <span>
                <strong className="text-emerald-700">T3:</strong> Non-Repeating Character Variation
              </span>
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            {sampleTokensPreview.map((wordUnit, idx) => (
              <div
                key={idx}
                className="border border-slate-200 rounded-lg px-2.5 py-1.5 bg-slate-50 flex items-center gap-1 text-xs font-mono"
              >
                {wordUnit.tokens.map((tok, tIdx) => (
                  <React.Fragment key={tIdx}>
                    {tIdx > 0 && <span className="text-slate-400">+</span>}
                    <span
                      className={
                        tok.tier === 'tier1_word'
                          ? 'font-bold text-slate-900 underline decoration-slate-400'
                          : tok.tier === 'tier2_ligature'
                          ? 'font-semibold text-indigo-700'
                          : tok.tier === 'tier3_character'
                          ? 'text-emerald-700'
                          : 'text-rose-600'
                      }
                      title={`${tok.tier} (sample: ${tok.sample?.id || 'fallback'})`}
                    >
                      [{tok.text}]
                    </span>
                  </React.Fragment>
                ))}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Missing Characters Live Alert Banner */}
      {tierStats.missingChars.length > 0 && samples.some(s => s.source === 'user') && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 text-xs text-amber-900">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
            <span>
              <strong>Using a fallback for </strong>
              <span className="font-mono">{tierStats.missingChars.join(' ')}</span>
              . Draw missing characters in the library or add more scans.
            </span>
          </div>
        </div>
      )}

      {/* Main Two-Column Split: Left Controls & Manuscript Input vs. Right High-Res A4 Page Canvas */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left Column: Manuscript Editor & Real-Time Physics Sliders */}
        <div className="lg:col-span-5 space-y-5">
          {/* Manuscript Input Card */}
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
            <div className="flex items-center justify-between">
              <label
                htmlFor="manuscript-textarea"
                className="text-sm font-bold text-slate-900"
              >
                Your text
              </label>
              <div className="flex items-center gap-2 text-xs text-slate-500">
                <button
                  type="button"
                  onClick={() =>
                    setInputText(
                      'thinking and writing banana minimum everything through the bright morning weather!\n\nPacking twelve boxes of quartz, vinyl, and jade while checking descender physics on g, y, p, j, q.'
                    )
                  }
                  className="text-indigo-600 hover:underline font-medium"
                >
                  Try sample text
                </button>
              </div>
            </div>

            <textarea
              id="manuscript-textarea"
              rows={7}
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              placeholder="Type or paste custom text (even multiple paragraphs long)..."
              className="w-full p-3 text-xs leading-relaxed border border-slate-300 rounded-lg bg-slate-50/50 focus:bg-white focus:outline-none focus:border-slate-900 font-sans"
            />

            {/* Speed Mode Selector */}
            <div className="pt-1">
              <div className="text-xs font-semibold text-slate-700 mb-1.5">
                Writing speed
              </div>
              <div className="grid grid-cols-3 gap-2">
                {(['normal', 'fast', 'very_fast'] as HandwritingSpeed[]).map((spd) => (
                  <button
                    key={spd}
                    type="button"
                    onClick={() => handleSelectSpeed(spd)}
                    className={`px-3 py-2 text-xs font-semibold rounded-lg border transition-colors whitespace-nowrap ${
                      config.targetSpeed === spd
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    {spd === 'normal'
                      ? 'Normal'
                      : spd === 'fast'
                      ? 'Fast'
                      : 'Very fast'}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Anti-Computer Physics Sliders Card */}
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="flex items-center gap-2 border-b border-slate-100 pb-2.5">
              <Sliders className="w-4 h-4 text-slate-700" />
              <h3 className="text-sm font-bold text-slate-900">
                Handwriting variation
              </h3>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {/* 1D Perlin/Sine Baseline Wave Drift */}
              <div>
                <div className="flex justify-between text-xs mb-1">
                  <span className="font-medium text-slate-700">Baseline drift</span>
                  <span className="font-mono text-slate-600 tabular-nums">
                    ±{config.baselineWaveAmplitudePx.toFixed(1)}px
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={8}
                  step={0.2}
                  aria-label="Baseline drift"
                  value={config.baselineWaveAmplitudePx}
                  onChange={(e) =>
                    setConfig((p) => ({ ...p, baselineWaveAmplitudePx: Number(e.target.value) }))
                  }
                  className="w-full accent-slate-900"
                />
              </div>

              {/* Line Tilt Variance */}
              <div>
                <div className="flex justify-between text-xs mb-1">
                  <span className="font-medium text-slate-700">Line Angle Tilt Variance</span>
                  <span className="font-mono text-slate-600 tabular-nums">
                    ±{config.lineTiltMaxDeg.toFixed(1)}°
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={3.5}
                  step={0.1}
                  aria-label="Line Angle Tilt Variance"
                  value={config.lineTiltMaxDeg}
                  onChange={(e) =>
                    setConfig((p) => ({ ...p, lineTiltMaxDeg: Number(e.target.value) }))
                  }
                  className="w-full accent-slate-900"
                />
              </div>

              {/* Left-Margin Progressive Drift */}
              <div>
                <div className="flex justify-between text-xs mb-1">
                  <span className="font-medium text-slate-700">Left-Margin Creep Rate</span>
                  <span className="font-mono text-slate-600 tabular-nums">
                    {config.leftMarginDriftRate.toFixed(1)}px/line
                  </span>
                </div>
                <input
                  type="range"
                  min={-3}
                  max={5}
                  step={0.05}
                  aria-label="Left-Margin Creep Rate"
                  value={config.leftMarginDriftRate}
                  onChange={(e) =>
                    setConfig((p) => ({ ...p, leftMarginDriftRate: Number(e.target.value) }))
                  }
                  className="w-full accent-slate-900"
                />
              </div>

              {/* Fast Cursive Kerning Overlap */}
              <div>
                <div className="flex justify-between text-xs mb-1">
                  <span className="font-medium text-slate-700">Fast Stroke Join Overlap</span>
                  <span className="font-mono text-slate-600 tabular-nums">
                    {config.fastKerningOverlapPx.toFixed(1)}px
                  </span>
                </div>
                <input
                  type="range"
                  min={-6}
                  max={4}
                  step={0.5}
                  aria-label="Fast Stroke Join Overlap"
                  value={config.fastKerningOverlapPx}
                  onChange={(e) =>
                    setConfig((p) => ({ ...p, fastKerningOverlapPx: Number(e.target.value) }))
                  }
                  className="w-full accent-slate-900"
                />
              </div>

              {/* Micro-Rotation Per Glyph */}
              <div>
                <div className="flex justify-between text-xs mb-1">
                  <span className="font-medium text-slate-700">Glyph Micro-Rotation</span>
                  <span className="font-mono text-slate-600 tabular-nums">
                    ±{config.microRotationMaxDeg.toFixed(1)}°
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={4.5}
                  step={0.1}
                  aria-label="Glyph Micro-Rotation"
                  value={config.microRotationMaxDeg}
                  onChange={(e) =>
                    setConfig((p) => ({ ...p, microRotationMaxDeg: Number(e.target.value) }))
                  }
                  className="w-full accent-slate-900"
                />
              </div>

              {/* Micro-Scale Jitter */}
              <div>
                <div className="flex justify-between text-xs mb-1">
                  <span className="font-medium text-slate-700">X/Y Scale Jitter</span>
                  <span className="font-mono text-slate-600 tabular-nums">
                    {(1 - config.microScaleJitter).toFixed(2)}x–{(1 + config.microScaleJitter).toFixed(2)}x
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={0.1}
                  step={0.005}
                  aria-label="X/Y Scale Jitter"
                  value={config.microScaleJitter}
                  onChange={(e) =>
                    setConfig((p) => ({ ...p, microScaleJitter: Number(e.target.value) }))
                  }
                  className="w-full accent-slate-900"
                />
              </div>

              <label className="text-xs font-medium text-slate-700 sm:col-span-2">
                Corrections
                <select className="mx-2 rounded border border-slate-200 px-2 py-1" value={config.correctionStyle}
                  onChange={e => setConfig(p => ({ ...p, correctionStyle: e.target.value as PagePhysicsConfig['correctionStyle'] }))}>
                  <option value="erase">Erase and rewrite</option>
                  <option value="strike">Cross out</option>
                </select>
                <span className="text-slate-500">Set the rate to zero for clean writing.</span>
              </label>
              <div>
                <div className="flex justify-between text-xs mb-1">
                  <span className="font-medium text-slate-700">Correction rate</span>
                  <span className="font-mono text-slate-600 tabular-nums">
                    {config.mistakeProbabilityPct.toFixed(1)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={15}
                  step={0.5}
                  aria-label="Correction rate"
                  value={config.mistakeProbabilityPct}
                  onChange={(e) =>
                    setConfig((p) => ({ ...p, mistakeProbabilityPct: Number(e.target.value) }))
                  }
                  className="w-full accent-slate-900"
                />
              </div>

              {/* Glyph Scale / Font Size */}
              <div>
                <div className="flex justify-between text-xs mb-1">
                  <span className="font-medium text-slate-700">Handwriting Size Scale</span>
                  <span className="font-mono text-slate-600 tabular-nums">
                    {Math.round(config.fontSizeScale * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0.75}
                  max={1.45}
                  step={0.05}
                  aria-label="Handwriting Size Scale"
                  value={config.fontSizeScale}
                  onChange={(e) =>
                    setConfig((p) => ({ ...p, fontSizeScale: Number(e.target.value) }))
                  }
                  className="w-full accent-slate-900"
                />
              </div>
            </div>
          </div>

          {/* Photorealistic Paper & Camera Optics Card */}
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="flex items-center gap-2 border-b border-slate-100 pb-2.5">
              <Eye className="w-4 h-4 text-slate-700" />
              <h3 className="text-sm font-bold text-slate-900">
                Paper and lighting
              </h3>
            </div>

            {/* Paper Surface Picker */}
            <div>
              <div className="text-xs font-semibold text-slate-700 mb-1.5">Paper Substrate</div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {(
                  [
                    { id: 'college_ruled', label: 'College Ruled' },
                    { id: 'blank_textured', label: 'Textured Blank' },
                    { id: 'engineering_grid', label: 'Graph Grid' },
                    { id: 'custom_photo', label: 'Custom Photo' },
                  ] as Array<{ id: PaperBackgroundStyle; label: string }>
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      if (item.id === 'custom_photo' && !config.customPaperDataUrl) {
                        customPaperInputRef.current?.click();
                      } else {
                        setConfig((p) => ({ ...p, paperStyle: item.id }));
                      }
                    }}
                    className={`px-2.5 py-2 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap ${
                      config.paperStyle === item.id
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
              <input
                ref={customPaperInputRef}
                type="file"
                accept="image/*"
                onChange={handleUploadCustomPaper}
                className="hidden"
              />
              {config.paperStyle === 'custom_photo' && (
                <button
                  type="button"
                  onClick={() => customPaperInputRef.current?.click()}
                  className="mt-2 inline-flex items-center gap-1.5 text-xs text-indigo-600 font-medium hover:underline"
                >
                  <Upload className="w-3.5 h-3.5" />
                  Replace Uploaded Blank Notebook Page Photo
                </button>
              )}
            </div>

            {/* Ink Pigment Selection */}
            <div>
              <div className="text-xs font-semibold text-slate-700 mb-1.5">
                Multiply-Blended Ink Pigment
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {(
                  [
                    { id: 'extracted', label: 'Auto-Extracted RGB' },
                    { id: 'ballpoint_blue', label: 'Ballpoint Blue' },
                    { id: 'obsidian_black', label: 'Gel Black' },
                    { id: 'graphite_pencil', label: '2B Graphite' },
                    { id: 'custom', label: 'Custom Hex' },
                  ] as const
                ).map((ink) => (
                  <button
                    key={ink.id}
                    type="button"
                    onClick={() => setConfig((p) => ({ ...p, inkColorMode: ink.id }))}
                    className={`px-2.5 py-1.5 text-xs font-medium rounded-lg border transition-colors ${
                      config.inkColorMode === ink.id
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    {ink.label}
                  </button>
                ))}
                {config.inkColorMode === 'custom' && (
                  <input
                    type="color"
                    value={config.customInkHex}
                    aria-label="Custom ink hex color"
                    onChange={(e) => setConfig((p) => ({ ...p, customInkHex: e.target.value }))}
                    className="w-8 h-7 rounded cursor-pointer border border-slate-300"
                  />
                )}
              </div>
            </div>

            {/* Camera Optics Sliders */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-1">
              <div>
                <div className="flex justify-between text-xs mb-1">
                  <span className="font-medium text-slate-700">Desk-Lamp Vignette</span>
                  <span className="font-mono text-slate-600 tabular-nums">
                    {Math.round(config.lightingVignetteIntensity * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  aria-label="Desk-Lamp Vignette"
                  value={config.lightingVignetteIntensity}
                  onChange={(e) =>
                    setConfig((p) => ({ ...p, lightingVignetteIntensity: Number(e.target.value) }))
                  }
                  className="w-full accent-slate-900"
                />
              </div>

              <div>
                <div className="flex justify-between text-xs mb-1">
                  <span className="font-medium text-slate-700">Ink Pressure Drop</span>
                  <span className="font-mono text-slate-600 tabular-nums">
                    {Math.round(config.inkPressureDropoff * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={0.45}
                  step={0.02}
                  aria-label="Ink Pressure Drop"
                  value={config.inkPressureDropoff}
                  onChange={(e) =>
                    setConfig((p) => ({ ...p, inkPressureDropoff: Number(e.target.value) }))
                  }
                  className="w-full accent-slate-900"
                />
              </div>

              <div>
                <div className="flex justify-between text-xs mb-1">
                  <span className="font-medium text-slate-700">Lens Softness</span>
                  <span className="font-mono text-slate-600 tabular-nums">
                    {config.cameraLensBlurPx.toFixed(2)}px
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={1.2}
                  step={0.1}
                  aria-label="Lens Softness"
                  value={config.cameraLensBlurPx}
                  onChange={(e) =>
                    setConfig((p) => ({ ...p, cameraLensBlurPx: Number(e.target.value) }))
                  }
                  className="w-full accent-slate-900"
                />
              </div>
            </div>
          </div>
        </div>

        {/* Right Column: High-Resolution A4 Page Viewport */}
        <div className="lg:col-span-7 bg-slate-900 rounded-xl p-4 sm:p-6 border border-slate-800 flex flex-col items-center">
          <div className="w-full flex items-center justify-between text-xs text-slate-300 mb-3 px-1">
            <span className="font-medium">
              <button className="disabled:opacity-40" disabled={!pageIndex} onClick={() => setPageIndex(pageIndex - 1)}>Previous</button>
              <span className="mx-3">Page {pageIndex + 1} of {pageCount}</span>
              <button className="disabled:opacity-40" disabled={pageIndex + 1 >= pageCount} onClick={() => setPageIndex(pageIndex + 1)}>Next</button>
            </span>
            <span className="font-mono text-slate-400">
              1480 × 2093 px · Speed: {config.targetSpeed.replace('_', ' ')}
            </span>
          </div>

          <div className="w-full max-w-[680px] shadow-2xl rounded-sm overflow-hidden bg-[#faf8f2] border border-slate-700">
            <canvas
              ref={canvasRef}
              width={1480}
              height={2093}
              data-testid="compositor-page-canvas"
              className="w-full h-auto block"
            />
          </div>
        </div>
      </div>
    </div>
  );
};
