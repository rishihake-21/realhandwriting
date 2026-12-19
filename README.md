# RealScribe Studio

Turn scanned handwriting into reusable ink samples, type new text, and export an A4 PDF or PNG. The browser does the image processing. There is no API key or remote transcription service.

## Run locally

Use Node.js 22.13+ or 24 and npm. From the project folder run

```sh
npm ci
npm run dev
```

Open the loopback URL printed by Vite. Keep the development server on your computer. The supplied workspace includes a private, Git-ignored `src/profile.local.json` that seeds a new browser library during development. The production build excludes it. Anyone with access to the development server can access that file. Remove it if you want to start without the preloaded samples. Resetting the library clears the browser copy only.

## Make a page

1. Select **Write** and replace the example text. If the header says **Starter handwriting**, import scans first.
2. Choose a speed, paper and ink. **Shuffle writing** picks new letter variants. **Erase and rewrite** draws the remains of a different letter underneath the correct one. **Cross out** inserts a struck fragment. The rate applies to words of at least four characters. Set it to zero for clean text.
3. **Export PNG** saves the displayed page. **Export Print PDF** saves all pages. The output is rasterized and does not include searchable text.

## Import scans

Choose one or more unlocked PDFs or photos in **Import scans**. PDF.js renders each page locally. For unfamiliar scans, including recompressed copies, the app straightens slight tilts and runs the English PP-OCRv5 mobile detector and recognizer in a browser worker. The model and WebAssembly runtime load from this site on demand (about 16 MB before compression). The two original assignments still use reviewed letter boundaries in `src/utils/calibration.ts` when their SHA-256 hashes match.

Review the suggested text against each ink strip before saving. Recognition can misread handwriting and printed labels, especially on crowded or heavily slanted pages. Correct the text to regenerate its word and letter samples, or clear it to skip the strip. Uncertain lines may be left blank for manual transcription. Select individual samples to exclude them. Only saved samples enter the browser library. Reimporting identical samples at the same speed updates them.

Use **Library** to check results, remove bad cuts, adjust baselines or draw missing letters. Samples are combined into one browser library per origin. Use separate browser profiles for different writers.

Whole words and letter groups take priority over individual letters. Missing characters use a bundled font or system fallback. Scans capture the appearance of ink. They do not record stroke order, timing or physical pressure. Corrections and variation are simulated.

## Development

- `npm test` checks scan processing, registration, alignment and synthesis.
- `npm run lint` runs TypeScript.
- `npm run build` generates the static site in `dist/`. Serve it on localhost or HTTPS so the Web Crypto API is available.

After building, run `npm run test:scans -- "path/to/first.pdf" "path/to/second.pdf"` with the two originals. This tests the original imports, a generated image-only PDF, transcript edits and a blank page in the production app in a temporary Chrome profile and blocks external requests. Set `BROWSER_CHANNEL=msedge` to use Edge instead or set `CHROMIUM_PATH` to your Chromium executable. Set `SAVE_PROFILE=1` to regenerate the local development profile and preview PDF, replacing the previous copies.
