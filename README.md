# CamLink — Remote Camera Sharing

CamLink is a one-way browser camera-sharing app with a viewer-first invitation flow.

## How it works
1. The device that wants to view a camera opens CamLink and creates a private invite link (and QR code).
2. The camera device opens that link.
3. The camera owner connects, grants browser camera/microphone permission, and presses **Start broadcasting**.
4. The viewer receives the live WebRTC stream.
5. Either device can end the session.

## Architecture
- Vite frontend deployed on Vercel.
- Supabase Realtime Broadcast transports WebRTC offer/answer/ICE signalling.
- WebRTC carries live audio/video directly between browsers.
- Video is not uploaded, recorded, or stored by CamLink.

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
Import this GitHub repository as a Vite project. Add `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` for Production, Preview and Development, then deploy. Vercel provides HTTPS; Supabase Realtime is the persistent signalling service.

## Background camera note
The camera page requests the Screen Wake Lock API where supported to reduce screen sleep. Browser and mobile operating-system privacy rules may pause camera access or networking when a tab is backgrounded or the device is locked. Keep the camera page open in the foreground for reliable streaming. CamLink cannot bypass those platform restrictions or keep a camera running invisibly.

## Security and limitations
- Invite URLs contain a high-entropy room key. Treat them like a password.
- The camera owner must explicitly open the invite, grant browser permission, and press Start broadcasting.
- The current MVP is intended for one viewer and one camera device per session.
- Realtime signalling uses link-based access; it is not account authentication. Add private-channel authorization and server-side session controls before treating this as a high-security product.
- STUN is configured. Some networks require a TURN relay service for reliable connections.
- Do not use this app to monitor anyone without their knowledge and consent.
