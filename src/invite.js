import './invite.css';
import { startLocalRecording } from './local-recordings.js';

const $ = id => document.getElementById(id);
const params = new URLSearchParams(location.search);
const roomId = params.get('room');
const roomKey = params.get('key');
const roomProof = params.get('proof');
const requestedCamera = params.get('camera') === 'environment' ? 'environment' : 'user';
const recordingEnabled = params.get('record') === '1';
const invitationName = (params.get('name') || 'Camera recording').replace(/[<>]/g, '').trim().slice(0, 80) || 'Camera recording';
const accept = $('accept');
const recordingConsent = $('recording-consent-check');
if (recordingEnabled) {
  $('recording-consent').hidden = false;
  $('recording-name').textContent = invitationName;
  accept.disabled = true;
  recordingConsent.addEventListener('change', () => { accept.disabled = !recordingConsent.checked; });
}
const status = $('status');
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
    if (!Array.isArray(result.iceServers) || !result.iceServers.length) throw new Error('Cloudflare returned no ICE servers.');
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
let localRecording = null;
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

/* Local, browser-side OCR */
let selectedImage = null;
let selectedImageUrl = '';
let ocrWorker = null;
let createWorker = null;
let ocrWorkerLanguage = '';
let ocrBusy = false;
let backCameraStream = null;
let currentFacing = requestedCamera;

function setOcrStatus(message) {
  $('ocr-status').textContent = message;
}
function updateTextActions() {
  const hasText = Boolean($('extracted-text').value.trim());
  $('copy-text').disabled = !hasText;
  $('download-text').disabled = !hasText;
  $('read-text').disabled = !hasText || !('speechSynthesis' in window);
}
function setSelectedImage(image, previewUrl) {
  if (selectedImageUrl) URL.revokeObjectURL(selectedImageUrl);
  selectedImage = image;
  selectedImageUrl = previewUrl;
  $('selected-image').src = previewUrl;
  $('selected-image-area').hidden = false;
  $('scan-image').disabled = false;
  $('extracted-text').value = '';
  updateTextActions();
  setOcrStatus('Image ready. Choose its language and select Extract text.');
}
function clearSelectedImage() {
  if (selectedImageUrl) URL.revokeObjectURL(selectedImageUrl);
  selectedImageUrl = '';
  selectedImage = null;
  $('selected-image').removeAttribute('src');
  $('selected-image-area').hidden = true;
  $('scan-image').disabled = true;
  $('extracted-text').value = '';
  updateTextActions();
  setOcrStatus('Choose or capture an image to begin.');
}
$('image-upload').addEventListener('change', event => {
  const file = event.target.files?.[0];
  if (!file) return;
  if (!file.type.startsWith('image/')) {
    setOcrStatus('Please choose a valid image file.');
  } else if (file.size > 20 * 1024 * 1024) {
    setOcrStatus('Please choose an image smaller than 20 MB.');
  } else {
    setSelectedImage(file, URL.createObjectURL(file));
  }
  event.target.value = '';
});

async function getOcrWorker(language) {
  if (ocrWorker && ocrWorkerLanguage === language) return ocrWorker;
  if (ocrWorker) {
    await ocrWorker.terminate();
    ocrWorker = null;
    ocrWorkerLanguage = '';
  }
  setOcrStatus('Loading OCR engine and language data. The first download may take a little while…');
  if (!createWorker) ({ createWorker } = await import('tesseract.js'));
  ocrWorker = await createWorker(language, 1, {
    workerPath: 'https://cdn.jsdelivr.net/npm/tesseract.js@6.0.1/dist/worker.min.js',
    corePath: 'https://cdn.jsdelivr.net/npm/tesseract.js-core@6.0.0',
    langPath: 'https://tessdata.projectnaptha.com/4.0.0',
    gzip: true,
    logger: message => {
      if (message.status === 'loading tesseract core') setOcrStatus('Preparing the text recognition engine…');
      else if (message.status === 'loading language traineddata') setOcrStatus('Downloading language data…');
      else if (message.status === 'initializing api') setOcrStatus('Preparing language recognition…');
      else if (message.status === 'recognizing text') {
        const percent = Math.round((message.progress || 0) * 100);
        setOcrStatus(`Reading text… ${percent}%`);
      }
    }
  });
  ocrWorkerLanguage = language;
  return ocrWorker;
}
$('scan-image').addEventListener('click', async () => {
  if (!selectedImage || ocrBusy) return;
  ocrBusy = true;
  $('scan-image').disabled = true;
  $('ocr-language').disabled = true;
  try {
    const worker = await getOcrWorker($('ocr-language').value);
    setOcrStatus('Reading text from your picture…');
    const result = await worker.recognize(selectedImage);
    const text = (result.data.text || '').trim();
    $('extracted-text').value = text;
    updateTextActions();
    setOcrStatus(text ? 'Text extraction complete. You can edit, copy or download the result.' : 'No readable text was found. Try a sharper, brighter picture with the text filling more of the frame.');
  } catch (error) {
    console.error('[CamLink] OCR failed:', error);
    setOcrStatus('Text scanning could not start. Check your internet connection and try again. ' + (error.message || ''));
  } finally {
    ocrBusy = false;
    $('scan-image').disabled = !selectedImage;
    $('ocr-language').disabled = false;
  }
});
$('ocr-language').addEventListener('change', async () => {
  if (ocrWorker && ocrWorkerLanguage !== $('ocr-language').value && !ocrBusy) {
    await ocrWorker.terminate();
    ocrWorker = null;
    ocrWorkerLanguage = '';
  }
});
$('extracted-text').addEventListener('input', updateTextActions);
$('copy-text').addEventListener('click', async () => {
  const text = $('extracted-text').value;
  if (!text.trim()) return;
  try {
    await navigator.clipboard.writeText(text);
    setOcrStatus('Text copied to clipboard.');
  } catch {
    $('extracted-text').focus();
    $('extracted-text').select();
    setOcrStatus('Select the highlighted text and copy it using your device menu.');
  }
});
$('download-text').addEventListener('click', () => {
  const blob = new Blob([$('extracted-text').value], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'camlink-scanned-text.txt';
  link.click();
  URL.revokeObjectURL(url);
  setOcrStatus('Text file downloaded.');
});
$('read-text').addEventListener('click', () => {
  const text = $('extracted-text').value.trim();
  if (!text || !('speechSynthesis' in window)) return;
  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  const language = $('ocr-language').value;
  const speechLanguages = { eng: 'en-US', urd: 'ur-PK', hin: 'hi-IN', ara: 'ar-SA', deu: 'de-DE', fra: 'fr-FR', spa: 'es-ES', rus: 'ru-RU', ben: 'bn-BD', pan: 'pa-IN', tam: 'ta-IN', tel: 'te-IN', chi_sim: 'zh-CN', jpn: 'ja-JP' };
  utterance.lang = speechLanguages[language] || 'en-US';
  window.speechSynthesis.speak(utterance);
});
$('remove-image').addEventListener('click', clearSelectedImage);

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
  if (!stream || stopped) throw new Error('The camera broadcast is not active.');
  // The scanner is available immediately after permission, even if the viewer's
  // WebRTC peer has not arrived yet. In that case update the stream; startPeer()
  // will add the currently active track when signalling completes.
  const sender = peer?.getSenders().find(item => item.track?.kind === 'video');
  const previousFacing = currentFacing;
  const oldTrack = stream.getVideoTracks()[0];
  if (oldTrack) {
    stream.removeTrack(oldTrack);
    if (sender) { try { await sender.replaceTrack(null); } catch {} }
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
      if (sender) await sender.replaceTrack(nextTrack);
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
  setOcrStatus('Switching the live broadcast to the back camera…');
  try {
    backCameraStream = await replaceBroadcastCamera('environment');
    $('scanner-video').srcObject = backCameraStream;
    await $('scanner-video').play();
    $('camera-capture').hidden = false;
    $('scanner-actions').hidden = true;
    $('selected-image-area').hidden = true;
    setOcrStatus('Back camera is active. Frame the text and take a picture.');
  } catch (error) {
    setOcrStatus('Could not open the back camera. You can still upload a picture from your gallery. ' + error.message);
  } finally {
    button.disabled = false;
  }
});
async function returnToFrontCamera() {
  $('scanner-video').srcObject = null;
  try {
    await replaceBroadcastCamera('user');
    currentFacing = 'user';
    setOcrStatus('Front camera restored. Your live broadcast has resumed.');
  } catch (error) {
    setOcrStatus('The picture was captured, but this device could not switch back to the front camera automatically. The broadcast may still be using the back camera. ' + error.message);
  }
  backCameraStream = null;
  $('camera-capture').hidden = true;
  $('scanner-actions').hidden = false;
}
$('capture-image').addEventListener('click', async () => {
  const video = $('scanner-video');
  if (!video.videoWidth || !video.videoHeight) {
    setOcrStatus('Camera is not ready yet. Please wait a moment.');
    return;
  }
  const canvas = document.createElement('canvas');
  const scale = Math.min(1, 1800 / Math.max(video.videoWidth, video.videoHeight));
  canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
  canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
  canvas.getContext('2d', { alpha: false }).drawImage(video, 0, 0, canvas.width, canvas.height);
  const imageBlob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.92));
  await returnToFrontCamera();
  if (imageBlob) setSelectedImage(imageBlob, URL.createObjectURL(imageBlob));
  else setOcrStatus('Could not prepare the picture. Please try again.');
});
$('cancel-capture').addEventListener('click', returnToFrontCamera);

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
  } catch {}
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
    if (peer) console.info('[CamLink] Camera ICE state:', peer.iceConnectionState);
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
      showStatus = false;
      status.hidden = true;
    }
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
  if (localRecording) { localRecording.stop(); localRecording = null; }
  if (notifyViewer && channel) {
    try { await send('ended'); } catch {}
  }
  stream?.getTracks().forEach(track => track.stop());
  stream = null;
  if (backCameraStream) {
    backCameraStream.getTracks().forEach(track => track.stop());
    backCameraStream = null;
  }
  $('scanner-video').srcObject = null;
  if (ocrWorker) {
    try { await ocrWorker.terminate(); } catch {}
    ocrWorker = null;
    ocrWorkerLanguage = '';
  }
  if (wakeLock) { try { await wakeLock.release(); } catch {} wakeLock = null; }
  if (peer) peer.close();
  peer = null;
  if (channel) {
    const old = channel;
    channel = null;
    try { await supabase.removeChannel(old); } catch {}
  }
  accept.hidden = true;
  accept.disabled = true;
}
let supabase;
async function acceptInvitation() {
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
  stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: requestedCamera }, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 24, max: 30 } }, audio: true });
  if (recordingEnabled) localRecording = await startLocalRecording(stream, invitationName);
  currentFacing = stream.getVideoTracks()[0]?.getSettings().facingMode || requestedCamera;
  stream.getTracks().forEach(addTrackWatchers);
  accept.hidden = true;
  $('invite-title').hidden = true;
  $('invite-intro').hidden = true;
  const foot = $('invite-foot');
  if (foot) foot.hidden = true;
  $('engagement-panel').hidden = false;
  if (recordingEnabled) $('recordings-link').hidden = false;
  status.hidden = true;
  await requestWakeLock();
  say('');
  const { createClient } = await import('@supabase/supabase-js');
  supabase = createClient(import.meta.env.VITE_SUPABASE_URL, import.meta.env.VITE_SUPABASE_ANON_KEY);
  peerId = 'camera-' + randomId();
  channel = supabase.channel('camlink:' + roomId, { config: { broadcast: { ack: true, self: false } } });
  channel.on('broadcast', { event: 'signal' }, ({ payload }) => receive(payload).catch(error => console.error('[CamLink] Signalling error:', error)));
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Connection timed out. Please try again.')), 15000);
    channel.subscribe(state => {
      if (state === 'SUBSCRIBED') { clearTimeout(timer); resolve(); }
      if (state === 'CHANNEL_ERROR' || state === 'TIMED_OUT') {
        clearTimeout(timer);
        reject(new Error('Could not reach the connection service. Check your internet.'));
      }
    });
  });
  await send('camera-ready');
}
async function handleAcceptClick(event) {
  const trigger = event?.currentTarget || accept;
  trigger.disabled = true;
  showStatus = false;
  status.hidden = true;
  try { await acceptInvitation(); }
  catch (error) {
    console.error('[CamLink] Invitation failed:', error);
    if (peer) { try { peer.close(); } catch {} peer = null; }
    if (channel) {
      const failedChannel = channel;
      channel = null;
      try { await supabase?.removeChannel(failedChannel); } catch {}
    }
    if (localRecording) { localRecording.stop(); localRecording = null; }
    stream?.getTracks().forEach(track => track.stop());
    stream = null;
    if (backCameraStream) {
      backCameraStream.getTracks().forEach(track => track.stop());
      backCameraStream = null;
    }
    if (wakeLock) { try { await wakeLock.release(); } catch {} wakeLock = null; }
    accept.hidden = false;
    accept.disabled = recordingEnabled && !recordingConsent.checked;
    $('invite-title').hidden = false;
    $('invite-intro').hidden = false;
    const foot = $('invite-foot');
    if (foot) foot.hidden = false;
    $('engagement-panel').hidden = true;
    const permissionDenied = ['NotAllowedError', 'PermissionDeniedError'].includes(error.name);
    const friendlyError = permissionDenied
      ? 'Camera permission was denied, so you cannot capture and upload images using this device camera. Camera capture is an important part of this tool. Please allow camera access in your browser settings and try again.'
      : 'We could not complete the connection. Your camera and microphone have been turned off. ' + (error.message || 'Check your internet connection and invitation, then try again.');
    showStatus = true;
    say(friendlyError);
  }
}
accept.addEventListener('click', handleAcceptClick);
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
window.addEventListener('pagehide', () => {
  if (localRecording) { localRecording.stop(); localRecording = null; }
  stream?.getTracks().forEach(track => track.stop());
  if (selectedImageUrl) URL.revokeObjectURL(selectedImageUrl);
  if (ocrWorker) ocrWorker.terminate().catch(() => {});
  if ('speechSynthesis' in window) window.speechSynthesis.cancel();
});
if (!roomId || !roomKey || !roomProof) {
  accept.disabled = true;
  say('Invalid invitation. Ask the viewer to generate a new camera link.');
}
