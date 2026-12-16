# CamLink — Remote Camera Sharing

CamLink is a one-way browser camera-sharing app with a viewer-first invitation flow and a multilingual Things Identifier.

## How it works
1. The viewer opens CamLink and creates a private invite link (and QR code).
2. The camera owner opens the invite and sees a clear explanation of camera and microphone sharing.
3. The camera owner explicitly accepts and grants browser camera/microphone permission.
4. The camera device connects to the viewer and starts the live WebRTC broadcast.
5. After the broadcast connects, the Things Identifier appears. The camera owner can upload a picture from the gallery or temporarily switch the broadcast to the back camera, take a picture, and return to the front camera.
6. The identifier returns the object name in English, Urdu, Hindi, German, and other major languages, plus a short description and common uses.
7. Either device can end the session.

## Architecture
- Vite frontend deployed on Vercel.
- Supabase Realtime Broadcast transports WebRTC offer/answer/ICE signalling.
- WebRTC carries live audio/video directly between browsers.
- Gemini processes object-identification images through a server-side Vercel function. The Gemini API key is never exposed to the browser.
- CamLink does not store uploaded or captured identification images.

## Configure locally
1. Copy `.env.example` to `.env.local`.
2. Set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` using your Supabase project's URL and publishable (or legacy anon) key.
3. Set `GEMINI_API_KEY` for the server-side identification function. Never rename it with a `VITE_` prefix.
4. In Supabase, enable Realtime and allow the required Broadcast channel connections.
5. Run:
   ```sh
   npm install
   npm run dev
   ```

## Deploy to Vercel
Add `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` for the frontend, and add `GEMINI_API_KEY` as a **server-side Production environment variable**. Do not expose the Gemini key in frontend code. Redeploy after setting environment variables.

## Background camera note
The camera page requests the Screen Wake Lock API where supported to reduce screen sleep. Browser and mobile operating-system privacy rules may pause camera access or networking when a tab is backgrounded or the device is locked. Keep the camera page open in the foreground for reliable streaming. CamLink cannot bypass those platform restrictions or keep a camera running invisibly.

## Security and limitations
- Invite URLs contain a high-entropy room key. Treat them like a password.
- The camera owner must explicitly open the invite, accept, and grant browser permission.
- The current MVP is intended for one viewer and one camera device per session.
- Replacing the active video track for a rear-camera photo may cause a short video interruption; device/browser support varies. The app attempts to restore the previous camera if a requested lens cannot be opened.
- Identification images are sent to Google's Gemini API for analysis. They are not saved in CamLink's own storage; review Google's API data terms before production use.
- Realtime signalling uses link-based access; it is not account authentication. Add private-channel authorization and server-side session controls before treating this as a high-security product.
- Some networks require a TURN relay service for reliable connections.
- Do not use this app to monitor anyone without their knowledge and consent.
