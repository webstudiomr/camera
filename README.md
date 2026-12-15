# CamLink — Remote Camera Sharing

CamLink is a one-way browser camera-sharing app. One device creates a private invite link; another device requests access; the camera owner approves before a WebRTC stream starts.

## Architecture
- Vite static frontend deployed on Vercel.
- Supabase Realtime Broadcast transports WebRTC offer/answer/ICE signalling.
- WebRTC carries the live audio/video directly between browsers.
- Video is not uploaded, recorded, or stored by CamLink.

## Requirements
- Node.js 20+
- A Supabase project with Realtime enabled
- HTTPS (provided by Vercel) for camera/microphone permissions

## Configure locally
1. Copy `.env.example` to `.env.local`.
2. Set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` using the project's public URL and publishable (or legacy anon) key.
3. Run:
   ```sh
   npm install
   npm run dev
   ```

## Deploy to Vercel
Import this GitHub repository as a Vite project, set the two environment variables above for Production, Preview and Development, then deploy. Vercel serves the static app over HTTPS. Supabase Realtime is the persistent signalling service; do not deploy an in-memory WebSocket server as a Vercel Function.

## Security and limitations
- The invite URL contains a high-entropy room identifier and bearer key. Treat it like a password.
- The camera owner must approve every viewer before sending media.
- The current MVP is intended for one viewer per session.
- Public Realtime channels are discoverable only to someone who knows the random invite topic; the app also checks the invite key in each signal. This is link-based access, not account authentication. Add private-channel authorization / stronger server-side session controls before offering it as a high-risk security product.
- STUN is configured. Some networks require a TURN relay service; configure a trusted TURN provider for best cross-network reliability.
- Browser camera and microphone permissions are always required.
- Do not use this app to monitor anyone without their knowledge and consent.
