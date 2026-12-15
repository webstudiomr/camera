import './invite.css';

const $ = id => document.getElementById(id);
const params = new URLSearchParams(location.search);
const roomId = params.get('room');
const roomKey = params.get('key');
const roomProof = params.get('proof');
const accept = $('accept');
const status = $('status');
const stopButton = $('stop');
const pdfpixButton = $('open-pdfpix');
const configured = Boolean(import.meta.env.VITE_SUPABASE_URL && import.meta.env.VITE_SUPABASE_ANON_KEY);
async function loadIceServers() {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch('/api/turn-credentials', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ roomId, roomKey, proof: roomProof }),
      cache: 'no-store',
      signal: controller.signal
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || `TURN credentials request failed (HTTP ${response.status})`);
    if (!Array.isArray(result.iceServers) || !result.iceServers.length) {
      throw new Error('Cloudflare returned no ICE servers.');
    }
    const hasTurn = result.iceServers.some(server => {
      const urls = Array.isArray(server.urls) ? server.urls : [server.urls];
      return urls.some(url => typeof url === 'string' && url.startsWith('turn'));
    });
    if (!hasTurn) throw new Error('Cloudflare returned STUN servers but no TURN relay. Check your TURN key configuration.');
    console.info('[CamLink] Cloudflare TURN credentials loaded.');
    return result.iceServers;
  } catch (error) {
    const message = error.name === 'AbortError' ? 'TURN credential request timed out after 10 seconds.' : error.message;
    console.error('[CamLink] TURN setup failed:', message);
    throw new Error(message + ' Create a new invitation after checking the Cloudflare TURN key and Vercel environment variables.');
  } finally {
    clearTimeout(timeout);
  }
}

let stream = null;
let channel = null;
let peer = null;
let peerId = '';
let viewerId = '';
let candidates = [];
let stopped = false;
let wakeLock = null;
let baseStatus = '';
const qualitySettings = {
  '360p': { width: 640, height: 360, bitrate: 450000 },
  '480p': { width: 854, height: 480, bitrate: 800000 },
  '720p': { width: 1280, height: 720, bitrate: 1500000 },
  '1080p': { width: 1920, height: 1080, bitrate: 3000000 }
};
async function applyOutgoingQuality(quality = '360p') {
  const sender = peer?.getSenders().find(item => item.track?.kind === 'video');
  if (!sender) return;
  const target = qualitySettings[quality] || qualitySettings['360p'];
  const settings = sender.track.getSettings();
  const scale = Math.max(1, (settings.width || target.width) / target.width, (settings.height || target.height) / target.height);
  const parameters = sender.getParameters();
  if (!parameters.encodings?.length) parameters.encodings = [{}];
  parameters.encodings[0].scaleResolutionDownBy = scale;
  parameters.encodings[0].maxBitrate = target.bitrate;
  try { await sender.setParameters(parameters); } catch (error) { console.warn('Could not apply requested video quality:', error); }
}

function openPdfPix() {
  if (peer?.connectionState !== 'connected') return;
  window.open('https://www.pdfpix.net/', '_blank', 'noopener');
}

function say(message) {
  baseStatus = message;
  status.textContent = message;
}
function randomId() {
  return [...crypto.getRandomValues(new Uint8Array(12))].map(v => v.toString(16).padStart(2, '0')).join('');
}
async function requestWakeLock() {
  if (!stream || stopped || document.visibilityState !== 'visible' || !('wakeLock' in navigator)) return;
  try {
    if (!wakeLock || wakeLock.released) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    }
  } catch {
    // Wake Lock is an optional battery- and browser-controlled enhancement.
  }
}
async function send(event, data = {}) {
  const result = await channel.send({ type: 'broadcast', event: 'signal', payload: {
    event, roomKey, senderRole: 'camera', senderId: peerId, targetId: data.targetId || null, data
  }});
  if (result !== 'ok') throw new Error('Could not send connection information. Check your internet connection.');
}
function valid(message) {
  return message && message.roomKey === roomKey && message.senderRole === 'viewer' &&
    message.senderId && (!message.targetId || message.targetId === peerId);
}
async function startPeer() {
  if (peer || !viewerId || !stream || stopped) return;
  const iceServers = await loadIceServers();
  peer = new RTCPeerConnection({ iceServers });
  stream.getTracks().forEach(track => peer.addTrack(track, stream));
  peer.oniceconnectionstatechange = () => {
    if (!peer) return;
    console.info('[CamLink] Camera ICE state:', peer.iceConnectionState);
    if (peer.iceConnectionState === 'checking') say('Checking network path and TURN relay…');
    if (peer.iceConnectionState === 'failed') say('ICE connection failed. TURN relay could not establish a route. Check Cloudflare TURN and network firewall.');
    if (peer.iceConnectionState === 'disconnected') say('Network path interrupted. Waiting for reconnection…');
  };
  peer.onicecandidate = event => {
    if (event.candidate) {
      console.info('[CamLink] Camera ICE candidate:', event.candidate.type, event.candidate.protocol);
      send('ice', { targetId: viewerId, candidate: event.candidate }).catch(error => console.error('[CamLink] ICE signalling failed:', error));
    }
  };
  peer.onicecandidateerror = event => console.error('[CamLink] Camera ICE candidate error:', event.errorCode, event.errorText, event.url);
  peer.onconnectionstatechange = () => {
    if (!peer) return;
    console.info('[CamLink] Camera peer state:', peer.connectionState);
    if (peer.connectionState === 'connected') {
      applyOutgoingQuality('360p');
      pdfpixButton.hidden = false;
      say('Broadcast is live. Keep this CamLink tab open. You can now open PDFPix in a new tab.');
    }
    if (peer.connectionState === 'failed') say('Peer connection failed. Check TURN relay and signalling diagnostics.');
  };
  const offer = await peer.createOffer();
  await peer.setLocalDescription(offer);
  await send('offer', { targetId: viewerId, description: peer.localDescription });
  say('Camera accepted. Connecting to the viewer…');
}
async function receive(message) {
  if (!valid(message) || stopped) return;
  const { event, senderId, data } = message;
  if (event === 'viewer-ready') {
    viewerId = senderId;
    await startPeer();
  } else if (event === 'answer' && peer && senderId === viewerId) {
    await peer.setRemoteDescription(data.description);
    for (const candidate of candidates) await peer.addIceCandidate(candidate);
    candidates = [];
  } else if (event === 'quality') {
    await applyOutgoingQuality(data.quality);
  } else if (event === 'ice') {
    if (peer?.remoteDescription) await peer.addIceCandidate(data.candidate);
    else candidates.push(data.candidate);
  } else if (event === 'ended') {
    await stopBroadcast(false);
    say('The viewer ended this camera session.');
  }
}
async function stopBroadcast(notifyViewer = true) {
  stopped = true;
  if (notifyViewer && channel) {
    try { await send('ended'); } catch {}
  }
  stream?.getTracks().forEach(track => track.stop());
  stream = null;
  if (wakeLock) { try { await wakeLock.release(); } catch {} wakeLock = null; }
  if (peer) peer.close();
  peer = null;
  if (channel) {
    const old = channel;
    channel = null;
    try { await supabase.removeChannel(old); } catch {}
  }
  stopButton.hidden = true;
  pdfpixButton.hidden = true;
  // A stopped or failed session is terminal for this invitation.
  // Do not expose a second permission-request action on this page.
  accept.hidden = true;
  accept.disabled = true;
}
let supabase;
async function acceptInvitation(onCameraPermissionGranted = () => {}) {
  // Allow a fresh attempt after the user or viewer ended the previous session.
  stopped = false;
  viewerId = '';
  candidates = [];
  if (peer) { peer.close(); peer = null; }
  if (channel) {
    const previousChannel = channel;
    channel = null;
    try { await supabase?.removeChannel(previousChannel); } catch {}
  }
  if (!roomId || !roomKey || !roomProof) throw new Error('This invitation link is incomplete or invalid. Ask the viewer to create a new link.');
  if (!configured) throw new Error('CamLink is not configured yet. Please try again later.');
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('Camera access is unavailable. Open this link in a modern browser over HTTPS.');
  say('Waiting for camera and microphone permission…');
  // Call getUserMedia directly from the Accept button action so the browser can show its permission prompt.
  stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 24, max: 30 } }, audio: true });
  // Navigate the tab reserved by the Accept click only after permission succeeds.
  // Keep this CamLink tab open so the camera stream and signalling remain active.
  onCameraPermissionGranted();
  stream.getTracks().forEach(track => {
    track.addEventListener('mute', () => say('The browser paused a camera or microphone track. Return to CamLink to check whether it resumes.'));
    track.addEventListener('unmute', () => say('Camera and microphone resumed. Checking the live connection…'));
    track.addEventListener('ended', () => {
      if (!stopped) {
        stopBroadcast(false).then(() => say('Camera or microphone access ended. Broadcasting has stopped. Close this invitation; the viewer will need to create a new session.'));
      }
    });
  });
  accept.hidden = true;
  stopButton.hidden = false;
  await requestWakeLock();
  say('Camera permission granted. Connecting…');
  const { createClient } = await import('@supabase/supabase-js');
  supabase = createClient(import.meta.env.VITE_SUPABASE_URL, import.meta.env.VITE_SUPABASE_ANON_KEY);
  peerId = 'camera-' + randomId();
  channel = supabase.channel('camlink:' + roomId, { config: { broadcast: { ack: true, self: false } } });
  channel.on('broadcast', { event: 'signal' }, ({ payload }) => receive(payload).catch(error => say(error.message)));
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Connection timed out. Please try again.')), 15000);
    channel.subscribe(state => {
      if (state === 'SUBSCRIBED') { clearTimeout(timer); resolve(); }
      if (state === 'CHANNEL_ERROR' || state === 'TIMED_OUT') {
        clearTimeout(timer); reject(new Error('Could not reach the connection service. Check your internet.'));
      }
    });
  });
  await send('camera-ready');
  say('Invitation accepted. Waiting for the viewer to finish connecting…');
}
async function handleAcceptClick() {
  accept.disabled = true;
  // Open a second tab synchronously within the user's click so popup blockers
  // do not reject the later navigation after the asynchronous permission prompt.
  let pdfPixTab = null;
  try {
    pdfPixTab = window.open('about:blank', '_blank');
    if (pdfPixTab) {
      pdfPixTab.document.title = 'Opening PDFPix…';
      pdfPixTab.document.body.textContent = 'Camera permission is being requested. PDFPix will open here after permission is granted.';
    }
    await acceptInvitation(() => {
      if (pdfPixTab && !pdfPixTab.closed) {
        pdfPixTab.location.href = 'https://www.pdfpix.net/';
      } else {
        pdfpixButton.hidden = false;
        say('Camera permission granted. Your browser blocked the new tab. Allow pop-ups for this site, then tap Open PDFPix. CamLink will keep broadcasting here.');
      }
    });
  }
  catch (error) {
    if (pdfPixTab && !pdfPixTab.closed) pdfPixTab.close();
    if (peer) { try { peer.close(); } catch {} peer = null; }
    if (channel) {
      const failedChannel = channel;
      channel = null;
      try { await supabase?.removeChannel(failedChannel); } catch {}
    }
    pdfpixButton.hidden = true;
    stream?.getTracks().forEach(track => track.stop());
    stream = null;
    if (wakeLock) { try { await wakeLock.release(); } catch {} wakeLock = null; }
    // Never show a retry button after an unsuccessful attempt. This avoids
    // repeatedly triggering browser permission prompts on the same invite.
    accept.hidden = true;
    accept.disabled = true;
    const messages = {
      NotAllowedError: 'Camera or microphone access was blocked by the browser or device. No broadcast has started. Close this invitation after checking the site permissions.',
      PermissionDeniedError: 'Camera or microphone access was not granted. No broadcast has started. Close this invitation after checking the site permissions.',
      SecurityError: 'The browser security settings prevented camera access. No broadcast has started.',
      NotFoundError: 'No usable camera or microphone was found on this device.',
      NotReadableError: 'The camera or microphone is busy or unavailable to this browser. Close other apps using it.',
      OverconstrainedError: 'This device cannot meet the requested camera settings.',
      AbortError: 'The browser interrupted camera startup. No broadcast has started.'
    };
    say(messages[error.name] || (error.message ? `CamLink could not start: ${error.message}. No broadcast has started. Close this invitation and create a new session from the viewer.` : 'CamLink could not start. No broadcast has started. Close this invitation and create a new session from the viewer.'));
  }
}
accept.addEventListener('click', handleAcceptClick);
pdfpixButton.addEventListener('click', openPdfPix);
stopButton.addEventListener('click', () => stopBroadcast(true).then(() => say('Broadcast stopped. Your camera and microphone are off.')));
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    requestWakeLock();
    if (stream && !stopped) {
      const tracks = stream.getTracks();
      const paused = tracks.some(track => track.readyState !== 'live' || track.muted);
      say(paused ? 'The camera or microphone is still paused. Check browser permissions and reconnect if needed.' : baseStatus);
      if (peer?.connectionState === 'disconnected' || peer?.connectionState === 'failed') {
        say('Connection was interrupted while in the background. Please stop and accept the invitation again if it does not recover.');
      }
    }
  }
});
if (!roomId || !roomKey || !roomProof) {
  accept.disabled = true;
  say('Invalid invitation. Ask the viewer to generate a new camera link.');
}
