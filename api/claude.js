// Server side of the Claude panel when the studio runs on its own site (Vercel).
// The browser runs the tool loop; this function only adds the API key and forwards one step to Anthropic.
// Needs two environment variables: ANTHROPIC_API_KEY and STUDIO_PASSWORD (the password keeps strangers off your key).
// Optional: ANTHROPIC_MODEL (default claude-sonnet-5-5).
const crypto = require('crypto');

const MODEL = process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5';
const MAX_BODY = 600000;

function samePassword(given, expected) {
  const a = crypto.createHash('sha256').update(String(given || '')).digest();
  const b = crypto.createHash('sha256').update(String(expected || '')).digest();
  return crypto.timingSafeEqual(a, b);
}

module.exports = async (req, res) => {
  const key = process.env.ANTHROPIC_API_KEY;
  const pass = process.env.STUDIO_PASSWORD;
  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'GET') return res.status(200).json({ configured: Boolean(key && pass), needsPassword: true, model: MODEL });
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST' });
  if (!key || !pass) return res.status(503).json({ error: 'Set ANTHROPIC_API_KEY and STUDIO_PASSWORD in the Vercel project settings' });
  if (!samePassword(req.headers['x-studio-password'], pass)) return res.status(401).json({ error: 'Wrong studio password' });

  const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
  const { messages, tools } = body;
  if (!Array.isArray(messages) || !messages.length || messages.length > 80) return res.status(400).json({ error: 'messages must be a non-empty list' });
  if (tools && (!Array.isArray(tools) || tools.length > 24)) return res.status(400).json({ error: 'tools must be a short list' });
  if (JSON.stringify(body).length > MAX_BODY) return res.status(413).json({ error: 'Request too large' });

  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model: MODEL, max_tokens: 4096, messages, ...(tools && tools.length ? { tools } : {}) }),
    });
    const data = await r.json().catch(() => ({ error: { message: 'Anthropic sent an unreadable answer' } }));
    return res.status(r.status).json(data);
  } catch (e) {
    return res.status(502).json({ error: 'Could not reach Anthropic: ' + (e && e.message ? e.message : e) });
  }
};
