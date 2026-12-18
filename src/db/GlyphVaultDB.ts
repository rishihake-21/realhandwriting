import { GlyphSample, GlyphType, HandwritingSpeed } from '../types';

const DB_NAME = 'RealScribeGlyphVaultDB';
const DB_VERSION = 1;
const STORE_NAME = 'glyphs';

/**
 * Module 1: IndexedDB Multi-Sample Glyph Vault
 * Stores multi-sample transparent ink crops (letters, connected ligatures, words, punctuation, mistakes)
 * with baselineOffset for true descender/ascender alignment.
 * Includes an automatic in-memory mirror so unit tests in Node (where indexedDB is absent) and
 * synchronous queries execute seamlessly.
 */
export class GlyphVaultDB {
  private dbPromise: Promise<IDBDatabase | null> | null = null;
  private memoryMirror: Map<string, GlyphSample> = new Map();
  private initialized = false;

  constructor() {
    this.init();
  }

  private init(): Promise<IDBDatabase | null> {
    if (this.dbPromise) return this.dbPromise;

    if (typeof indexedDB === 'undefined') {
      this.initialized = true;
      this.dbPromise = Promise.resolve(null);
      return this.dbPromise;
    }

    this.dbPromise = new Promise((resolve) => {
      try {
        const request = indexedDB.open(DB_NAME, DB_VERSION);

        request.onupgradeneeded = (event) => {
          const db = (event.target as IDBOpenDBRequest).result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
            store.createIndex('by_style', 'style', { unique: false });
            store.createIndex('by_type', 'type', { unique: false });
            store.createIndex('by_text', 'text', { unique: false });
            store.createIndex('by_style_text', ['style', 'text'], { unique: false });
          }
        };

        request.onsuccess = (event) => {
          const db = (event.target as IDBOpenDBRequest).result;
          this.loadMirrorFromIDB(db).then(() => {
            this.initialized = true;
            resolve(db);
          });
        };

        request.onerror = () => {
          console.warn('IndexedDB unavailable, falling back to in-memory vault.');
          this.initialized = true;
          resolve(null);
        };
      } catch {
        this.initialized = true;
        resolve(null);
      }
    });

    return this.dbPromise;
  }

  private async loadMirrorFromIDB(db: IDBDatabase): Promise<void> {
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const req = store.getAll();
        req.onsuccess = () => {
          const items: GlyphSample[] = req.result || [];
          // Keep seeded choices stable after IndexedDB returns records in key order.
          items.sort((a: GlyphSample, b: GlyphSample) => a.createdAt - b.createdAt);
          for (const item of items) {
            this.memoryMirror.set(item.id, item);
          }
          resolve();
        };
        req.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  public async waitUntilReady(): Promise<void> {
    await this.init();
  }

  public async addSample(sample: Omit<GlyphSample, 'id' | 'createdAt'> & { id?: string; createdAt?: number }): Promise<GlyphSample> {
    const db = await this.init();
    const fullSample: GlyphSample = {
      ...sample,
      id: sample.id || `glyph_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`,
      createdAt: sample.createdAt || Date.now(),
    };

    this.memoryMirror.set(fullSample.id, fullSample);

    if (db) {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        store.put(fullSample);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    }

    return fullSample;
  }

  public async addSamplesBatch(
    samples: Array<Omit<GlyphSample, 'id' | 'createdAt'> & { id?: string; createdAt?: number }>
  ): Promise<GlyphSample[]> {
    const db = await this.init();
    const now = Date.now();
    const fullSamples: GlyphSample[] = samples.map((s, idx) => ({
      ...s,
      id: s.id || `glyph_${now}_${idx}_${Math.random().toString(36).substring(2, 8)}`,
      createdAt: s.createdAt || now + idx,
    }));

    if (db && fullSamples.length > 0) {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        for (const s of fullSamples) {
          store.put(s);
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    }

    for (const s of fullSamples) this.memoryMirror.set(s.id, s);
    return fullSamples;
  }

  public async updateSample(sample: GlyphSample): Promise<void> {
    const db = await this.init();
    this.memoryMirror.set(sample.id, sample);
    if (db) {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).put(sample);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    }
  }

  public async deleteSample(id: string): Promise<void> {
    const db = await this.init();
    this.memoryMirror.delete(id);
    if (db) {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).delete(id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    }
  }

  public async clearAll(): Promise<void> {
    const db = await this.init();
    this.memoryMirror.clear();
    if (db) {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    }
  }

  public async getAllSamples(): Promise<GlyphSample[]> {
    await this.init();
    return Array.from(this.memoryMirror.values());
  }

  public getAllSamplesSync(): GlyphSample[] {
    return Array.from(this.memoryMirror.values());
  }

  public getSamplesByStyleAndText(
    style: HandwritingSpeed,
    text: string,
    typeFilter?: GlyphType
  ): GlyphSample[] {
    const results: GlyphSample[] = [];
    for (const s of this.memoryMirror.values()) {
      if (s.style === style && s.text === text) {
        if (!typeFilter || s.type === typeFilter) {
          results.push(s);
        }
      }
    }
    return results;
  }

  public hasUserSamples(): boolean {
    for (const s of this.memoryMirror.values()) {
      if (s.source === 'user') return true;
    }
    return false;
  }

  public getSamplesWithFallbackSpeed(
    targetStyle: HandwritingSpeed,
    text: string,
    typeFilter?: GlyphType
  ): GlyphSample[] {
    const fallbackOrder: Record<HandwritingSpeed, HandwritingSpeed[]> = {
      normal: ['normal', 'fast', 'very_fast'],
      fast: ['fast', 'normal', 'very_fast'],
      very_fast: ['very_fast', 'fast', 'normal'],
    };

    const userBuckets: Record<HandwritingSpeed, GlyphSample[]> = {
      normal: [],
      fast: [],
      very_fast: [],
    };
    const starterBuckets: Record<HandwritingSpeed, GlyphSample[]> = {
      normal: [],
      fast: [],
      very_fast: [],
    };

    let vaultHasAnyUserSample = false;

    for (const s of this.memoryMirror.values()) {
      if (s.source === 'user') {
        vaultHasAnyUserSample = true;
      }
      if (s.text === text && (!typeFilter || s.type === typeFilter)) {
        if (s.source === 'user') {
          userBuckets[s.style].push(s);
        } else {
          // Records with source === undefined or 'starter' are classed as starter
          starterBuckets[s.style].push(s);
        }
      }
    }

    const order = fallbackOrder[targetStyle];

    // 1. User samples first, following the speed-fallback order
    for (const spd of order) {
      if (userBuckets[spd].length > 0) {
        return userBuckets[spd];
      }
    }

    // 2. If the type is word or ligature and hasUserSamples() is true, return []
    // to prevent splicing a font-rendered starter word/ligature into user letters.
    if (vaultHasAnyUserSample && (typeFilter === 'word' || typeFilter === 'ligature')) {
      return [];
    }

    // 3. Starter samples, following the speed-fallback order
    for (const spd of order) {
      if (starterBuckets[spd].length > 0) {
        return starterBuckets[spd];
      }
    }

    return [];
  }

  public getMistakeSamples(targetStyle: HandwritingSpeed): GlyphSample[] {
    const userPrimary: GlyphSample[] = [];
    const userFallback: GlyphSample[] = [];
    const starterPrimary: GlyphSample[] = [];
    const starterFallback: GlyphSample[] = [];

    for (const s of this.memoryMirror.values()) {
      if (s.type === 'mistake') {
        if (s.source === 'user') {
          if (s.style === targetStyle) userPrimary.push(s);
          else userFallback.push(s);
        } else {
          if (s.style === targetStyle) starterPrimary.push(s);
          else starterFallback.push(s);
        }
      }
    }
    if (userPrimary.length > 0) return userPrimary;
    if (userFallback.length > 0) return userFallback;
    return starterPrimary.length > 0 ? starterPrimary : starterFallback;
  }
}

export const glyphVault = new GlyphVaultDB();
