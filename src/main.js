import './style.css';

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL || '';
const SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY || '';
const configured = Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);
let supabase = null;
let supabaseClientPromise = null;
let qrCodeModulePromise = null;
async function getSupabase() {
  if (!configured) throw new Error('Live connection service is not configured yet. Add the Supabase URL and publishable key to Vercel.');
  if (!supabaseClientPromise) {
    supabaseClientPromise = import('@supabase/supabase-js').then(({ createClient }) => {
      supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
      return supabase;
    });
  }
  return supabaseClientPromise;
}
async function getQRCode() {
  if (!qrCodeModulePromise) qrCodeModulePromise = import('qrcode');
  return qrCodeModulePromise;
}

const app = document.querySelector('#app');
const params = new URLSearchParams(location.search);
const incomingRoom = params.get('room');
const incomingToken = params.get('key');
const incomingProof = params.get('proof');
app.innerHTML = `
<div class="shell">
  <header class="top"><a class="brand" href="/"><span class="logo">◉</span> CamLink</a><a class="recordings-nav" href="/recordings.html">My recordings</a><span class="secure">PRIVATE · PERMISSION-BASED</span></header>
  <section class="hero"><div class="eyebrow">Connect to a camera remotely</div><h1>Request a camera.<br><span>Get a live view.</span></h1><p>The viewing device creates the link. Open it on the camera device, allow access, and start a live broadcast.</p></section>
  <main class="panel">
    <nav class="tabs"><button class="tab active" data-tab="request">I want to view</button><button class="tab" data-tab="camera">I will share camera</button></nav>
    <section class="view active" id="request">
      <div class="section-head"><div><h2>Request a camera connection</h2><p>Create a private link on this device, then open it on the device whose camera you want to use.</p></div><span class="step">01 / VIEWER</span></div>
      <div class="camera-choice"><label for="requestedCamera">Camera on the invited device</label><select id="requestedCamera"><option value="user" selected>Front camera (default)</option><option value="environment">Back camera</option></select><p class="small-note">This preference is included in the invitation. The camera device will request the selected camera when its owner accepts.</p></div>
      <div class="camera-choice"><label for="invitationName">Invitation name</label><input id="invitationName" type="text" maxlength="80" placeholder="e.g. Office camera"><label class="record-opt-in" for="recordOnCamera"><input id="recordOnCamera" type="checkbox"> Save a recording on the camera device</label><p class="small-note">When enabled, the camera user will see a recording notice and must agree before recording starts. Recordings stay on that device.</p></div>
      <button class="primary" id="createRoom">Generate camera link <span>↗</span></button>
      <div id="requestArea" class="hidden">
        <div class="share-link"><input id="shareUrl" readonly aria-label="Camera connection link"><button class="secondary" id="copyLink">Copy link</button></div>
        <div class="qr-wrap"><div id="qrCode"></div><span>Scan this QR code with the camera device</span></div>
        <div class="status"><i id="viewerDot"></i><span id="viewerStatus">Waiting for the camera device to connect…</span></div>
        <div class="quality-control"><label for="viewerQuality">Received video quality</label><select id="viewerQuality"><option value="360p" selected>360p · Data saver (default)</option><option value="480p">480p · Standard</option><option value="720p">720p · HD</option><option value="1080p">1080p · Full HD</option></select><p class="small-note">Choose the quality for the video received on this device. Higher settings use more data and require a stronger connection.</p></div>
        <div class="video-frame hidden" id="remoteFrame"><video id="remoteVideo" autoplay playsinline controls></video><span class="video-tag">LIVE CAMERA</span></div>
        <div class="recording-panel hidden" id="recordingPanel">
          <div class="recording-heading"><b>Broadcast recording</b><span id="recordingStatus">Ready to record</span></div>
          <div class="button-row">
            <button class="primary" id="startRecording" type="button">● Start Recording</button>
            <button class="danger" id="stopRecording" type="button" disabled>Stop Recording</button>
            <a class="secondary hidden" id="downloadRecording" role="button">Download Recording</a>
          </div>
          <p class="small-note">Records the live video and audio received on this hosting device. The file stays in this browser until you download it.</p>
        </div>
        <button class="danger hidden" id="endViewer">End connection</button>
      </div>
      <div class="privacy"><b>⌁ How it works</b><span>This device creates the invite. The camera device must open it, grant camera permission, and press Start broadcasting.</span></div>
    </section>
    <section class="view" id="camera">
      <div class="section-head"><div><h2>Connect this device's camera</h2><p>Open the private link generated by the viewing device. Then allow camera access to start broadcasting.</p></div><span class="step">02 / CAMERA</span></div>
      <div id="cameraStart">
        <p class="small-note" id="cameraLinkStatus">${incomingRoom && incomingToken && incomingProof ? 'Private camera request detected. Connect to the viewer to continue.' : 'No valid camera request link detected. Open a new invitation from the viewing device first.'}</p>
        <button class="primary" id="joinCamera" ${incomingRoom && incomingToken && incomingProof ? '' : 'disabled'}>Connect to viewer <span>↗</span></button>
      </div>
      <div id="cameraArea" class="hidden">
        <div class="video-frame"><video id="localVideo" autoplay playsinline muted></video><span class="video-tag">CAMERA PREVIEW</span></div>
        <div class="status"><i id="cameraDot"></i><span id="cameraStatus">Camera preview ready</span></div>
        <div class="button-row"><button class="primary" id="startBroadcast">Start broadcasting</button><button class="secondary" id="flipCamera">↻ Switch camera</button></div>
        <p class="small-note">Keep this page open and your device awake for the most reliable stream. Background camera use depends on browser and operating-system restrictions.</p>
      </div>
      <div class="privacy"><b>⌁ You stay in control</b><span>Your camera is not activated until you press Start broadcasting and grant browser permission. A camera indicator remains visible while the browser is using it.</span></div>
    </section>
    <div id="notice" class="notice hidden" role="status"></div>
  </main>
  <footer>CamLink <span>·</span> Peer-to-peer live video · Hosting-side recordings stay on your device</footer>
</div>`;

const $ = id => document.getElementById(id);
if (incomingRoom && incomingToken && incomingProof) selectTab('camera');

document.querySelectorAll('.tab').forEach(button => button.addEventListener('click', () => selectTab(button.dataset.tab)));
function selectTab(tab) {
  document.querySelectorAll('.tab').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === tab));
}
function notify(message, error = false) {
  const el = $('notice'); el.textContent = message; el.classList.remove('hidden'); el.classList.toggle('error', error);
}
function status(which, message, live = false) {
  const prefix = which === 'viewer' ? 'viewer' : 'camera';
  $(prefix + 'Status').textContent = message;
  $(prefix + 'Dot').classList.toggle('live', live);
}
function secret(bytes = 24) {
  return [...crypto.getRandomValues(new Uint8Array(bytes))].map(v => v.toString(16).padStart(2, '0')).join('');
}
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
let channel = null, roomId = null, roomKey = null, roomProof = incomingProof || null, role = null, peerId = null, remoteId = null;
let peer = null, localStream = null, candidates = [], facingMode = 'environment', wakeLock = null, ended = false;
let recordingStream = null, mediaRecorder = null, recordingChunks = [], recordingUrl = null;

function topic(id) { return 'camlink:' + id; }
async function connectRoom(id, key, side) {
  const client = await getSupabase();
  roomId = id; roomKey = key; role = side; ended = false;
  channel = client.channel(topic(id), { config: { broadcast: { ack: true, self: false } } });
  channel.on('broadcast', { event: 'signal' }, ({ payload }) => receive(payload).catch(e => notify(e.message, true)));
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Real-time connection timed out. Please try again.')), 12000);
    channel.subscribe(s => {
      if (s === 'SUBSCRIBED') { clearTimeout(timer); resolve(); }
      if (s === 'CHANNEL_ERROR' || s === 'TIMED_OUT') { clearTimeout(timer); reject(new Error('Could not connect to the signalling service.')); }
    });
  });
}
async function send(event, data = {}) {
  if (!channel) throw new Error('Not connected to the session.');
  const result = await channel.send({ type: 'broadcast', event: 'signal', payload: {
    event, roomKey, senderRole: role, senderId: peerId, targetId: data.targetId || null, data
  }});
  if (result !== 'ok') throw new Error('Could not send connection data. Check your network.');
}
function valid(message) {
  return message && message.roomKey === roomKey && message.senderRole !== role && message.senderId &&
    (!message.targetId || message.targetId === peerId);
}
async function makePeer(remotePeerId) {
  // ICE candidates can arrive before the offer; preserve that queue while replacing the peer.
  const pendingCandidates = candidates;
  closePeer();
  candidates = pendingCandidates;
  remoteId = remotePeerId;
  const iceServers = await loadIceServers();
  peer = new RTCPeerConnection({ iceServers });
  if (role === 'camera' && localStream) localStream.getTracks().forEach(track => peer.addTrack(track, localStream));
  peer.oniceconnectionstatechange = () => {
    if (!peer) return;
    console.info('[CamLink] ICE state:', peer.iceConnectionState);
    const label = role === 'viewer' ? 'viewer' : 'camera';
    if (peer.iceConnectionState === 'checking') status(label, 'Checking network path and TURN relay…');
    if (peer.iceConnectionState === 'connected' || peer.iceConnectionState === 'completed') {
      if (role === 'viewer') send('quality', { targetId: remoteId, quality: $('viewerQuality').value }).catch(() => {});
    }
    if (peer.iceConnectionState === 'failed') status(label, 'ICE failed. TURN relay could not establish a route. Check Cloudflare TURN and network firewall.');
    if (peer.iceConnectionState === 'disconnected') status(label, 'Network path interrupted. Waiting for reconnection…');
  };
  peer.onicecandidate = event => {
    if (event.candidate) {
      console.info('[CamLink] Local ICE candidate:', event.candidate.type, event.candidate.protocol);
      send('ice', { targetId: remoteId, candidate: event.candidate }).catch(error => console.error('[CamLink] ICE signalling failed:', error));
    }
  };
  peer.onicecandidateerror = event => console.error('[CamLink] ICE candidate error:', event.errorCode, event.errorText, event.url);
  peer.onconnectionstatechange = () => {
    if (!peer) return;
    console.info('[CamLink] Peer connection state:', peer.connectionState);
    if (peer.connectionState === 'connected' && role === 'camera') status('camera', 'Broadcasting live to viewer', true);
    if (peer.connectionState === 'failed') status(role, 'Peer connection failed. Check TURN relay and signalling diagnostics.');
  };
  peer.ontrack = event => {
    const video = $('remoteVideo');
    const incomingStream = event.streams?.[0] || new MediaStream([event.track]);
    if (video.srcObject !== incomingStream) video.srcObject = incomingStream;
    recordingStream = incomingStream;
    $('remoteFrame').classList.remove('hidden');
    $('recordingPanel').classList.remove('hidden');
    $('startRecording').disabled = true;
    $('endViewer').classList.remove('hidden');
    event.track.addEventListener('unmute', () => {
      video.play().catch(error => notify('Tap the video play button to start playback: ' + error.message, true));
    });
    video.onplaying = () => {
      $('startRecording').disabled = !window.MediaRecorder;
      status('viewer', 'Video is playing. Camera connected.', true);
    };
    video.onerror = () => notify('The incoming video could not be decoded by this browser.', true);
    video.play().catch(() => status('viewer', 'Camera track received. Tap Play to start video.'));
    status('viewer', 'Camera track received. Waiting for video frames…');
  };
}
async function receive(message) {
  if (!valid(message) || ended) return;
  const { event, senderId, data } = message;
  if (role === 'viewer' && event === 'camera-ready') {
    status('viewer', 'Camera device connected. Waiting for broadcast…', true);
    // Broadcasts are not retained for late joiners, so complete the handshake now.
    await send('viewer-ready');
  }
  if (role === 'camera' && event === 'viewer-ready') {
    remoteId = senderId;
    if (localStream?.getTracks().some(track => track.readyState === 'live')) {
      await makePeer(senderId);
      const offer = await peer.createOffer();
      await peer.setLocalDescription(offer);
      await send('offer', { targetId: senderId, description: peer.localDescription });
      status('camera', 'Reconnected to viewer. Broadcasting live.', true);
    } else {
      $('startBroadcast').disabled = false;
      status('camera', 'Connected to viewer. Start broadcasting when ready.', true);
    }
  }
  if (role === 'camera' && event === 'quality') {
    await applyOutgoingQuality(data.quality);
  }
  if (role === 'viewer' && event === 'offer') {
    remoteId = senderId;
    await makePeer(senderId);
    await peer.setRemoteDescription(data.description);
    const answer = await peer.createAnswer();
    await peer.setLocalDescription(answer);
    await send('answer', { targetId: senderId, description: peer.localDescription });
    for (const c of candidates) await peer.addIceCandidate(c);
    candidates = [];
  }
  if (role === 'camera' && event === 'answer' && peer && senderId === remoteId) {
    await peer.setRemoteDescription(data.description);
    for (const c of candidates) await peer.addIceCandidate(c);
    candidates = [];
  }
  if (event === 'ice') {
    if (peer?.remoteDescription) await peer.addIceCandidate(data.candidate);
    else candidates.push(data.candidate);
  }
  if (event === 'ended') {
    closePeer();
    if (role === 'viewer') { stopRecording(); recordingStream = null; $('startRecording').disabled = true; $('remoteVideo').srcObject = null; $('remoteFrame').classList.add('hidden'); status('viewer', 'Camera broadcast ended. Download your recording if one was made.'); }
    else status('camera', 'Viewer ended the session');
  }
}
function closePeer() { if (peer) { peer.onicecandidate = null; peer.close(); } peer = null; candidates = []; }
function setRecordingStatus(message) { $('recordingStatus').textContent = message; }
function stopRecording() {
  if (mediaRecorder && mediaRecorder.state !== 'inactive') mediaRecorder.stop();
  $('stopRecording').disabled = true;
}
$('startRecording').onclick = () => {
  try {
    if (!recordingStream || !recordingStream.getTracks().some(track => track.readyState === 'live')) {
      throw new Error('There is no active broadcast to record.');
    }
    if (!window.MediaRecorder) throw new Error('Video recording is not supported by this browser.');
    if (recordingUrl) { URL.revokeObjectURL(recordingUrl); recordingUrl = null; }
    $('downloadRecording').classList.add('hidden');
    recordingChunks = [];
    const preferredTypes = [
      'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
      'video/mp4;codecs=avc1,mp4a',
      'video/mp4'
    ];
    const mimeType = preferredTypes.find(type => MediaRecorder.isTypeSupported(type));
    if (!mimeType) throw new Error('MP4 recording is not supported by this browser. Please use a browser with MP4 MediaRecorder support.');
    mediaRecorder = new MediaRecorder(recordingStream, {
      mimeType,
      videoBitsPerSecond: 2500000,
      audioBitsPerSecond: 128000
    });
    mediaRecorder.ondataavailable = event => { if (event.data?.size) recordingChunks.push(event.data); };
    mediaRecorder.onerror = () => {
      setRecordingStatus('Recording error. Please try again.');
      $('stopRecording').disabled = true;
      $('startRecording').disabled = !recordingStream?.getTracks().some(track => track.readyState === 'live');
    };
    mediaRecorder.onstop = () => {
      if (!recordingChunks.length) {
        setRecordingStatus('No recording data was captured.');
        $('startRecording').disabled = !recordingStream?.getTracks().some(track => track.readyState === 'live');
        return;
      }
      const actualMimeType = mediaRecorder.mimeType || mimeType;
      if (!actualMimeType.toLowerCase().startsWith('video/mp4')) {
        recordingChunks = [];
        setRecordingStatus('This browser did not produce an MP4 recording. Please try a browser with MP4 recording support.');
        $('startRecording').disabled = !recordingStream?.getTracks().some(track => track.readyState === 'live');
        return;
      }
      const blob = new Blob(recordingChunks, { type: actualMimeType });
      if (!blob.size) {
        setRecordingStatus('No recording data was captured.');
        $('startRecording').disabled = !recordingStream?.getTracks().some(track => track.readyState === 'live');
        return;
      }
      recordingUrl = URL.createObjectURL(blob);
      const download = $('downloadRecording');
      download.href = recordingUrl;
      download.download = 'CamLink-recording-' + new Date().toISOString().replace(/[:.]/g, '-') + '.mp4';
      download.classList.remove('hidden');
      $('startRecording').disabled = !recordingStream?.getTracks().some(track => track.readyState === 'live');
      setRecordingStatus('Recording ready to download (' + (blob.size / 1048576).toFixed(1) + ' MB).');
    };
    mediaRecorder.start();
    $('startRecording').disabled = true;
    $('stopRecording').disabled = false;
    setRecordingStatus('Recording live broadcast…');
  } catch (error) { notify(error.message, true); }
};
$('stopRecording').onclick = stopRecording;
async function disconnectChannel() {
  if (channel) { const old = channel; channel = null; const client = await getSupabase(); await client.removeChannel(old); }
}
async function acquireWakeLock() {
  try { if ('wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen'); } catch {}
}
$('createRoom').onclick = async () => {
  try {
    $('createRoom').disabled = true;
    if (!configured) throw new Error('Add VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in Vercel before creating live sessions.');
    const roomResponse = await fetch('/api/create-room', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', cache: 'no-store' });
    if (!roomResponse.ok) throw new Error('Could not create a secure camera invitation. Check TURN configuration and try again.');
    const roomData = await roomResponse.json();
    roomId = roomData.roomId; roomKey = roomData.roomKey; roomProof = roomData.proof;
    if (!roomId || !roomKey || !roomProof) throw new Error('The secure invitation service returned incomplete data.');
    peerId = 'viewer-' + secret(8);
    await connectRoom(roomId, roomKey, 'viewer');
    await send('viewer-ready');
    const link = new URL('/invite.html', location.origin); link.searchParams.set('room', roomId); link.searchParams.set('key', roomKey); link.searchParams.set('proof', roomProof); link.searchParams.set('camera', $('requestedCamera').value === 'environment' ? 'environment' : 'user');
    const invitationName = $('invitationName').value.trim().slice(0, 80);
    if (invitationName) link.searchParams.set('name', invitationName);
    if ($('recordOnCamera').checked) link.searchParams.set('record', '1');
    $('shareUrl').value = link.toString();
    $('requestArea').classList.remove('hidden'); $('createRoom').classList.add('hidden');
    status('viewer', 'Waiting for the camera device to connect…');
    const canvas = document.createElement('canvas');
    const { default: QRCode } = await getQRCode();
    await QRCode.toCanvas(canvas, link.toString(), { width: 148, margin: 1, color: { dark: '#102039', light: '#ffffff' } });
    $('qrCode').replaceChildren(canvas);
  } catch (e) { $('createRoom').disabled = false; notify(e.message, true); }
};
$('viewerQuality').addEventListener('change', () => {
  if (role === 'viewer' && peer?.connectionState === 'connected') {
    send('quality', { targetId: remoteId, quality: $('viewerQuality').value }).catch(() => notify('Could not update video quality. Check the connection.', true));
  }
});
$('copyLink').onclick = async () => {
  try { await navigator.clipboard.writeText($('shareUrl').value); $('copyLink').textContent = 'Copied!'; setTimeout(() => $('copyLink').textContent = 'Copy link', 1500); }
  catch { $('shareUrl').select(); document.execCommand('copy'); }
};
$('joinCamera').onclick = async () => {
  try {
    $('joinCamera').disabled = true;
    peerId = 'camera-' + secret(8);
    await connectRoom(incomingRoom, incomingToken, 'camera');
    await send('camera-ready');
    $('cameraStart').classList.add('hidden'); $('cameraArea').classList.remove('hidden');
    status('camera', remoteId ? 'Connected to viewer. Camera is still off.' : 'Joining viewer…');
    $('startBroadcast').disabled = !remoteId;
  } catch (e) { $('joinCamera').disabled = false; notify(e.message, true); }
};
$('startBroadcast').onclick = async () => {
  try {
    $('startBroadcast').disabled = true;
    localStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 24, max: 30 } }, audio: true });
    $('localVideo').srcObject = localStream;
    await acquireWakeLock();
    await makePeer(remoteId || 'viewer-pending');
    await applyOutgoingQuality('360p');
    const offer = await peer.createOffer();
    await peer.setLocalDescription(offer);
    if (!remoteId) throw new Error('The viewing device is not connected yet. Keep both pages open and try again.');
    await send('offer', { targetId: remoteId, description: peer.localDescription });
    $('startBroadcast').classList.add('hidden');
    status('camera', 'Camera is on. Connecting to viewer…');
  } catch (e) {
    localStream?.getTracks().forEach(t => t.stop()); localStream = null;
    $('startBroadcast').disabled = false; notify(e.message, true);
  }
};
$('flipCamera').onclick = async () => {
  try {
    facingMode = facingMode === 'environment' ? 'user' : 'environment';
    const next = await navigator.mediaDevices.getUserMedia({ video: { facingMode, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 24, max: 30 } }, audio: true });
    const sender = peer?.getSenders().find(s => s.track?.kind === 'video');
    if (sender) { await sender.replaceTrack(next.getVideoTracks()[0]); await applyOutgoingQuality('360p'); }
    localStream?.getTracks().forEach(t => t.stop()); localStream = next; $('localVideo').srcObject = next;
  } catch (e) { notify('Could not switch camera: ' + e.message, true); }
};

$('endViewer').onclick = async () => {
  try { await send('ended'); } catch {}
  ended = true; stopRecording(); recordingStream = null; $('startRecording').disabled = true; closePeer(); await disconnectChannel();
  $('remoteVideo').srcObject = null; $('remoteFrame').classList.add('hidden'); $('endViewer').classList.add('hidden');
  status('viewer', 'Session ended. Download your recording if one was made.');
};
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && role === 'camera' && localStream && 'wakeLock' in navigator) acquireWakeLock();
});
if (!configured) notify('Setup required: Vercel frontend is deployed, but Supabase Realtime credentials must be configured before live sessions can start.', true);
window.addEventListener('beforeunload', () => { if (mediaRecorder && mediaRecorder.state !== 'inactive') mediaRecorder.stop(); if (recordingUrl) URL.revokeObjectURL(recordingUrl); localStream?.getTracks().forEach(t => t.stop()); closePeer(); });
