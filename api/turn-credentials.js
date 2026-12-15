// Vercel serverless function: generates short-lived Cloudflare TURN credentials.
// Permanent Cloudflare secrets remain server-side and are never returned to clients.
import { createHmac, timingSafeEqual } from 'node:crypto';

const recentRequests = new Map();
const WINDOW_MS = 10 * 60 * 1000;
const MAX_REQUESTS_PER_WINDOW = 20;

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  // Accept same-origin browser requests only. This is a basic abuse barrier,
  // not user authentication; keep the endpoint response minimal.
  const origin = req.headers.origin;
  const requestHost = req.headers['x-forwarded-host'] || req.headers.host;
  let originHost = '';
  try { originHost = new URL(origin || '').host; } catch {}
  if (!originHost || !requestHost || originHost !== requestHost) {
    return res.status(403).json({ error: 'Forbidden origin' });
  }

  const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown').split(',')[0].trim();
  const now = Date.now();
  const recent = (recentRequests.get(ip) || []).filter(timestamp => now - timestamp < WINDOW_MS);
  if (recent.length >= MAX_REQUESTS_PER_WINDOW) {
    return res.status(429).json({ error: 'Too many credential requests. Please wait and try again.' });
  }
  recent.push(now);
  recentRequests.set(ip, recent);
  if (recentRequests.size > 2000) {
    for (const [key, timestamps] of recentRequests) {
      if (!timestamps.length || now - timestamps[timestamps.length - 1] >= WINDOW_MS) recentRequests.delete(key);
    }
  }

  const body = typeof req.body === 'string' ? (() => { try { return JSON.parse(req.body); } catch { return {}; } })() : (req.body || {});
  const { roomId, roomKey, proof } = body;
  const keyId = process.env.TURN_KEY_ID;
  const keySecret = process.env.TURN_KEY_API_TOKEN;
  if (!keyId || !keySecret) {
    console.error('Cloudflare TURN environment variables are missing.');
    return res.status(503).json({ error: 'TURN service is not configured. Check TURN_KEY_ID and TURN_KEY_API_TOKEN in Vercel Production.' });
  }
  if (!roomId || !roomKey || !proof) {
    return res.status(400).json({ error: 'A valid CamLink invitation is required.' });
  }
  const expected = createHmac('sha256', keySecret).update(String(roomId) + ':' + String(roomKey)).digest();
  let supplied;
  try { supplied = Buffer.from(String(proof), 'base64url'); } catch { supplied = Buffer.alloc(0); }
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
    return res.status(403).json({ error: 'Invalid CamLink invitation.' });
  }
  try {
    const upstream = await fetch(
      `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${keySecret}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ ttl: 86400 }),
        signal: AbortSignal.timeout(7000)
      }
    );

    if (!upstream.ok) {
      console.error('Cloudflare TURN credential generation failed with status:', upstream.status);
      const message = upstream.status === 401 || upstream.status === 403
        ? 'Cloudflare rejected the TURN API key. Rotate the key if exposed and update TURN_KEY_API_TOKEN in Vercel.'
        : upstream.status === 429
          ? 'Cloudflare rate limit reached. Wait briefly and try again.'
          : 'Cloudflare could not generate TURN credentials. Check the TURN key and Cloudflare service status.';
      return res.status(502).json({ error: message, upstreamStatus: upstream.status });
    }

    const data = await upstream.json();
    if (!Array.isArray(data.iceServers) || !data.iceServers.length) {
      console.error('Cloudflare TURN returned an invalid ICE server response.');
      return res.status(502).json({ error: 'TURN service returned an invalid response.' });
    }

    return res.status(200).json({ iceServers: data.iceServers });
  } catch (error) {
    console.error('Cloudflare TURN request failed:', error?.message || 'Unknown error');
    return res.status(502).json({ error: 'TURN service is temporarily unavailable.' });
  }
}
