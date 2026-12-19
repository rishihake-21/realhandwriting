import { useRef, useState } from 'react';
import { FileUp } from 'lucide-react';
import { glyphVault } from '../db/GlyphVaultDB';
import type { HandwritingSpeed, SlicedLineStrip } from '../types';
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

  function editLine(i: number, transcription: string, image: HTMLImageElement) {
    const lines = selected.sheet.slicedLines.slice();
    const line = { ...lines[i], transcription, confidence: undefined };
    lines[i] = line;
    const crops = selected.crops.filter(c => c.lineId !== line.id);
    if (transcription.trim()) crops.push(...alignLine(line, selected.sheet.detectedInkColor, image));
    setScans(scans.map(s => s === selected ? { sheet: { ...s.sheet, slicedLines: lines }, crops } : s));
  }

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
        <p className="text-sm text-slate-600">Choose PDFs or photos to recognize English handwriting in your browser. Check the suggested text before saving. Only the samples you save go into your browser library.</p>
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
          <div className="text-xs text-slate-500 mt-1">{sheet.slicedLines.length} lines · {crops.filter(c => !omit.has(c.id)).length} matches · {sheet.style.replace('_', ' ')}</div>
        </button>)}
        <button className="w-full text-sm font-semibold text-white bg-indigo-600 rounded-lg py-3 disabled:opacity-40"
          disabled={!!status || !count} onClick={save}>Save samples and write</button>
      </aside>
      <div className="space-y-4 rounded-xl bg-white p-5 border border-slate-200 min-w-0">
        {selected.crops.length > 0 && <>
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
        <h3 className="font-semibold">{selected.sheet.registered ? 'Optional extra lines' : 'Review recognized text'}</h3>
        <p className="text-sm text-slate-600">Correct any mistakes, including punctuation. Clear a line to skip it. Type any missing text beneath the ink.</p>
        {selected.sheet.errorMessage && <p role="alert">{selected.sheet.errorMessage}</p>}
        {!selected.sheet.slicedLines.length && <p>No lines detected. Try a closer, brighter scan.</p>}
        {selected.sheet.slicedLines.map((line, i) => <Transcript key={line.id} line={line}
          disabled={!!status} onEdit={(text, image) => editLine(i, text, image)}/>)}
      </div>
    </div>}
  </div>;
}

function Transcript({ line, disabled, onEdit }: {
  line: SlicedLineStrip;
  disabled: boolean;
  onEdit: (text: string, image: HTMLImageElement) => void;
}) {
  const image = useRef<HTMLImageElement>(null);
  const [ready, setReady] = useState(false);
  return <div className="space-y-2 border-t border-slate-100 py-2">
    <img ref={image} onLoad={() => setReady(true)} className="max-w-full max-h-24"
      src={line.cleanInkDataUrl} alt={'Ink from line ' + (line.lineIndex + 1)}/>
    {line.confidence !== undefined && line.confidence < 0.9 &&
      <p className="text-xs text-amber-800">Low confidence · Check this line</p>}
    <input className="border border-slate-200 w-full rounded-md p-2 text-sm" value={line.transcription ?? ''}
      aria-label={'Transcript ' + (line.lineIndex + 1)} placeholder="Type the line exactly as written"
      disabled={disabled || !ready} maxLength={200} onChange={e => onEdit(e.target.value, image.current!)}/>
  </div>;
}
