// Optional serverless endpoint for the "Find more with AI" button when BriefReady
// is hosted outside Claude (Vercel, Netlify with a small adapter, or any Node host).
//
//   POST /api/extract   body: { "text": "<client request>" }
//   200  { "text": "<raw model reply>" }   the browser parses it and runs the quote check
//
// The API key stays on the server (ANTHROPIC_API_KEY). The prompt is built here, so
// callers cannot use this endpoint as a general-purpose proxy.
// If the variable is missing the endpoint answers 503 and the app falls back to rules only.
const AI = require('../src/ai.js');

const MODEL = process.env.BRIEFREADY_MODEL || 'claude-haiku-5-5';
const MAX_BODY = 40000;
const hits = new Map(); // very small per-instance rate limit; use your host's limiter for real traffic

function limited(ip) {
  const now = Date.now();
  const list = (hits.get(ip) || []).filter((t) => now - t < 60000);
  list.push(now);
  hits.set(ip, list);
  if (hits.size > 5000) hits.clear();
  return list.length > 6; // 6 requests per minute per address
}

module.exports = async function handler(req, res) {
  res.setHeader('content-type', 'application/json');
  if (req.method !== 'POST') { res.statusCode = 405; return res.end(JSON.stringify({ error: 'POST only' })); }
  if (!process.env.ANTHROPIC_API_KEY) { res.statusCode = 503; return res.end(JSON.stringify({ error: 'AI is not configured on this server' })); }
  const ip = String((req.headers['x-forwarded-for'] || '').split(',')[0] || req.socket.remoteAddress || 'unknown');
  if (limited(ip)) { res.statusCode = 429; return res.end(JSON.stringify({ error: 'Too many requests' })); }

  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = null; } }
  if (!body && req.on) {
    body = await new Promise((resolve) => {
      let raw = '';
      req.on('data', (c) => { raw += c; if (raw.length > MAX_BODY) { resolve(null); req.destroy(); } });
      req.on('end', () => { try { resolve(JSON.parse(raw)); } catch (e) { resolve(null); } });
    });
  }
  if (!body || typeof body.text !== 'string' || !body.text.trim()) { res.statusCode = 400; return res.end(JSON.stringify({ error: 'Send {"text": "..."}' })); }

  const prompt = AI.buildPrompt(body.text); // also trims the text to the size limit
  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: MODEL, max_tokens: 1500, temperature: 0, messages: [{ role: 'user', content: prompt }] })
    });
    if (!r.ok) { res.statusCode = 502; return res.end(JSON.stringify({ error: 'AI service error ' + r.status })); }
    const j = await r.json();
    const text = (j.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
    res.statusCode = 200;
    return res.end(JSON.stringify({ text }));
  } catch (e) {
    res.statusCode = 502;
    return res.end(JSON.stringify({ error: 'AI service unreachable' }));
  }
};
