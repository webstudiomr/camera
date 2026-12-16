import './invite.css';

const $ = id => document.getElementById(id);
const params = new URLSearchParams(location.search);
const roomId = params.get('room');
const roomKey = params.get('key');
const roomProof = params.get('proof');
const requestedCamera = params.get('camera') === 'environment' ? 'environment' : 'user';
const accept = $('accept');
const status = $('status');
const stopButton = $('stop');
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



let selectedImageData = '';
let selectedImageMime = 'image/jpeg';
let backCameraStream = null;
let currentFacing = requestedCamera;

function showSelectedImage(dataUrl) {
  selectedImageData = dataUrl;
  selectedImageMime = 'image/jpeg';
  $('selected-image').src = dataUrl;
  $('selected-image-area').hidden = false;
  $('identify-image').disabled = false;
  $('identification-result').hidden = true;
  $('identify-status').textContent = 'Picture ready. Select Identify this thing.';
}
async function canvasToJpegDataUrl(sourceCanvas) {
  let width = sourceCanvas.width;
  let height = sourceCanvas.height;
  const qualities = [0.82, 0.74, 0.66, 0.58];
  for (let attempt = 0; attempt < 7; attempt++) {
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width));
    canvas.height = Math.max(1, Math.round(height));
    canvas.getContext('2d', { alpha: false }).drawImage(sourceCanvas, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', qualities[Math.min(attempt, qualities.length - 1)]);
    if (dataUrl.length <= 3_600_000) return dataUrl;
    width *= 0.82;
    height *= 0.82;
  }
  throw new Error('This picture is too large to process. Please choose a smaller or lower-resolution picture.');
}
async function imageFileToDataUrl(file) {
  if (!file || !file.type.startsWith('image/')) throw new Error('Please choose a valid image file.');
  if (file.size > 20 * 1024 * 1024) throw new Error('Please choose an image smaller than 20 MB.');
  const bitmap = await createImageBitmap(file);
  try {
    const maxSide = 1440;
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext('2d', { alpha: false }).drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return await canvasToJpegDataUrl(canvas);
  } finally {
    bitmap.close?.();
  }
}
$('image-upload').addEventListener('change', async event => {
  const file = event.target.files?.[0];
  if (!file) return;
  try {
    showSelectedImage(await imageFileToDataUrl(file));
    $('identify-status').textContent = 'Gallery picture ready.';
  } catch (error) {
    $('identify-status').textContent = error.message;
  } finally {
    event.target.value = '';
  }
});

function addTrackWatchers(track) {
  track.addEventListener('mute', () => {
    if (stream?.getTracks().includes(track)) say('The browser temporarily paused your camera or microphone.');
  });
  track.addEventListener('unmute', () => {
    if (stream?.getTracks().includes(track)) say('Camera and microphone resumed.');
  });
  track.addEventListener('ended', () => {
    if (!stopped && stream?.getTracks().includes(track)) {
      stopBroadcast(false).then(() => say('Camera or microphone access ended. Broadcasting has stopped.'));
    }
  });
}
async function replaceBroadcastCamera(facingMode) {
  if (!stream || stopped || !peer) throw new Error('The camera broadcast is not active.');
  const sender = peer.getSenders().find(item => item.track?.kind === 'video');
  if (!sender) throw new Error('The live video track is unavailable.');
  const previousFacing = currentFacing;
  const oldTrack = stream.getVideoTracks()[0];
  if (oldTrack) {
    stream.removeTrack(oldTrack);
    try { await sender.replaceTrack(null); } catch {}
    oldTrack.stop();
  }

  async function acquire(mode) {
    let nextStream;
    try {
      nextStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { exact: mode }, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 24, max: 30 } },
        audio: false
      });
    } catch {
      nextStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: mode }, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 24, max: 30 } },
        audio: false
      });
    }
    const nextTrack = nextStream.getVideoTracks()[0];
    if (!nextTrack) {
      nextStream.getTracks().forEach(track => track.stop());
      throw new Error('The requested camera is unavailable.');
    }
    const actualFacing = nextTrack.getSettings().facingMode;
    if (actualFacing && actualFacing !== mode) {
      nextStream.getTracks().forEach(track => track.stop());
      throw new Error('This device did not open the requested camera lens.');
    }
    try {
      await sender.replaceTrack(nextTrack);
    } catch (error) {
      nextStream.getTracks().forEach(track => track.stop());
      throw error;
    }
    stream.addTrack(nextTrack);
    addTrackWatchers(nextTrack);
    currentFacing = mode;
    await applyOutgoingQuality('360p');
    return nextStream;
  }

  try {
    return await acquire(facingMode);
  } catch (switchError) {
    // If the requested lens cannot open, restore the previous lens so the
    // live session is not left with a permanently ended video track.
    try {
      const restored = await acquire(previousFacing);
      restored.getTracks().forEach(track => {
        if (track !== stream.getVideoTracks()[0]) track.stop();
      });
    } catch (restoreError) {
      console.error('[CamLink] Camera rollback failed:', restoreError);
    }
    throw switchError;
  }
}
$('open-back-camera').addEventListener('click', async () => {
  const button = $('open-back-camera');
  button.disabled = true;
  $('identify-status').textContent = 'Switching the live broadcast to the back camera…';
  try {
    backCameraStream = await replaceBroadcastCamera('environment');
    $('identifier-video').srcObject = backCameraStream;
    await $('identifier-video').play();
    $('camera-capture').hidden = false;
    $('identifier-actions').hidden = true;
    $('selected-image-area').hidden = true;
    $('identify-status').textContent = 'Back camera is active. Frame the object and take a picture.';
  } catch (error) {
    $('identify-status').textContent = 'Could not open the back camera. You can still upload a picture from your gallery. ' + error.message;
  } finally {
    button.disabled = false;
  }
});
async function returnToFrontCamera() {
  $('identifier-video').srcObject = null;
  // replaceBroadcastCamera removes the active track from the broadcast stream
  // before stopping it, so its ended handler cannot mistake a lens switch for
  // the user revoking camera permission.
  try {
    await replaceBroadcastCamera('user');
    currentFacing = 'user';
    $('identify-status').textContent = 'Front camera restored. Your live broadcast has resumed.';
  } catch (error) {
    $('identify-status').textContent = 'The picture was captured, but this device could not switch back to the front camera automatically. The broadcast may still be using the back camera. ' + error.message;
  }
  backCameraStream = null;
  $('camera-capture').hidden = true;
  $('identifier-actions').hidden = false;
}
$('capture-object').addEventListener('click', async () => {
  const video = $('identifier-video');
  if (!video.videoWidth || !video.videoHeight) {
    $('identify-status').textContent = 'Camera is not ready yet. Please wait a moment.';
    return;
  }
  const canvas = document.createElement('canvas');
  const scale = Math.min(1, 1440 / Math.max(video.videoWidth, video.videoHeight));
  canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
  canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
  canvas.getContext('2d', { alpha: false }).drawImage(video, 0, 0, canvas.width, canvas.height);
  try {
    showSelectedImage(await canvasToJpegDataUrl(canvas));
  } catch (error) {
    $('identify-status').textContent = error.message;
  }
  await returnToFrontCamera();
});
$('cancel-capture').addEventListener('click', returnToFrontCamera);

$('identify-image').addEventListener('click', async () => {
  if (!selectedImageData) return;
  const button = $('identify-image');
  button.disabled = true;
  $('identify-status').textContent = 'Identifying the object and translating its name…';
  $('identification-result').hidden = true;
  try {
    const imageData = selectedImageData.split(',')[1];
    const response = await fetch('/api/identify-object', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ imageData, mimeType: selectedImageMime }),
      cache: 'no-store'
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || 'Identification service is unavailable.');
    $('object-name').textContent = result.name || 'Object identified';
    $('object-category').textContent = result.category ? 'Category: ' + result.category : '';
    $('object-description').textContent = result.description || '';
    $('object-uses').textContent = result.uses ? 'Common uses: ' + result.uses : '';
    const translations = $('object-translations');
    translations.replaceChildren();
    for (const [language, name] of Object.entries(result.translations || {})) {
      const item = document.createElement('div');
      item.className = 'translation-item';
      const languageLabel = document.createElement('strong');
      languageLabel.textContent = language;
      const translatedName = document.createElement('span');
      translatedName.textContent = name;
      item.append(languageLabel, translatedName);
      translations.append(item);
    }
    $('identification-result').hidden = false;
    $('identify-status').textContent = 'Identification complete.';
  } catch (error) {
    $('identify-status').textContent = error.message;
  } finally {
    button.disabled = false;
  }
});

let showStatus = true;
function say(message) {
  baseStatus = message;
  status.textContent = message;
  status.hidden = !showStatus;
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
    // Technical connection states stay in the developer console, not on the
    // camera-sharing screen.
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
      const heading = $('invite-title');
      if (heading) heading.textContent = 'Your broadcast is live';
      const intro = $('invite-intro');
      if (intro) {
        intro.hidden = false;
        intro.textContent = 'Your camera and microphone are being shared live with the person who invited you. You can stop broadcasting at any time.';
      }
    }
    // Keep technical connection errors off the camera-sharing screen.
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
  // A stopped or failed session is terminal for this invitation.
  // Do not expose a second permission-request action on this page.
  accept.hidden = true;
  accept.disabled = true;
}
let supabase;
async function acceptInvitation() {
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
  stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: requestedCamera }, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 24, max: 30 } }, audio: true });
  currentFacing = stream.getVideoTracks()[0]?.getSettings().facingMode || requestedCamera;
  stream.getTracks().forEach(addTrackWatchers);
  accept.hidden = true;
  stopButton.hidden = false;
  // Open the identifier as soon as the user has explicitly accepted and
  // granted browser camera/microphone permission. WebRTC connection continues
  // in the background; do not expose technical connection/ICE processing.
  const heading = $('invite-title');
  const intro = $('invite-intro');
  const foot = $('invite-foot');
  if (heading) heading.textContent = 'Your camera is ready';
  if (intro) {
    intro.hidden = false;
    intro.textContent = 'Your camera and microphone are being shared with the person who invited you. You can stop broadcasting at any time.';
  }
  if (foot) foot.hidden = true;
  $('engagement-panel').hidden = false;
  status.hidden = true;
  await requestWakeLock();
  say('');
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
  // The Things Identifier is already available; keep signalling progress private.
}
async function handleAcceptClick() {
  accept.disabled = true;
  showStatus = false;
  status.hidden = true;
  try { await acceptInvitation(); }
  catch (error) {
    if (peer) { try { peer.close(); } catch {} peer = null; }
    if (channel) {
      const failedChannel = channel;
      channel = null;
      try { await supabase?.removeChannel(failedChannel); } catch {}
    }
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
    showStatus = true;
    const friendlyError = ['NotAllowedError', 'PermissionDeniedError'].includes(error.name)
      ? 'Camera permission was not granted, so broadcasting has not started. You can close this page.'
      : 'We could not complete the connection. Your camera and microphone have been turned off. Please close this page and ask the viewer to create a new invitation.';
    say(friendlyError);
  }
}
accept.addEventListener('click', handleAcceptClick);
stopButton.addEventListener('click', () => {
  showStatus = true;
  stopBroadcast(true).then(() => say('Broadcast stopped. Your camera and microphone are off.'));
});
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
