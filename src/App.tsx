import React, { useCallback, useEffect, useState } from 'react';
import { GlyphSample, UploadedHandwritingSheet } from './types';
import { glyphVault } from './db/GlyphVaultDB';
import {
  buildStarterMultiSpeedGlyphSamples,
  generateDemoHandwritingSheets,
  preprocessHandwritingSheet,
} from './utils/canvasPreprocessor';
import { UploadAndExtractor } from './components/UploadAndExtractor';
import { GlyphVaultInspector } from './components/GlyphVaultInspector';
import { PhysicsPageCompositor } from './components/PhysicsPageCompositor';

type ActiveWorkspaceTab = 'compositor' | 'extractor' | 'vault';

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveWorkspaceTab>('compositor');
  const [samples, setSamples] = useState<GlyphSample[]>([]);
  const [sheets, setSheets] = useState<UploadedHandwritingSheet[]>([]);
  const [isBootstrapping, setIsBootstrapping] = useState(true);

  const refreshVaultSamples = useCallback(async () => {
    const all = await glyphVault.getAllSamples();
    setSamples(all);
  }, []);

  const handleSeedStarterVault = useCallback(async () => {
    setIsBootstrapping(true);
    await glyphVault.clearAll();
    const starterSamples = buildStarterMultiSpeedGlyphSamples();
    await glyphVault.addSamplesBatch(starterSamples);
    await refreshVaultSamples();
    setIsBootstrapping(false);
  }, [refreshVaultSamples]);

  // Bootstrap IndexedDB with multi-speed starter samples on first visit + pre-populate 3 calibration sheets
  useEffect(() => {
    let mounted = true;
    const bootstrap = async () => {
      await glyphVault.waitUntilReady();
      const existing = await glyphVault.getAllSamples();

      const hasQuote = existing.some((s) => s.text === '"');
      if (existing.length === 0 || !hasQuote) {
        await glyphVault.clearAll();
        const starterSamples = buildStarterMultiSpeedGlyphSamples();
        await glyphVault.addSamplesBatch(starterSamples);
      }

      const finalSamples = await glyphVault.getAllSamples();
      if (mounted) {
        setSamples(finalSamples);
        setIsBootstrapping(false);
      }

      // Also pre-generate the 3 multi-speed calibration sheets in the background so the Preprocessor tab is populated immediately
      const demoSpecs = generateDemoHandwritingSheets();
      const initialSheets: UploadedHandwritingSheet[] = [];
      for (let i = 0; i < demoSpecs.length; i++) {
        const spec = demoSpecs[i];
        const processed = await preprocessHandwritingSheet(
          `starter_sheet_${i + 1}`,
          spec.name,
          spec.style,
          spec.dataUrl
        );
        if (processed.slicedLines.length === spec.groundTruthLines.length) {
          processed.slicedLines = processed.slicedLines.map((line, idx) => ({
            ...line,
            transcription: spec.groundTruthLines[idx],
          }));
        }
        initialSheets.push(processed);
      }
      if (mounted) {
        setSheets(initialSheets);
      }
    };

    bootstrap();
    return () => {
      mounted = false;
    };
  }, []);

  const primaryInkColor: [number, number, number] =
    sheets[0]?.detectedInkColor || samples[0]?.inkColor || [24, 43, 89];

  return (
    <div className="min-h-screen flex flex-col bg-[#f8fafc] text-slate-900">
      {/* Strict 3-Zone Top Bar Contract */}
      <header className="flex items-center justify-between gap-8 px-6 py-4 bg-white border-b border-slate-200 sticky top-0 z-30">
        {/* Zone 1: Single text element wordmark */}
        <a
          href="#top"
          onClick={(e) => {
            e.preventDefault();
            setActiveTab('compositor');
          }}
          className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0 font-display"
        >
          RealScribe Studio
        </a>

        {/* Zone 2: 4 concise single-line text navigation links */}
        <nav
          aria-label="Primary Workspace Navigation"
          className="flex items-center gap-6 text-sm font-medium text-slate-600 overflow-x-auto"
        >
          <a
            href="#compositor"
            onClick={(e) => {
              e.preventDefault();
              setActiveTab('compositor');
            }}
            className={`py-1 transition-colors whitespace-nowrap shrink-0 ${
              activeTab === 'compositor'
                ? 'text-slate-900 font-semibold underline underline-offset-8 decoration-2 decoration-slate-900'
                : 'hover:text-slate-900 hover:underline underline-offset-8'
            }`}
          >
            Page Compositor
          </a>
          <a
            href="#extractor"
            onClick={(e) => {
              e.preventDefault();
              setActiveTab('extractor');
            }}
            className={`py-1 transition-colors whitespace-nowrap shrink-0 ${
              activeTab === 'extractor'
                ? 'text-slate-900 font-semibold underline underline-offset-8 decoration-2 decoration-slate-900'
                : 'hover:text-slate-900 hover:underline underline-offset-8'
            }`}
          >
            Ink Extractor & Ruler
          </a>
          <a
            href="#vault"
            onClick={(e) => {
              e.preventDefault();
              setActiveTab('vault');
            }}
            className={`py-1 transition-colors whitespace-nowrap shrink-0 ${
              activeTab === 'vault'
                ? 'text-slate-900 font-semibold underline underline-offset-8 decoration-2 decoration-slate-900'
                : 'hover:text-slate-900 hover:underline underline-offset-8'
            }`}
          >
            Glyph Library ({samples.length})
          </a>
        </nav>

        {/* Zone 3: 1 primary action */}
        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={() => setActiveTab('extractor')}
            className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
          >
            Clone New Handwriting
          </button>
        </div>
      </header>

      {/* Workspace Summary Strip */}
      <div className="bg-slate-900 text-slate-200 px-6 py-2.5 border-b border-slate-800 text-xs">
        <div className="max-w-[1400px] mx-auto flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold text-white">Multi-Speed Handwriting Cloner</span>
            <span aria-hidden="true">·</span>
            <span>Soft-Alpha Adaptive Ink Extraction</span>
            <span aria-hidden="true">·</span>
            <span>0–1000 Visual Ruler Gemini 2.5 Flash Slicer</span>
            <span aria-hidden="true">·</span>
            <span>3-Tier N-Gram & Descender Physics Engine</span>
          </div>

          <div className="flex items-center gap-3 font-mono tabular-nums text-slate-300">
            <span>Vault Samples: {samples.length}</span>
            <span aria-hidden="true">·</span>
            <span>Calibration Sheets: {sheets.length}</span>
          </div>
        </div>
      </div>

      {/* Main Content Container */}
      <main className="flex-1 max-w-[1400px] w-full mx-auto px-4 sm:px-6 py-6">
        {isBootstrapping ? (
          <div className="bg-white border border-slate-200 rounded-xl p-12 text-center space-y-2">
            <div className="text-sm font-bold text-slate-900">
              Initializing IndexedDB Multi-Sample Glyph Vault...
            </div>
            <p className="text-xs text-slate-500">
              Generating multi-speed transparent ink samples (Normal, Fast, Very Fast) with calibrated
              baseline offsets.
            </p>
          </div>
        ) : (
          <>
            {activeTab === 'compositor' && (
              <PhysicsPageCompositor
                samples={samples}
                detectedInkColor={primaryInkColor}
              />
            )}

            {activeTab === 'extractor' && (
              <UploadAndExtractor
                sheets={sheets}
                setSheets={setSheets}
                onVaultUpdated={refreshVaultSamples}
                onNavigateToCompositor={() => setActiveTab('compositor')}
              />
            )}

            {activeTab === 'vault' && (
              <GlyphVaultInspector
                samples={samples}
                onVaultUpdated={refreshVaultSamples}
                onResetStarterVault={handleSeedStarterVault}
              />
            )}
          </>
        )}
      </main>

      {/* Quiet Editorial Footer */}
      <footer className="border-t border-slate-200 bg-white px-6 py-4 text-xs text-slate-500">
        <div className="max-w-[1400px] mx-auto flex flex-col sm:flex-row items-center justify-between gap-2">
          <span>
            RealScribe Studio — Hybrid HTML5 Canvas Soft-Alpha Preprocessor, Gemini Vision Slicer &
            IndexedDB Glyph Vault
          </span>
          <span className="font-mono">A4 High-Resolution Output (1480 × 2093 px)</span>
        </div>
      </footer>
    </div>
  );
}
