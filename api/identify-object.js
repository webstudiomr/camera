// Identifies a user-selected or captured image with Gemini.
// The API key stays on the server and is never exposed to the browser.
const LANGUAGES = [
  'English', 'Urdu', 'Hindi', 'German', 'Arabic', 'Bengali',
  'Chinese (Simplified)', 'Spanish', 'French', 'Russian', 'Portuguese',
  'Japanese', 'Korean', 'Turkish', 'Indonesian', 'Punjabi',
  'Persian', 'Swahili', 'Italian', 'Dutch', 'Thai', 'Vietnamese',
  'Polish', 'Tamil', 'Telugu', 'Marathi', 'Gujarati', 'Kannada',
  'Malayalam', 'Ukrainian', 'Greek', 'Hebrew', 'Romanian', 'Czech',
  'Swedish', 'Norwegian', 'Danish', 'Finnish', 'Malay', 'Nepali',
  'Pashto', 'Sinhala', 'Burmese', 'Filipino', 'Hausa', 'Yoruba',
  'Amharic', 'Zulu', 'Serbian', 'Croatian', 'Hungarian', 'Slovak',
  'Bulgarian', 'Uzbek', 'Kazakh', 'Azerbaijani'
];

const recentRequests = new Map();
const WINDOW_MS = 10 * 60 * 1000;
const MAX_REQUESTS_PER_WINDOW = 8;
const MAX_IMAGE_CHARS = 3_600_000; // Keep JSON requests below Vercel's 4.5 MB function body limit.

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
    return res.status(429).json({ error: 'Too many identification requests. Please wait and try again.' });
  }
  recent.push(now);
  recentRequests.set(ip, recent);
  if (recentRequests.size > 2000) {
    for (const [key, timestamps] of recentRequests) {
      if (!timestamps.length || now - timestamps[timestamps.length - 1] >= WINDOW_MS) recentRequests.delete(key);
    }
  }

  const body = typeof req.body === 'string' ? (() => { try { return JSON.parse(req.body); } catch { return {}; } })() : (req.body || {});
  const imageData = typeof body.imageData === 'string' ? body.imageData : '';
  const mimeType = typeof body.mimeType === 'string' ? body.mimeType : '';
  if (!imageData || imageData.length > MAX_IMAGE_CHARS || !['image/jpeg', 'image/png', 'image/webp'].includes(mimeType)) {
    return res.status(400).json({ error: 'Please send a valid JPG, PNG, or WebP image under 3 MB.' });
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(imageData)) {
    return res.status(400).json({ error: 'The image data is invalid.' });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return res.status(503).json({ error: 'The identification service is not configured yet. Add GEMINI_API_KEY to the Vercel Production environment.' });

  const languageList = LANGUAGES.join(', ');
  const prompt = `Identify the main visible object in this image. Do not guess if the image is unclear; say "Unclear image" and explain what is missing. Return ONLY valid JSON with this exact structure:
{
  "name": "the common object name in English",
  "category": "short category",
  "description": "one concise factual description in English",
  "uses": "common uses in English",
  "translations": { "English": "name", "Urdu": "name", "Hindi": "name" }
}
Translate the object's common name naturally into every one of these languages: ${languageList}. Include every language as a key in translations. For Chinese use Simplified Chinese. Use native scripts where applicable, not transliteration, except where a language normally uses Latin script. If the object has no exact equivalent, give the commonly used local term. Keep the translations to names only. Do not invent brand, model, material, or medical claims.`;

  try {
    const upstream = await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [
          { inline_data: { mime_type: mimeType, data: imageData } },
          { text: prompt }
        ] }],
        generationConfig: { responseMimeType: 'application/json', temperature: 0.2, maxOutputTokens: 2500 }
      }),
      signal: AbortSignal.timeout(25000)
    });
    const payload = await upstream.json().catch(() => ({}));
    if (!upstream.ok) {
      const message = String(payload?.error?.message || 'The image identification provider returned an error.').slice(0, 220);
      console.error('Gemini object identification failed:', upstream.status, message);
      return res.status(upstream.status === 429 ? 429 : 502).json({
        error: upstream.status === 429 ? 'The identification service is busy. Please try again shortly.' : 'The identification service could not process this picture. Please try again.'
      });
    }
    const text = payload?.candidates?.[0]?.content?.parts?.map(part => part.text || '').join('').trim();
    if (!text) return res.status(502).json({ error: 'No identification result was returned. Try a clearer picture.' });
    let result;
    try { result = JSON.parse(text); } catch {
      const cleaned = text.replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim();
      try { result = JSON.parse(cleaned); } catch { throw new Error('The identification result was not valid JSON.'); }
    }
    if (!result || typeof result.name !== 'string' || !result.name.trim()) {
      return res.status(502).json({ error: 'The object could not be identified clearly. Try another picture.' });
    }
    const translations = {};
    for (const language of LANGUAGES) {
      const translated = result.translations?.[language];
      if (typeof translated === 'string' && translated.trim()) translations[language] = translated.trim().slice(0, 100);
    }
    return res.status(200).json({
      name: result.name.trim().slice(0, 120),
      category: typeof result.category === 'string' ? result.category.slice(0, 100) : '',
      description: typeof result.description === 'string' ? result.description.slice(0, 600) : '',
      uses: typeof result.uses === 'string' ? result.uses.slice(0, 500) : '',
      translations
    });
  } catch (error) {
    console.error('Object identification request failed:', error?.message || 'Unknown error');
    return res.status(502).json({ error: 'Could not identify this picture right now. Check your connection and try again.' });
  }
}
