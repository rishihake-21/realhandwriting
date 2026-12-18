import React, { useRef, useState } from 'react';
import {
  Upload,
  Play,
  Pause,
  Sparkles,
  CheckCircle2,
  AlertCircle,
  Ruler,
  Layers,
  Trash2,
  Eye,
  Cpu,
} from 'lucide-react';
import {
  GeminiLineExtractionResult,
  GlyphSample,
  HandwritingSpeed,
  UploadedHandwritingSheet,
} from '../types';
import {
  alignLineStripWithTranscript,
  cropGlyphSamplesFromLineStrip,
  generateDemoHandwritingSheets,
  preprocessHandwritingSheet,
} from '../utils/canvasPreprocessor';
import { glyphVault } from '../db/GlyphVaultDB';

interface UploadAndExtractorProps {
  sheets: UploadedHandwritingSheet[];
  setSheets: React.Dispatch<React.SetStateAction<UploadedHandwritingSheet[]>>;
  onVaultUpdated: () => void;
  onNavigateToCompositor: () => void;
}

export const UploadAndExtractor: React.FC<UploadAndExtractorProps> = ({
  sheets,
  setSheets,
  onVaultUpdated,
  onNavigateToCompositor,
}) => {
  const [selectedSpeedTag, setSelectedSpeedTag] = useState<HandwritingSpeed>('normal');
  const [isPreprocessing, setIsPreprocessing] = useState(false);
  const [isExtracting, setIsExtracting] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const pauseRef = useRef(false);

  const [progressInfo, setProgressInfo] = useState<{
    currentLine: number;
    totalLines: number;
    activeSheetName: string;
    lastTranscription: string;
  }>({
    currentLine: 0,
    totalLines: 0,
    activeSheetName: '',
    lastTranscription: '',
  });

  const [liveFeedSamples, setLiveFeedSamples] = useState<GlyphSample[]>([]);
  const [activePreviewSheetId, setActivePreviewSheetId] = useState<string | null>(null);
  const [showRulerOverlay, setShowRulerOverlay] = useState(true);
  const [extractionStatusNote, setExtractionStatusNote] = useState<string>('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;

    setIsPreprocessing(true);
    setExtractionStatusNote('Running Step 2A Soft-Alpha Ink Extraction & Step 2B Horizontal Line Slicing...');

    const newSheets: UploadedHandwritingSheet[] = [];
    const fileArray = Array.from(files).slice(0, 20);

    for (let i = 0; i < fileArray.length; i++) {
      const file = fileArray[i];
      const dataUrl = await new Promise<string>((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.readAsDataURL(file);
      });

      const sheetId = `sheet_${Date.now()}_${i}`;
      const processed = await preprocessHandwritingSheet(
        sheetId,
        file.name,
        selectedSpeedTag,
        dataUrl
      );
      newSheets.push(processed);
    }

    setSheets((prev) => {
      const combined = [...prev, ...newSheets];
      if (!activePreviewSheetId && combined.length > 0) {
        setActivePreviewSheetId(newSheets[0].id);
      }
      return combined;
    });
    setIsPreprocessing(false);
    setExtractionStatusNote(
      `Preprocessed ${newSheets.length} handwriting sheet(s) into clean transparent ink strips with 0–1000 calibration rulers.`
    );
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleUpdateLineTranscription = (sheetId: string, lineIdx: number, text: string) => {
    setSheets((prev) =>
      prev.map((s) => {
        if (s.id !== sheetId) return s;
        return {
          ...s,
          slicedLines: s.slicedLines.map((l, idx) =>
            idx === lineIdx
              ? {
                  ...l,
                  transcription: text,
                  status: l.status === 'error' ? ('ready' as const) : l.status,
                  errorMessage: undefined,
                }
              : l
          ),
        };
      })
    );
  };

  const handleLoadDemoCalibrationSheets = async () => {
    setIsPreprocessing(true);
    setExtractionStatusNote(
      'Generating 3 multi-speed calibration photos (Normal, Fast, Very Fast) and running Step 2A/2B/2C preprocessor...'
    );

    const demoSpecs = generateDemoHandwritingSheets();
    const newSheets: UploadedHandwritingSheet[] = [];

    for (let i = 0; i < demoSpecs.length; i++) {
      const spec = demoSpecs[i];
      const sheetId = `demo_sheet_${Date.now()}_${i}`;
      const processed = await preprocessHandwritingSheet(
        sheetId,
        spec.name,
        spec.style,
        spec.dataUrl
      );
      // Issue 4 Fix: Assign ground truth ONLY when slicedLines.length === groundTruthLines.length
      if (processed.slicedLines.length === spec.groundTruthLines.length) {
        processed.slicedLines = processed.slicedLines.map((line, idx) => ({
          ...line,
          transcription: spec.groundTruthLines[idx],
        }));
      }
      newSheets.push(processed);
    }

    setSheets((prev) => [...prev, ...newSheets]);
    if (newSheets.length > 0) {
      setActivePreviewSheetId(newSheets[0].id);
    }
    setIsPreprocessing(false);
    setExtractionStatusNote(
      'Loaded 3 multi-speed calibration sheets (Normal, Fast, Very Fast) with Soft-Alpha ink extraction and 0–1000 precision rulers.'
    );
  };

  const runExtractionPipeline = async (mode: 'gemini_vision' | 'local_cv') => {
    if (sheets.length === 0) return;

    setIsExtracting(true);
    setIsPaused(false);
    pauseRef.current = false;

    const allLines: Array<{ sheet: UploadedHandwritingSheet; lineIndex: number }> = [];
    for (const s of sheets) {
      s.slicedLines.forEach((_, idx) => {
        allLines.push({ sheet: s, lineIndex: idx });
      });
    }

    setProgressInfo({
      currentLine: 0,
      totalLines: allLines.length,
      activeSheetName: sheets[0].name,
      lastTranscription: '',
    });

    // Issue 2 Fix: Circuit breaker so after one API failure the loop stops calling Gemini
    let geminiError: string | null = null;
    let extractedLinesCount = 0;
    let skippedLinesCount = 0;

    for (let step = 0; step < allLines.length; step++) {
      while (pauseRef.current) {
        await new Promise((r) => setTimeout(r, 200));
      }

      const { sheet, lineIndex } = allLines[step];
      const lineStrip = sheet.slicedLines[lineIndex];
      const userTranscript = lineStrip.transcription?.trim() || '';

      setProgressInfo({
        currentLine: step + 1,
        totalLines: allLines.length,
        activeSheetName: sheet.name,
        lastTranscription: userTranscript || 'Analyzing line strip...',
      });

      let extractionResult: GeminiLineExtractionResult | null = null;
      let usedAlignedSnapRadius = false;
      let lineErrorReason: string | undefined;

      if (mode === 'gemini_vision') {
        if (!geminiError) {
          try {
            const response = await fetch('/api/extract-line', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                imageDataUrl: lineStrip.rulerAnnotatedDataUrl,
                styleHint: lineStrip.style,
              }),
            });

            if (!response.ok) {
              const errJson = await response.json().catch(() => ({}));
              throw new Error(errJson.error || `HTTP ${response.status}`);
            }
            const apiData: GeminiLineExtractionResult = await response.json();
            // Explicit precedence: user-typed text overrides Gemini transcription if provided
            if (userTranscript && apiData.line_transcription !== userTranscript) {
              extractionResult = await alignLineStripWithTranscript(lineStrip, userTranscript);
              usedAlignedSnapRadius = true;
            } else {
              extractionResult = apiData;
              usedAlignedSnapRadius = false;
            }
          } catch (err: any) {
            geminiError = err?.message || 'Gemini Vision request failed';
          }
        }

        // If Gemini failed (circuit breaker tripped), only proceed if user-typed transcript exists
        if (!extractionResult) {
          if (userTranscript) {
            extractionResult = await alignLineStripWithTranscript(lineStrip, userTranscript);
            usedAlignedSnapRadius = true;
          } else {
            lineErrorReason = `Skipped (No user transcript & Gemini unavailable: ${geminiError})`;
          }
        }
      } else {
        // Local Ink-Driven Forced Alignment mode:
        // Precedence: 1. user-typed text -> 2. Gemini transcribeOnly (if API key available & not tripped) -> 3. skip line with status: 'error'
        let resolvedTranscript = userTranscript;

        if (!resolvedTranscript && !geminiError) {
          try {
            const response = await fetch('/api/extract-line', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                imageDataUrl: lineStrip.rulerAnnotatedDataUrl,
                styleHint: lineStrip.style,
                transcribeOnly: true,
              }),
            });
            if (!response.ok) {
              const errJson = await response.json().catch(() => ({}));
              throw new Error(errJson.error || `HTTP ${response.status}`);
            }
            const data = await response.json();
            resolvedTranscript = (data.line_transcription || '').trim();
          } catch (err: any) {
            geminiError = err?.message || 'Gemini transcription unavailable';
          }
        }

        if (resolvedTranscript) {
          extractionResult = await alignLineStripWithTranscript(lineStrip, resolvedTranscript);
          usedAlignedSnapRadius = true;
        } else {
          lineErrorReason =
            'Skipped: No transcript provided. Type the line transcript below or configure GEMINI_API_KEY.';
        }
      }

      if (extractionResult && extractionResult.line_transcription.trim()) {
        // Issue 1 Fix: Lower snapRadiusPx from 12 to 2 for Viterbi-aligned results so second snap pass doesn't drift into adjacent glyphs
        const snapRadiusPx = usedAlignedSnapRadius ? 2 : 12;
        const rawSamples = await cropGlyphSamplesFromLineStrip(
          lineStrip,
          extractionResult,
          sheet.detectedInkColor,
          snapRadiusPx
        );
        const savedSamples = await glyphVault.addSamplesBatch(rawSamples);
        extractedLinesCount++;

        setLiveFeedSamples((prev) => [...savedSamples.slice(0, 18), ...prev].slice(0, 36));
        onVaultUpdated();

        setSheets((prev) =>
          prev.map((s) => {
            if (s.id !== sheet.id) return s;
            const updatedLines = s.slicedLines.map((l, idx) =>
              idx === lineIndex
                ? {
                    ...l,
                    transcription: extractionResult!.line_transcription,
                    extractedCount: savedSamples.length,
                    status: 'done' as const,
                    errorMessage: undefined,
                  }
                : l
            );
            return {
              ...s,
              status: 'completed',
              slicedLines: updatedLines,
            };
          })
        );

        setProgressInfo((prev) => ({
          ...prev,
          lastTranscription: extractionResult!.line_transcription,
        }));
      } else {
        skippedLinesCount++;
        const errMsg =
          lineErrorReason || 'Skipped: Missing transcript (never substituting synthetic text).';
        setSheets((prev) =>
          prev.map((s) => {
            if (s.id !== sheet.id) return s;
            const updatedLines = s.slicedLines.map((l, idx) =>
              idx === lineIndex
                ? {
                    ...l,
                    status: 'error' as const,
                    errorMessage: errMsg,
                  }
                : l
            );
            return {
              ...s,
              status: 'error',
              slicedLines: updatedLines,
            };
          })
        );
      }
    }

    setIsExtracting(false);
    if (skippedLinesCount > 0) {
      setExtractionStatusNote(
        `Extracted ${extractedLinesCount} line(s); skipped ${skippedLinesCount} untranscribed line(s) to preserve data integrity. Type the line transcription in any flagged strip and re-run.`
      );
    } else {
      setExtractionStatusNote(
        `Pipeline complete! Extracted ${extractedLinesCount} line(s) using Viterbi ink-driven forced alignment and saved verified user samples into IndexedDB.`
      );
    }
  };

  const togglePause = () => {
    pauseRef.current = !pauseRef.current;
    setIsPaused(pauseRef.current);
  };

  const handleRemoveSheet = (id: string) => {
    setSheets((prev) => {
      const next = prev.filter((s) => s.id !== id);
      if (activePreviewSheetId === id) {
        setActivePreviewSheetId(next[0]?.id || null);
      }
      return next;
    });
  };

  const activeSheet = sheets.find((s) => s.id === activePreviewSheetId) || sheets[0] || null;
  const totalSlicedLines = sheets.reduce((acc, s) => acc + s.slicedLines.length, 0);

  return (
    <div className="space-y-6">
      {/* Top Upload & Multi-Speed Batch Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-6">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-6">
          <div className="space-y-1.5 max-w-2xl">
            <h2 className="text-xl font-bold text-slate-900 tracking-tight">
              01. Multi-Speed Handwriting Photo Ingestion & Visual Ruler Preprocessor
            </h2>
            <p className="text-sm text-slate-600 leading-relaxed">
              Upload 1 to 20 photos of your real handwriting across{' '}
              <span className="font-semibold text-slate-800">Normal</span>,{' '}
              <span className="font-semibold text-slate-800">Fast</span>, and{' '}
              <span className="font-semibold text-slate-800">Very Fast</span> writing speeds. Step 2A strips
              paper texture, shadows, and blue notebook lines into smooth transparent RGBA ink; Step 2B slices
              horizontal line strips and locates each writing baseline; Step 2C overlays a 0–1000 red
              calibration ruler for Gemini Vision.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3 shrink-0">
            {/* Speed Style Selector for Incoming Uploads */}
            <div
              className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg border border-slate-200"
              role="group"
              aria-label="Tag upload speed style"
            >
              {(['normal', 'fast', 'very_fast'] as HandwritingSpeed[]).map((spd) => (
                <button
                  key={spd}
                  type="button"
                  onClick={() => setSelectedSpeedTag(spd)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                    selectedSpeedTag === spd
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Tag: {spd === 'normal' ? 'Normal' : spd === 'fast' ? 'Fast' : 'Very Fast'}
                </button>
              ))}
            </div>

            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              multiple
              onChange={handleFileUpload}
              className="hidden"
              id="handwriting-photo-upload"
            />
            <label
              htmlFor="handwriting-photo-upload"
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 cursor-pointer transition-colors whitespace-nowrap shrink-0"
            >
              <Upload className="w-3.5 h-3.5" />
              Upload Handwriting Photos (1–20)
            </label>

            <button
              type="button"
              onClick={handleLoadDemoCalibrationSheets}
              disabled={isPreprocessing}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-slate-800 bg-slate-100 border border-slate-300 rounded-lg hover:bg-slate-200 transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
            >
              <Layers className="w-3.5 h-3.5 text-slate-700" />
              Load 3 Multi-Speed Sample Sheets
            </button>
          </div>
        </div>

        {extractionStatusNote && (
          <div className="mt-4 pt-3 border-t border-slate-100 flex items-center justify-between gap-4 text-xs text-slate-600">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>{extractionStatusNote}</span>
            </div>
            <button
              type="button"
              onClick={onNavigateToCompositor}
              className="text-xs font-semibold text-slate-900 underline hover:text-slate-700 whitespace-nowrap shrink-0"
            >
              Open Physics Page Compositor →
            </button>
          </div>
        )}
      </div>

      {/* Module 3: Gemini Vision & Ink-Valley Snapping Execution Control Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-6">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div>
            <h3 className="text-base font-bold text-slate-900">
              02. Gemini Vision Slicer & ±12px Ink-Valley Refiner
            </h3>
            <p className="text-xs text-slate-600 mt-0.5">
              Total Uploaded Sheets: <span className="font-mono font-semibold">{sheets.length}</span> ·
              Sliced Horizontal Line Strips:{' '}
              <span className="font-mono font-semibold">{totalSlicedLines}</span> · Target Model:{' '}
              <span className="font-mono text-slate-800">gemini-4-hydrogen</span>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => runExtractionPipeline('gemini_vision')}
              disabled={sheets.length === 0 || isExtracting}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-indigo-600 rounded-lg hover:bg-indigo-500 disabled:opacity-40 transition-colors whitespace-nowrap shrink-0"
            >
              <Sparkles className="w-3.5 h-3.5" />
              Run Gemini Vision Extraction
            </button>

            <button
              type="button"
              onClick={() => runExtractionPipeline('local_cv')}
              disabled={sheets.length === 0 || isExtracting}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-slate-800 bg-slate-100 border border-slate-300 rounded-lg hover:bg-slate-200 disabled:opacity-40 transition-colors whitespace-nowrap shrink-0"
            >
              <Cpu className="w-3.5 h-3.5" />
              Instant Ink-Valley CV Extract
            </button>

            {isExtracting && (
              <button
                type="button"
                onClick={togglePause}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-amber-900 bg-amber-100 border border-amber-300 rounded-lg hover:bg-amber-200 transition-colors whitespace-nowrap shrink-0"
              >
                {isPaused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
                {isPaused ? 'Resume Pipeline' : 'Pause Pipeline'}
              </button>
            )}
          </div>
        </div>

        {/* Sequential Progress Bar & Live Cropped Glyph Feed */}
        {(isExtracting || progressInfo.totalLines > 0) && (
          <div className="mt-5 pt-5 border-t border-slate-100 space-y-4">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-slate-700">
                Processing Line{' '}
                <span className="font-mono font-semibold">{progressInfo.currentLine}</span> of{' '}
                <span className="font-mono font-semibold">{progressInfo.totalLines}</span> ·{' '}
                <span className="text-slate-500">{progressInfo.activeSheetName}</span>
              </span>
              <span className="font-mono text-slate-600 tabular-nums">
                {progressInfo.totalLines > 0
                  ? Math.round((progressInfo.currentLine / progressInfo.totalLines) * 100)
                  : 0}
                %
              </span>
            </div>

            <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
              <div
                className="h-full bg-indigo-600 transition-all duration-200"
                style={{
                  width: `${
                    progressInfo.totalLines > 0
                      ? (progressInfo.currentLine / progressInfo.totalLines) * 100
                      : 0
                  }%`,
                }}
              />
            </div>

            {progressInfo.lastTranscription && (
              <div className="text-xs text-slate-600 font-mono bg-slate-50 px-3 py-2 rounded-lg border border-slate-200">
                Latest Line Transcription: &ldquo;{progressInfo.lastTranscription}&rdquo;
              </div>
            )}
          </div>
        )}

        {/* Real-Time Visual Feed of Newly Cropped Words, Ligatures & Letters */}
        {liveFeedSamples.length > 0 && (
          <div className="mt-5 pt-5 border-t border-slate-100">
            <div className="flex items-center justify-between mb-2.5">
              <span className="text-xs font-semibold text-slate-800">
                Live Extracted Transparent Ink Feed (Snapped to ±12px Vertical Ink Valleys)
              </span>
              <span className="text-xs text-slate-500 font-mono tabular-nums">
                Showing latest {liveFeedSamples.length} crops
              </span>
            </div>
            <div className="flex items-center gap-2.5 overflow-x-auto pb-2">
              {liveFeedSamples.map((sample) => (
                <div
                  key={sample.id}
                  className="shrink-0 bg-checkerboard border border-slate-200 rounded-lg p-2 flex flex-col items-center min-w-[68px]"
                >
                  <div className="h-9 flex items-center justify-center">
                    <img
                      src={sample.imageDataUrl}
                      alt={`Extracted glyph ${sample.text}`}
                      referrerPolicy="no-referrer"
                      className="max-h-8 object-contain"
                    />
                  </div>
                  <div className="mt-1.5 text-[11px] font-mono font-semibold text-slate-800">
                    &ldquo;{sample.text}&rdquo;
                  </div>
                  <div className="text-[10px] text-slate-500">
                    {sample.type} · base:{sample.baselineOffset}px
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Main Split View: Uploaded Sheets List vs. Step 2A/2B/2C Interactive Line & Ruler Inspector */}
      {sheets.length > 0 ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left Column: Sheet Queue */}
          <div className="lg:col-span-4 bg-white border border-slate-200 rounded-xl p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900">
                Uploaded Handwriting Sheets ({sheets.length}/20)
              </h3>
              <button
                type="button"
                onClick={() => {
                  setSheets([]);
                  setActivePreviewSheetId(null);
                }}
                className="text-xs text-rose-600 hover:underline"
              >
                Clear List
              </button>
            </div>

            <div className="space-y-2 max-h-[540px] overflow-y-auto pr-1">
              {sheets.map((sheet) => {
                const isSelected = activeSheet?.id === sheet.id;
                const [r, g, b] = sheet.detectedInkColor;
                return (
                  <div
                    key={sheet.id}
                    className={`p-3 rounded-lg border transition-colors ${
                      isSelected
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-slate-50 text-slate-800 border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => setActivePreviewSheetId(sheet.id)}
                        className="text-left font-semibold text-xs truncate flex-1"
                      >
                        {sheet.name}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleRemoveSheet(sheet.id)}
                        aria-label={`Remove ${sheet.name}`}
                        className={`p-1 rounded hover:bg-rose-500/20 ${
                          isSelected ? 'text-slate-300' : 'text-slate-400 hover:text-rose-600'
                        }`}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    <div
                      className={`mt-1.5 flex items-center gap-2 text-[11px] ${
                        isSelected ? 'text-slate-300' : 'text-slate-500'
                      }`}
                    >
                      <span className="capitalize">Speed: {sheet.style.replace('_', ' ')}</span>
                      <span>·</span>
                      <span className="font-mono">{sheet.slicedLines.length} lines</span>
                      <span>·</span>
                      <span className="inline-flex items-center gap-1">
                        <span
                          className="w-2.5 h-2.5 rounded-xs border border-white/40 inline-block"
                          style={{ backgroundColor: `rgb(${r},${g},${b})` }}
                        />
                        Ink RGB({r},{g},{b})
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Right Column: Visual Ruler Preprocessor & Line Strip Inspector */}
          <div className="lg:col-span-8 bg-white border border-slate-200 rounded-xl p-5 space-y-5">
            {activeSheet && (
              <>
                <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-100">
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">
                      Step 2B & 2C Inspector: {activeSheet.name}
                    </h3>
                    <p className="text-xs text-slate-500">
                      Comparing raw photo vs. Soft-Alpha transparent ink extraction & 0–1000 Ruler-Annotated
                      Gemini strips
                    </p>
                  </div>

                  <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg border border-slate-200">
                    <button
                      type="button"
                      onClick={() => setShowRulerOverlay(true)}
                      className={`inline-flex items-center gap-1.5 px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                        showRulerOverlay
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      <Ruler className="w-3.5 h-3.5 text-rose-600" />
                      0–1000 Ruler Overlay (Sent to Gemini)
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowRulerOverlay(false)}
                      className={`inline-flex items-center gap-1.5 px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                        !showRulerOverlay
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      <Eye className="w-3.5 h-3.5 text-indigo-600" />
                      Clean Transparent Ink (Used for Slicing)
                    </button>
                  </div>
                </div>

                {/* Before / After Sheet Overview */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <div className="text-xs font-medium text-slate-600">
                      Original Photo (With Paper Shadow & Blue Notebook Lines)
                    </div>
                    <div className="border border-slate-200 rounded-lg overflow-hidden bg-slate-100 max-h-44 flex items-center justify-center">
                      <img
                        src={activeSheet.originalDataUrl}
                        alt="Original uploaded handwriting sheet"
                        referrerPolicy="no-referrer"
                        className="max-h-44 w-full object-contain"
                      />
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <div className="text-xs font-medium text-slate-600">
                      Step 2A Soft-Alpha Ink Output (100% Transparent Background)
                    </div>
                    <div className="border border-slate-200 rounded-lg overflow-hidden bg-checkerboard max-h-44 flex items-center justify-center">
                      <img
                        src={activeSheet.cleanInkDataUrl || activeSheet.originalDataUrl}
                        alt="Soft-alpha extracted transparent ink"
                        referrerPolicy="no-referrer"
                        className="max-h-44 w-full object-contain"
                      />
                    </div>
                  </div>
                </div>

                {/* Sliced Horizontal Line Strips */}
                <div className="space-y-3">
                  <div className="text-xs font-semibold text-slate-800">
                    Step 2B Sliced Horizontal Line Strips ({activeSheet.slicedLines.length} lines detected)
                  </div>

                  {activeSheet.slicedLines.map((line) => (
                    <div
                      key={line.id}
                      className={`border rounded-lg p-3 space-y-2.5 ${
                        line.status === 'error'
                          ? 'border-rose-300 bg-rose-50/40'
                          : 'border-slate-200 bg-slate-50/60'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="font-mono text-slate-700">
                          Line #{line.lineIndex + 1} · Y:[{line.yStart}..{line.yEnd}px] · Baseline Offset:{' '}
                          <span className="font-semibold text-sky-700">{line.baselineY}px</span>
                        </div>
                        <div className="text-slate-600">
                          {line.status === 'error' ? (
                            <span className="font-semibold text-rose-700">
                              {line.errorMessage || 'Skipped: Transcript required'}
                            </span>
                          ) : line.extractedCount > 0 ? (
                            <span className="font-mono text-emerald-700 font-semibold">
                              Extracted {line.extractedCount} verified glyphs
                            </span>
                          ) : (
                            <span>Ready for extraction</span>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-2">
                        <label
                          htmlFor={`transcript-${line.id}`}
                          className="text-[11px] font-semibold text-slate-600 whitespace-nowrap"
                        >
                          Line Transcript:
                        </label>
                        <input
                          id={`transcript-${line.id}`}
                          type="text"
                          value={line.transcription || ''}
                          onChange={(e) =>
                            handleUpdateLineTranscription(
                              activeSheet.id,
                              line.lineIndex,
                              e.target.value
                            )
                          }
                          placeholder="Type exact line text for local Viterbi forced alignment (or leave blank for Gemini OCR)..."
                          className="flex-1 px-2.5 py-1 text-xs font-mono bg-white border border-slate-300 rounded focus:outline-none focus:border-slate-900"
                        />
                      </div>

                      <div
                        className={`border border-slate-200 rounded overflow-x-auto p-1 ${
                          showRulerOverlay ? 'bg-white' : 'bg-checkerboard'
                        }`}
                      >
                        <img
                          src={
                            showRulerOverlay
                              ? line.rulerAnnotatedDataUrl
                              : line.cleanInkDataUrl
                          }
                          alt={`Sliced line ${line.lineIndex + 1}`}
                          referrerPolicy="no-referrer"
                          className="w-full h-auto min-w-[540px] object-contain"
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-xl p-10 text-center space-y-3">
          <AlertCircle className="w-8 h-8 text-slate-400 mx-auto" />
          <div className="text-base font-bold text-slate-900">
            No Handwriting Sheets Loaded in the Preprocessor Queue Yet
          </div>
          <p className="text-xs text-slate-600 max-w-md mx-auto">
            Note: We have already pre-populated your IndexedDB Glyph Vault with 530+ starter multi-speed
            samples so you can synthesize pages immediately! To inspect the Step 2A/2B/2C Visual Ruler
            pipeline or add more of your own handwriting photos, click below.
          </p>
          <div className="pt-2 flex justify-center gap-3">
            <button
              type="button"
              onClick={handleLoadDemoCalibrationSheets}
              className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors"
            >
              Load 3 Multi-Speed Sample Sheets
            </button>
            <button
              type="button"
              onClick={onNavigateToCompositor}
              className="px-4 py-2 text-xs font-semibold text-slate-700 bg-slate-100 border border-slate-300 rounded-lg hover:bg-slate-200 transition-colors"
            >
              Go Directly to Page Compositor →
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
