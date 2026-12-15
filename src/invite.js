import './invite.css';

const $ = id => document.getElementById(id);
const params = new URLSearchParams(location.search);
const roomId = params.get('room');
const roomKey = params.get('key');
const accept = $('accept');
const status = $('status');
const preview = $('preview');
const stopButton = $('stop');
const configured = Boolean(import.meta.env.VITE_SUPABASE_URL && import.meta.env.VITE_SUPABASE_ANON_KEY);
const rtcConfig = { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] };

let stream = null;
let channel = null;
let peer = null;
let peerId = '';
let viewerId = '';
let candidates = [];
let stopped = false;

function say(message) { status.textContent = message; }
function randomId() {
  return [...crypto.getRandomValues(new Uint8Array(12))].map(v => v.toString(16).padStart(2, '0')).join('');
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
  if (peer || !viewerId) return;
  peer = new RTCPeerConnection(rtcConfig);
  stream.getTracks().forEach(track => peer.addTrack(track, stream));
  peer.onicecandidate = event => {
    if (event.candidate && channel) send('ice', { targetId: viewerId, candidate: event.candidate }).catch(() => {});
  };
  peer.onconnectionstatechange = () => {
    if (!peer) return;
    if (peer.connectionState === 'connected') say('You are broadcasting live. Keep this page open.');
    if (['failed','disconnected'].includes(peer.connectionState)) say('Connection interrupted. Check both devices’ internet connections.');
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
  if (peer) peer.close();
  peer = null;
  if (channel) {
    const old = channel;
    channel = null;
    try { await supabase.removeChannel(old); } catch {}
  }
  preview.srcObject = null;
  preview.hidden = true;
  stopButton.hidden = true;
  accept.hidden = false;
  accept.disabled = false;
}
let supabase;
async function acceptInvitation() {
  if (!roomId || !roomKey) throw new Error('This invitation link is incomplete. Ask the viewer to create a new link.');
  if (!configured) throw new Error('CamLink is not configured yet. Please try again later.');
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('Camera access is unavailable. Open this link in a modern browser over HTTPS.');
  say('Waiting for camera and microphone permission…');
  // Call getUserMedia directly from the Accept button action so the browser can show its permission prompt.
  stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: true });
  preview.srcObject = stream;
  preview.hidden = false;
  accept.hidden = true;
  stopButton.hidden = false;
  say('Camera permission granted. Connecting securely…');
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
accept.addEventListener('click', async () => {
  accept.disabled = true;
  try { await acceptInvitation(); }
  catch (error) {
    stream?.getTracks().forEach(track => track.stop());
    stream = null;
    preview.srcObject = null;
    preview.hidden = true;
    accept.hidden = false;
    accept.disabled = false;
    say(error.message || 'Could not accept this invitation.');
  }
});
stopButton.addEventListener('click', () => stopBroadcast(true).then(() => say('Broadcast stopped. Your camera and microphone are off.')));
if (!roomId || !roomKey) {
  accept.disabled = true;
  say('Invalid invitation. Ask the viewer to generate a new camera link.');
}
window.addEventListener('pagehide', () => {
  stream?.getTracks().forEach(track => track.stop());
  if (peer) peer.close();
});
