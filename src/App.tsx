import { useCallback, useEffect, useMemo, useState } from 'react';
import { Feather, LockKeyhole } from 'lucide-react';
import type { GlyphSample } from './types';
import { glyphVault } from './db/GlyphVaultDB';
import { buildStarterMultiSpeedGlyphSamples } from './utils/canvasPreprocessor';
import { UploadAndExtractor } from './components/UploadAndExtractor';
import { GlyphVaultInspector } from './components/GlyphVaultInspector';
import { PhysicsPageCompositor } from './components/PhysicsPageCompositor';

const tabs = ['Write', 'Import scans', 'Library'] as const;
type Tab = typeof tabs[number];

export default function App() {
  const [tab, setTab] = useState<Tab>('Write');
  const [samples, setSamples] = useState<GlyphSample[]>([]);
  const [error, setError] = useState('');
  const [ready, setReady] = useState(false);
  const refresh = useCallback(async () => setSamples(await glyphVault.getAllSamples()), []);

  const initialize = useCallback(async (reset = false) => {
    setReady(false);
    try {
      await glyphVault.waitUntilReady();
      if (reset) await glyphVault.clearAll();
      if (!glyphVault.getAllSamplesSync().length) {
        await document.fonts.load('34px Kalam');
        await glyphVault.addSamplesBatch(buildStarterMultiSpeedGlyphSamples());
        if (!reset && import.meta.env.DEV) {
          const local = import.meta.glob<GlyphSample[]>('./profile.local.json', { import: 'default' });
          const profile = local['./profile.local.json'];
          if (profile) await glyphVault.addSamplesBatch(await profile());
        }
      }
      await refresh();
      setReady(true);
    } catch (e) {
      setError(String(e));
    }
  }, [refresh]);

  useEffect(() => { void initialize(); }, [initialize]);
  const personal = samples.filter(s => s.source === 'user');
  const color = useMemo(() => {
    const colors = samples.filter(s => s.source === 'user' && s.inkColor);
    if (!colors.length) return [24, 43, 89] as [number, number, number];
    return [0, 1, 2].map(i => Math.round(colors.reduce((sum, s) => sum + s.inkColor![i], 0) / colors.length)) as [number, number, number];
  }, [samples]);

  return <div className="min-h-screen bg-slate-50">
    <header className="border-b border-slate-200 bg-white">
      <div className="mx-auto max-w-[1400px] px-5 flex flex-wrap items-center justify-between gap-4 py-4">
        <h1 className="flex items-center gap-2 text-xl font-bold tracking-tight">
          <Feather className="text-indigo-600"/> RealScribe
        </h1>
        <nav className="flex bg-slate-100 rounded-xl p-1 text-sm font-semibold">
          {tabs.map(name => <button key={name} onClick={() => setTab(name)} aria-pressed={tab === name}
            className={'px-3 py-2 rounded-lg ' + (tab === name ? 'bg-white shadow-sm text-indigo-700' : 'text-slate-600')}>{name}</button>)}
        </nav>
        <div className="flex items-center gap-2 text-sm text-slate-600"><LockKeyhole size={15}/>
          {personal.length ? personal.length + ' personal samples' : 'Starter handwriting'} · Local only
        </div>
      </div>
    </header>
    <main className="mx-auto max-w-[1400px] p-4 sm:p-6">
      {error ? <p role="alert">{error}</p> : !ready ? 'Preparing the handwriting library…' : <>
        <section hidden={tab !== 'Write'}>
          {!personal.length && <button onClick={() => setTab('Import scans')} className="mb-5 text-sm font-medium text-indigo-700">
            Import your handwriting PDFs to replace the starter style →
          </button>}
          <PhysicsPageCompositor samples={samples} detectedInkColor={color} />
        </section>
        <section hidden={tab !== 'Import scans'}>
          <UploadAndExtractor onSaved={async () => { await refresh(); setTab('Write'); }} />
        </section>
        {tab === 'Library' && <GlyphVaultInspector samples={samples} onVaultUpdated={refresh}
          onResetStarterVault={() => { if (confirm('Remove all saved handwriting and restore starter samples?')) void initialize(true); }} />}
      </>}
    </main>
  </div>;
}
