/**
 * One small live Gemini call to verify GEMINI_API_KEY + GEMINI_MODEL.
 * Prints only status/model/finish — never the key. Retries transient 5xx.
 */
require('dotenv').config({ override: true, quiet: true });
delete process.env.GOOGLE_API_KEY;
delete process.env.GOOGLE_GENAI_USE_VERTEXAI;

const key   = process.env.GEMINI_API_KEY || '';
const model = process.env.GEMINI_MODEL   || 'gemini-3.8-flash';
const ATTEMPTS = 4, BACKOFF_MS = 12000, CALL_TIMEOUT_MS = 45000;

const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  if (!key) { console.error('gemini_check=FAIL no_key'); process.exit(1); }

  const { GoogleGenAI } = require('@google/genai');
  const genai = new GoogleGenAI({ apiKey: key });

  for (let i = 1; i <= ATTEMPTS; i++) {
    try {
      const res = await genai.models.generateContent({
        model,
        contents: 'Reply with exactly: OK',
        config: { abortSignal: AbortSignal.timeout(CALL_TIMEOUT_MS) }
      });
      const text = (res.candidates?.[0]?.content?.parts || []).map(p => p.text).join('').trim();
      const finish = res.candidates?.[0]?.finishReason;
      console.log(`gemini_check=model:${model} key_len:${key.length} attempt:${i} finish:${finish} reply:${text.slice(0, 20)}`);
      process.exit(text ? 0 : 1);
    } catch (e) {
      const msg = String(e?.message || e);
      const transient = /503|UNAVAILABLE|high demand|overloaded|timeout|aborted/i.test(msg);
      console.error(`gemini_check=attempt:${i} error:${msg.slice(0, 160)}`);
      if (!transient || i === ATTEMPTS) process.exit(1);
      await sleep(BACKOFF_MS);
    }
  }
})();
