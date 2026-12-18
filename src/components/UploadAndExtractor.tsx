import { useState } from 'react';
import { FileUp } from 'lucide-react';
import { glyphVault } from '../db/GlyphVaultDB';
import type { HandwritingSpeed } from '../types';
import { alignLine, scanFile, type Scan } from '../utils/scan';

export function UploadAndExtractor({ onSaved }: { onSaved: () => Promise<void> }) {
  const [scans, setScans] = useState<Scan[]>([]);
  const [index, setIndex] = useState(0);
  const [style, setStyle] = useState<HandwritingSpeed>('normal');
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [omit, setOmit] = useState(new Set<string>());
  const selected = scans[index];
  const count = scans.flatMap(s => s.crops).filter(c => !omit.has(c.id)).length;
  const labelled = scans.some(s => s.sheet.slicedLines.some(line => line.transcription?.trim()));

  async function open(files: File[]) {
    if (!files.length) return;
    setError('');
    setStatus('Reading scans…');
    try {
      const pages = new Map<string, Scan>();
      for (const file of files) {
        for (const scan of await scanFile(file, style, setStatus)) pages.set(scan.sheet.id, scan);
      }
      setIndex(0);
      setScans([...pages.values()]);
      setOmit(new Set());
    } catch (e) {
      setError('Could not read this selection. Try an unlocked PDF or a clear photo. ' + String(e));
    } finally {
      setStatus('');
    }
  }

  async function save() {
    setStatus('Saving handwriting…');
    setError('');
    try {
      const crops = scans.flatMap(s => s.crops).filter(c => !omit.has(c.id));
      for (const { sheet } of scans) {
        for (const line of sheet.slicedLines) {
          if (line.transcription?.trim()) crops.push(...await alignLine(line, sheet.detectedInkColor));
        }
      }
      if (!crops.length) throw Error('No ink found in the selected lines.');
      await glyphVault.addSamplesBatch(crops);
      await onSaved();
      setScans([]);
      setIndex(0);
    } catch (e) {
      setError(String(e));
    } finally {
      setStatus('');
    }
  }

  return <div className="space-y-5">
    <div className="rounded-xl border border-slate-200 bg-white p-6 flex flex-wrap items-center justify-between gap-5">
      <div className="max-w-xl space-y-2">
        <h2 className="text-2xl font-semibold tracking-tight">Import handwriting</h2>
        <p className="text-sm text-slate-600">Select both original PDFs together for automatic matching. For other scans, type the lines you want to use. Only the samples you save go into your browser library.</p>
      </div>
      <div className="flex flex-wrap gap-3 text-sm">
        <select aria-label="Writing speed" className="border border-slate-200 rounded-lg px-3 py-2" value={style}
          disabled={!!status} onChange={e => setStyle(e.target.value as HandwritingSpeed)}>
          <option value="normal">Normal speed</option><option value="fast">Fast</option><option value="very_fast">Very fast</option>
        </select>
        <label className="flex gap-2 items-center cursor-pointer focus-within:ring rounded-lg bg-indigo-600 text-white font-semibold px-4 py-3">
          <FileUp size={17}/> {scans.length ? 'Replace selection' : 'Choose PDFs or photos'}
          <input className="sr-only" type="file" accept="application/pdf,image/*" multiple disabled={!!status}
            onChange={e => { void open(Array.from(e.target.files ?? [])); e.target.value = ''; }}/>
        </label>
      </div>
    </div>
    <p role="status">{status}</p>
    {error && <p role="alert" className="text-red-700">{error}</p>}
    {selected && <div className="grid gap-5 md:grid-cols-[270px_minmax(0,1fr)]">
      <aside className="space-y-3">
        <h3 className="font-semibold">{scans.length} pages · {count} matched samples</h3>
        {scans.map(({ sheet, crops }, i) => <button key={sheet.id} disabled={!!status}
          className={'border text-sm w-full text-left p-3 rounded-lg break-words ' + (index === i ? 'bg-indigo-50 border-indigo-400' : 'bg-white border-slate-200')}
          onClick={() => setIndex(i)}>
          {sheet.name}
          <div className="text-xs text-slate-500 mt-1">{sheet.slicedLines.length} lines · {crops.length} matches · {sheet.style.replace('_', ' ')}</div>
        </button>)}
        <button className="w-full text-sm font-semibold text-white bg-indigo-600 rounded-lg py-3 disabled:opacity-40"
          disabled={!!status || (!count && !labelled)} onClick={save}>Save samples and write</button>
      </aside>
      <div className="space-y-4 rounded-xl bg-white p-5 border border-slate-200 min-w-0">
        {selected.sheet.registered && <>
          <h3 className="font-semibold">Matched handwriting</h3>
          <p className="text-sm text-slate-600">Select a sample to exclude it. Select it again to restore it.</p>
          <div className="flex flex-wrap gap-2 max-h-[420px] overflow-auto">
            {selected.crops.map(c => <button key={c.id} aria-pressed={!omit.has(c.id)} disabled={!!status}
              className={'grid place-items-center rounded border border-slate-200 p-2 text-xs text-slate-500 ' + (omit.has(c.id) ? 'opacity-30 line-through' : '')}
              onClick={() => {
                const next = new Set(omit);
                if (next.has(c.id)) next.delete(c.id); else next.add(c.id);
                setOmit(next);
              }}>
              <img alt="" src={c.imageDataUrl} className="max-h-10"/>{c.text}
            </button>)}
          </div>
        </>}
        <h3 className="font-semibold">{selected.sheet.registered ? 'Optional extra lines' : 'Label a few lines'}</h3>
        <p className="text-sm text-slate-600">Use clear lines with visible gaps between words. Include punctuation and skip headings, tables or crossed-out words. Blank lines are ignored.</p>
        {!selected.sheet.slicedLines.length && <p>No lines detected. Try a closer, brighter scan.</p>}
        {selected.sheet.slicedLines.map((line, i) => <div key={line.id} className="space-y-2 border-t border-slate-100 py-2">
          <img className="w-full" src={line.cleanInkDataUrl} alt={'Ink from line ' + (i+1)}/>
          <input className="border border-slate-200 w-full rounded-md p-2 text-sm" value={line.transcription ?? ''}
            aria-label={'Transcript ' + (i+1)} placeholder="Type the line exactly as written" disabled={!!status}
            maxLength={200} onChange={e => {
              const lines = selected.sheet.slicedLines.slice();
              lines[i] = { ...line, transcription: e.target.value };
              setScans(scans.map(s => s === selected ? { ...s, sheet: { ...s.sheet, slicedLines: lines } } : s));
            }}/>
        </div>)}
      </div>
    </div>}
  </div>;
}
