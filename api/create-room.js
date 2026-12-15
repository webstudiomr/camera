import { createHmac, randomBytes } from 'node:crypto';

const recentRequests = new Map();
const WINDOW_MS = 10 * 60 * 1000;
const MAX_REQUESTS_PER_WINDOW = 10;

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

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
    return res.status(429).json({ error: 'Too many invitation requests. Please wait and try again.' });
  }
  recent.push(now);
  recentRequests.set(ip, recent);

  const signingSecret = process.env.TURN_KEY_API_TOKEN;
  if (!signingSecret) return res.status(503).json({ error: 'Secure invitation service is not configured.' });

  const roomId = randomBytes(16).toString('hex');
  const roomKey = randomBytes(32).toString('hex');
  const proof = createHmac('sha256', signingSecret).update(roomId + ':' + roomKey).digest('base64url');
  return res.status(200).json({ roomId, roomKey, proof });
}
