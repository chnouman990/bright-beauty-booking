import { PhorestError } from './phorest.js';

export async function readJson(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') { try { return JSON.parse(req.body); } catch { return {}; } }
  const chunks = [];
  let size = 0;
  for await (const c of req) { size += c.length; if (size > 20000) break; chunks.push(c); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { return {}; }
}

export function send(res, status, data) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(data));
}

export function fail(res, err, fallbackMsg = 'Something went wrong. Please try again or call the clinic.') {
  const status = err instanceof PhorestError ? err.status : 500;
  // Log details for Vercel logs; never send Phorest internals or credentials to the browser.
  console.error('[booking]', err.message, err.body ? JSON.stringify(err.body).slice(0, 2000) : '');
  send(res, status >= 400 && status < 500 && status !== 401 ? 400 : 502, { error: fallbackMsg });
}

// Best-effort rate limit per IP (per serverless instance)
const hits = new Map();
export function rateLimited(req, key, max, windowMs) {
  const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '?').split(',')[0].trim();
  const k = `${key}:${ip}`;
  const now = Date.now();
  const list = (hits.get(k) || []).filter(t => now - t < windowMs);
  list.push(now);
  hits.set(k, list);
  if (hits.size > 5000) hits.clear();
  return list.length > max;
}
