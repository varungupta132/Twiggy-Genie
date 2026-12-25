/** List model names visible to this API key (no key printed). */
require('dotenv').config({ override: true, quiet: true });
delete process.env.GOOGLE_API_KEY;
(async () => {
  const { GoogleGenAI } = require('@google/genai');
  const genai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  try {
    const names = [];
    for await (const m of genai.models.list()) names.push(m.name);
    console.log('models=' + names.filter(n => /flash|pro/i.test(n)).join(', '));
  } catch (e) { console.error('list_models=ERROR ' + String(e?.message || e).slice(0, 200)); process.exit(1); }
})();
