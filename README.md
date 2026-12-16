# CamLink — Remote Camera Sharing

CamLink is a one-way browser camera-sharing app with a built-in, multilingual Text Scanner.

## How it works
1. The viewer opens CamLink and creates a private invite link (and QR code).
2. The camera owner opens the invite and sees a clear explanation of camera and microphone sharing.
3. The camera owner explicitly accepts and grants browser camera/microphone permission.
4. The camera device connects to the viewer and starts the live WebRTC broadcast.
5. The Text Scanner appears after permission is granted. The camera owner can upload a picture or temporarily switch the broadcast to the back camera, take a picture, and return to the front camera.
6. Tesseract.js recognizes text locally in the browser. The user can edit, copy, download, or read the extracted text aloud.
7. Either device can end the session.

## Text Scanner
- Browser-based OCR powered by the open-source Tesseract.js library.
- Supports language selection for English, Urdu, Hindi, Arabic, German, French, Spanish, Russian, Bengali, Punjabi, Tamil, Telugu, Simplified Chinese, and Japanese.
- Images are processed locally in the browser and are not sent to CamLink's server for OCR.
- The OCR worker and selected language data are downloaded from public CDNs and cached by the browser. First use of a language requires an internet connection.
- OCR accuracy depends on image quality, font, orientation, and language. Clear printed text generally works better than handwriting.
- Tesseract.js recognizes images, not PDF files directly.

## Architecture
- Vite frontend deployed on Vercel.
- Supabase Realtime Broadcast transports WebRTC offer/answer/ICE signalling.
- WebRTC carries live audio/video directly between browsers.
- Tesseract.js and WebAssembly perform OCR locally in the camera owner's browser. No Gemini or paid OCR API is required.

## Configure locally
1. Copy `.env.example` to `.env.local`.
2. Set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` using your Supabase project's URL and publishable (or legacy anon) key.
3. In Supabase, enable Realtime and allow the required Broadcast channel connections.
4. Run:
   ```sh
   npm install
   npm run dev
   ```

## Deploy to Vercel
Add `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` to the Vercel project environment. No Gemini API key or paid OCR API key is needed.

## Background camera note
The camera page requests the Screen Wake Lock API where supported to reduce screen sleep. Browser and mobile operating-system privacy rules may pause camera access or networking when a tab is backgrounded or the device is locked. Keep the camera page open in the foreground for reliable streaming. CamLink cannot bypass those platform restrictions or keep a camera running invisibly.

## Security and limitations
- Invite URLs contain a high-entropy room key. Treat them like a password.
- The camera owner must explicitly open the invite, accept, and grant browser permission.
- The current MVP is intended for one viewer and one camera device per session.
- Replacing the active video track for a rear-camera photo may cause a short video interruption; device/browser support varies. The app attempts to restore the previous camera if a requested lens cannot be opened.
- OCR runs locally, but the OCR engine and language data are third-party open-source assets delivered from public CDNs. A network connection is needed for first-time downloads.
- Realtime signalling uses link-based access; it is not account authentication. Add private-channel authorization and server-side session controls before treating this as a high-security product.
- Some networks require a TURN relay service for reliable connections.
- Do not use this app to monitor anyone without their knowledge and consent.
