export type HandwritingSpeed = 'normal' | 'fast' | 'very_fast';

export type GlyphType = 'letter' | 'ligature' | 'word' | 'punctuation' | 'mistake';

export interface GlyphSample {
  id: string;
  style: HandwritingSpeed;
  type: GlyphType;
  text: string;
  imageDataUrl: string;
  width: number;
  height: number;
  baselineOffset: number; // Vertical distance from top of crop to the line's writing baseline
  inkColor?: [number, number, number];
  source?: 'user' | 'starter';
  createdAt: number;
}

export interface UploadedHandwritingSheet {
  id: string;
  name: string;
  style: HandwritingSpeed;
  originalDataUrl: string;
  cleanInkDataUrl?: string;
  width: number;
  height: number;
  detectedInkColor: [number, number, number];
  slicedLines: SlicedLineStrip[];
  status: 'pending' | 'preprocessed' | 'extracting' | 'completed' | 'error';
  errorMessage?: string;
}

export interface SlicedLineStrip {
  id: string;
  sheetId: string;
  lineIndex: number;
  style: HandwritingSpeed;
  yStart: number;
  yEnd: number;
  width: number;
  height: number;
  baselineY: number; // Relative to line strip top (0..height)
  cleanInkDataUrl: string;
  rulerAnnotatedDataUrl: string;
  transcription?: string;
  extractedCount: number;
  status: 'ready' | 'analyzing' | 'done' | 'error';
  errorMessage?: string;
}

export interface GeminiLineExtractionResult {
  line_transcription: string;
  words: Array<{
    text: string;
    xmin: number; // 0..1000 scale
    xmax: number; // 0..1000 scale
  }>;
  segments: Array<{
    text: string;
    type: GlyphType;
    xmin: number; // 0..1000 scale
    xmax: number; // 0..1000 scale
  }>;
}

export interface SynthesizedGlyphToken {
  text: string;
  tier: 'tier1_word' | 'tier2_ligature' | 'tier3_character' | 'fallback_procedural' | 'mistake_scribble';
  sample?: GlyphSample;
  kerningOffset: number;
  rotationDeg: number;
  scaleX: number;
  scaleY: number;
  verticalJitterPx: number;
  isSpace?: boolean;
  spaceWidth?: number;
}

export interface SynthesizedWordUnit {
  originalWord: string;
  tokens: SynthesizedGlyphToken[];
  totalWidth: number;
  isMistakeInjected?: boolean;
}

export type PaperBackgroundStyle = 'blank_textured' | 'college_ruled' | 'engineering_grid' | 'custom_photo';

export interface PagePhysicsConfig {
  targetSpeed: HandwritingSpeed;
  paperStyle: PaperBackgroundStyle;
  customPaperDataUrl?: string;
  inkColorMode: 'extracted' | 'ballpoint_blue' | 'obsidian_black' | 'graphite_pencil' | 'custom';
  customInkHex: string;
  lineSpacingPx: number;
  fontSizeScale: number;
  wordSpacingPx: number;
  fastKerningOverlapPx: number; // -2 to -5px in fast/very_fast
  baselineWaveAmplitudePx: number; // 1D Perlin/Sine wave drift
  baselineWaveFrequency: number;
  leftMarginBasePx: number;
  leftMarginDriftRate: number; // Progressive horizontal margin creep
  lineTiltMaxDeg: number; // ±0.8 deg in normal, ±2.2 deg in very_fast
  microRotationMaxDeg: number; // ±2.5 deg
  microScaleJitter: number; // 0.95x - 1.05x
  mistakeProbabilityPct: number; // 0% to 5% chance per line
  inkPressureDropoff: number; // 0 to 1
  lightingVignetteIntensity: number; // 0 to 1
  cameraLensBlurPx: number; // e.g., 0.4px
  randomSeed: number;
}
