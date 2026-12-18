import 'dotenv/config';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import { GoogleGenAI, Type } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json({ limit: '25mb' }));

  app.post('/api/extract-line', async (req, res) => {
    try {
      const { imageDataUrl, styleHint, transcribeOnly } = req.body;
      if (!imageDataUrl || typeof imageDataUrl !== 'string') {
        return res.status(400).json({ error: 'Missing or invalid imageDataUrl' });
      }

      const apiKey = process.env.GEMINI_API_KEY || process.env.API_KEY;
      if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
        return res.status(401).json({
          error: 'GEMINI_API_KEY is not configured. Please check the Settings > Secrets panel or type the line transcription for local forced alignment.'
        });
      }

      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      });

      const base64Match = imageDataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
      const mimeType = base64Match ? base64Match[1] : 'image/png';
      const base64Data = base64Match ? base64Match[2] : imageDataUrl;

      if (transcribeOnly) {
        const transcribePrompt = `Examine this horizontal handwritten line strip (ignore the top red calibration ruler). Return the exact, case-sensitive text transcription of the handwritten words and punctuation on this line.`;
        const response = await ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: {
            parts: [
              {
                inlineData: {
                  mimeType,
                  data: base64Data,
                },
              },
              { text: transcribePrompt },
            ],
          },
          config: {
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                line_transcription: {
                  type: Type.STRING,
                  description: 'Exact case-sensitive text transcription of the handwritten line.',
                },
              },
              required: ['line_transcription'],
            },
          },
        });

        const rawText = (response.text ?? '{}').trim();
        const parsed = JSON.parse(rawText);
        return res.json(parsed);
      }

      const prompt = `Examine this horizontal handwritten line strip. A red precision calibration ruler from 0 to 1000 is drawn along the top edge with vertical tick guides every 25 and 50 units.
The handwriting speed style is "${styleHint || 'normal'}".
Perform an exact coordinate segmentation using the 0 to 1000 horizontal ruler scale:
1. "line_transcription": Full text transcription of the handwritten line (case-sensitive).
2. "words": Every full word on the line with its exact horizontal bounding interval [xmin, xmax] on the 0-1000 ruler.
3. "segments": Break the line down into granular tokens on the 0-1000 ruler:
   - Single letters ("letter", e.g., "a", "T", "g")
   - Connected cursive ligatures / n-grams ("ligature") whenever adjacent letters connect or belong to common high-speed joins ("th", "he", "in", "er", "an", "re", "on", "at", "en", "nd", "ti", "es", "or", "te", "of", "ed", "is", "it", "al", "ar", "st", "to", "nt", "ng", "se", "ha", "as", "ou", "io", "le", "ve", "co", "me", "de", "hi", "ri", "ro", "ic", "ne", "ea", "ra", "ce", "li", "ch", "ll", "be", "ma", "si", "om", "ur", "ing", "the", "and", "ion", "tio", "ent", "for", "her", "ter", "hat", "tha", "ere", "ate", "his", "con", "res", "ver", "all", "ons", "nce", "men", "ith", "ted", "ers", "pro", "thi", "wit", "are", "ess", "not", "ive", "was", "ect", "rea", "com", "eve", "per", "int", "est", "sta", "cti", "ica", "ist", "ear", "ain", "one", "our", "iti", "rat", "oo", "ee", "ff", "ss", "tt"). Extract connected strokes BOTH as a "ligature" AND as their constituent "letter" segments!
   - Punctuation marks ("punctuation", e.g., ".", ",", "!", "?", "-", "'", ";", ":")
   - Crossed-out / scribbled mistakes ("mistake") if any scratched-out word appears.
Ensure all xmin and xmax values are integers between 0 and 1000 corresponding strictly to the top red ruler.`;

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: {
          parts: [
            {
              inlineData: {
                mimeType,
                data: base64Data,
              },
            },
            { text: prompt },
          ],
        },
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              line_transcription: {
                type: Type.STRING,
                description: 'Full case-sensitive text transcription of the handwritten line.',
              },
              words: {
                type: Type.ARRAY,
                description: 'Bounding intervals (0-1000 scale) for each word on the line.',
                items: {
                  type: Type.OBJECT,
                  properties: {
                    text: { type: Type.STRING },
                    xmin: { type: Type.INTEGER },
                    xmax: { type: Type.INTEGER },
                  },
                  required: ['text', 'xmin', 'xmax'],
                },
              },
              segments: {
                type: Type.ARRAY,
                description: 'Granular bounding intervals (0-1000 scale) for individual letters, connected ligatures, punctuation, and strikethrough mistakes.',
                items: {
                  type: Type.OBJECT,
                  properties: {
                    text: { type: Type.STRING },
                    type: {
                      type: Type.STRING,
                      description: 'Must be one of: letter, ligature, punctuation, mistake',
                    },
                    xmin: { type: Type.INTEGER },
                    xmax: { type: Type.INTEGER },
                  },
                  required: ['text', 'type', 'xmin', 'xmax'],
                },
              },
            },
            required: ['line_transcription', 'words', 'segments'],
          },
        },
      });

      const rawText = (response.text ?? '{}').trim();
      const parsed = JSON.parse(rawText);
      return res.json(parsed);
    } catch (err: any) {
      console.error('Gemini Vision line extraction error:', err);
      return res.status(500).json({
        error: err?.message || 'Failed to analyze handwriting line with Gemini Vision.',
      });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`RealScribe Studio server listening on http://localhost:${PORT}`);
  });
}

startServer();
