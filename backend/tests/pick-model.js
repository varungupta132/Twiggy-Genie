/**
 * Probe candidate Gemini models with one tiny call each; print the first that
 * answers. Never prints the key. Writes nothing — caller updates .env.
 */
require('dotenv').config({ override: true, quiet: true });
delete process.env.GOOGLE_API_KEY;
delete process.env.GOOGLE_GENAI_USE_VERTEXAI;

const key = process.env.GEMINI_API_KEY || '';
const CANDIDATES = (process.env.GEMINI_CANDIDATES || 'gemini-3.8-flash,gemini-flash-latest,gemini-2.5-flash,gemini-2.5-flash-lite,gemini-flash-lite-latest').split(',');

(async () => {
  if (!key) { console.error('pick_model=FAIL no_key'); process.exit(1); }
  const { GoogleGenAI } = require('@google/genai');
  const genai = new GoogleGenAI({ apiKey: key });
  for (const m of CANDIDATES.map(s => s.trim()).filter(Boolean)) {
    try {
      const res = await genai.models.generateContent({
        model: m, contents: 'Reply OK',
        config: { abortSignal: AbortSignal.timeout(40000) }
      });
      const text = (res.candidates?.[0]?.content?.parts || []).map(p => p.text).join('').trim();
      if (text) { console.log(`pick_model=OK ${m}`); process.exit(0); }
      console.error(`pick_model=empty ${m}`);
    } catch (e) {
      const msg = String(e?.message || e).slice(0, 120);
      console.error(`pick_model=fail ${m} :: ${msg}`);
    }
  }
  process.exit(1);
})();
