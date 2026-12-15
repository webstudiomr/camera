import { createClient } from '@supabase/supabase-js';
import './style.css';

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL || '';
const SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY || '';
const configured = Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);
const supabase = configured ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY) : null;

const app = document.querySelector('#app');
app.innerHTML = `
<div class="shell">
  <header class="top"><a class="brand" href="/"><span class="logo">◉</span> CamLink</a><span class="secure">PRIVATE · PERMISSION-BASED</span></header>
  <section class="hero"><div class="eyebrow">Your camera. Another screen.</div><h1>See what your<br><span>camera sees.</span></h1><p>Start a private session, share its link, and approve the other device before the live stream begins.</p></section>
  <main class="panel">
    <nav class="tabs"><button class="tab active" data-tab="share">Share my camera</button><button class="tab" data-tab="watch">Watch a camera</button></nav>
    <section class="view active" id="share">
      <div class="section-head"><div><h2>Start a camera session</h2><p>Create a one-time link for the device you want to connect.</p></div><span class="step">01 / SHARE</span></div>
      <button class="primary" id="createRoom">Create sharing link <span>↗</span></button>
      <div id="hostArea" class="hidden">
        <div class="share-link"><input id="shareUrl" readonly aria-label="Private sharing link"><button class="secondary" id="copyLink">Copy link</button></div>
        <div class="small-note">Only send this link to someone you trust. They must request access, and you must approve.</div>
        <div class="video-frame"><video id="localVideo" autoplay playsinline muted></video><span class="video-tag">YOUR CAMERA PREVIEW</span></div>
        <div class="status"><i id="hostDot"></i><span id="hostStatus">Waiting for a viewer…</span></div>
        <div id="requests"></div>
        <div class="button-row"><button class="secondary" id="flipCamera">↻ Switch camera</button><button class="danger" id="stopShare">Stop sharing</button></div>
      </div>
      <div class="privacy"><b>⌁ Camera privacy</b><span>Your camera starts only after you press Create and grant browser permission. Stop sharing to end the session and switch off the camera.</span></div>
    </section>
    <section class="view" id="watch">
      <div class="section-head"><div><h2>Watch a shared camera</h2><p>Open the link from the camera owner, then request permission.</p></div><span class="step">02 / VIEW</span></div>
      <div id="watchStart"><button class="primary" id="requestAccess">Request access <span>↗</span></button><p class="small-note">The camera owner must approve before any video is sent to this device.</p></div>
      <div class="video-frame hidden" id="remoteFrame"><video id="remoteVideo" autoplay playsinline controls></video><span class="video-tag">LIVE CAMERA</span></div>
      <div class="status"><i id="viewerDot"></i><span id="viewerStatus">Not connected</span></div>
      <button class="danger hidden" id="leaveSession">Leave session</button>
      <div class="privacy"><b>⌁ Viewer privacy</b><span>This page does not activate your camera. It only receives the camera stream after the owner approves.</span></div>
    </section>
    <div id="notice" class="notice hidden" role="status"></div>
  </main>
  <footer>CamLink <span>·</span> Live video is peer-to-peer. CamLink does not record or store video.</footer>
</div>`;

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const incomingRoom = params.get('room');
const incomingToken = params.get('key');
if (incomingRoom && incomingToken) selectTab('watch');
document.querySelectorAll('.tab').forEach(button => button.addEventListener('click', () => selectTab(button.dataset.tab)));
function selectTab(tab) {
  document.querySelectorAll('.tab').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === (tab === 'share' ? 'share' : 'watch')));
}
function notify(message, error = false) {
  const el = $('notice'); el.textContent = message; el.classList.remove('hidden');
  el.classList.toggle('error', error);
}
function setStatus(role, message, live = false) {
  const id = role === 'host' ? 'host' : 'viewer';
  $(id + 'Status').textContent = message;
  $(id + 'Dot').classList.toggle('live', live);
}
function randomSecret(bytes = 24) {
  const values = crypto.getRandomValues(new Uint8Array(bytes));
  return [...values].map(v => v.toString(16).padStart(2, '0')).join('');
}
const rtcConfig = { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] };
let channel, roomId, roomKey, role = null, localStream = null, peer = null, peerId = null, remotePeerId = null, approvedViewer = null, pendingCandidates = [], facingMode = 'environment', ended = false;

function topicFor(id) { return 'camlink:' + id; }
async function connectRoom(id, key, side) {
  if (!supabase) throw new Error('CamLink is not configured yet. Add the Supabase project URL and publishable key in Vercel environment variables.');
  roomId = id; roomKey = key; role = side; ended = false;
  channel = supabase.channel(topicFor(id), { config: { broadcast: { ack: true, self: false } } });
  channel.on('broadcast', { event: 'signal' }, ({ payload }) => receiveSignal(payload).catch(e => notify(e.message, true)));
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('The real-time service did not connect. Please try again.')), 12000);
    channel.subscribe(status => {
      if (status === 'SUBSCRIBED') { clearTimeout(timeout); resolve(); }
      if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') { clearTimeout(timeout); reject(new Error('Could not connect to the real-time service. Check the project settings and try again.')); }
    });
  });
}
async function send(event, data = {}) {
  if (!channel) throw new Error('The room is not connected.');
  const result = await channel.send({ type: 'broadcast', event: 'signal', payload: { event, roomKey, sender: role, senderId: peerId, targetId: data.targetId || null, data } });
  if (result !== 'ok') throw new Error('Could not send the connection signal. Check your internet connection.');
}
function validMessage(message) {
  return message && message.roomKey === roomKey && message.sender !== role && message.senderId && (!message.targetId || message.targetId === peerId);
}
async function receiveSignal(message) {
  if (!validMessage(message) || ended) return;
  const { event, senderId, data } = message;
  if (role === 'host' && event === 'request') {
    if (approvedViewer) return;
    peerId = peerId || 'host-' + randomSecret(8);
    const card = document.createElement('div'); card.className = 'request-card';
    const copy = document.createElement('div'); copy.innerHTML = '<b>A device wants to view your camera</b><small>Approve to start sending your live camera.</small>';
    const controls = document.createElement('div'); controls.className = 'button-row';
    const approve = document.createElement('button'); approve.className = 'primary small'; approve.textContent = 'Approve';
    const deny = document.createElement('button'); deny.className = 'secondary small'; deny.textContent = 'Deny';
    approve.onclick = async () => {
      approvedViewer = senderId; card.remove(); await send('approved', { targetId: senderId });
      setStatus('host', 'Connecting to viewer…');
    };
    deny.onclick = () => card.remove();
    controls.append(approve, deny); card.append(copy, controls); $('requests').append(card);
    setStatus('host', 'A viewer is requesting access');
  }
  if (role === 'viewer' && event === 'approved' && data.targetId === peerId) {
    remotePeerId = senderId;
    await makePeer(senderId);
    const offer = await peer.createOffer(); await peer.setLocalDescription(offer);
    await send('offer', { targetId: senderId, description: peer.localDescription });
    setStatus('viewer', 'Connecting to camera…');
  }
  if (role === 'host' && senderId === approvedViewer && event === 'offer') {
    await makePeer(senderId);
    await peer.setRemoteDescription(data.description);
    const answer = await peer.createAnswer(); await peer.setLocalDescription(answer);
    await send('answer', { targetId: senderId, description: peer.localDescription });
    for (const candidate of pendingCandidates) await peer.addIceCandidate(candidate);
    pendingCandidates = [];
  }
  if (role === 'viewer' && event === 'answer' && peer && senderId === remotePeerId) {
    await peer.setRemoteDescription(data.description);
    for (const candidate of pendingCandidates) await peer.addIceCandidate(candidate);
    pendingCandidates = [];
  }
  if (event === 'candidate') {
    if (peer?.remoteDescription) await peer.addIceCandidate(data.candidate);
    else pendingCandidates.push(data.candidate);
  }
  if (event === 'ended') {
    cleanupPeer();
    setStatus(role, 'The camera owner ended this session');
    $('remoteFrame').classList.add('hidden');
  }
}
async function makePeer(remoteId) {
  cleanupPeer(); peer = new RTCPeerConnection(rtcConfig);
  if (role === 'host') localStream.getTracks().forEach(track => peer.addTrack(track, localStream));
  peer.onicecandidate = e => { if (e.candidate) send('candidate', { targetId: remoteId, candidate: e.candidate }).catch(() => {}); };
  peer.onconnectionstatechange = () => {
    if (peer?.connectionState === 'connected') setStatus(role, role === 'host' ? 'Viewer connected · Live' : 'Live camera connected', true);
    if (peer && ['failed','disconnected'].includes(peer.connectionState)) setStatus(role, 'Connection interrupted');
  };
  peer.ontrack = event => {
    $('remoteVideo').srcObject = event.streams[0];
    $('remoteFrame').classList.remove('hidden');
    $('leaveSession').classList.remove('hidden');
    setStatus('viewer', 'Live camera connected', true);
  };
}
function cleanupPeer() { if (peer) { peer.onicecandidate = null; peer.close(); } peer = null; pendingCandidates = []; }
async function removeChannel() {
  if (channel) { const old = channel; channel = null; await supabase.removeChannel(old); }
}
$('createRoom').onclick = async () => {
  try {
    $('createRoom').disabled = true;
    if (!configured) throw new Error('The website is deployed, but its real-time service still needs configuration. Add VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in Vercel.');
    localStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode }, audio: true });
    $('localVideo').srcObject = localStream;
    roomId = randomSecret(16); roomKey = randomSecret(32); peerId = 'host-' + randomSecret(8);
    await connectRoom(roomId, roomKey, 'host');
    const url = new URL(location.href); url.search = ''; url.searchParams.set('room', roomId); url.searchParams.set('key', roomKey);
    $('shareUrl').value = url.toString(); $('hostArea').classList.remove('hidden');
    $('createRoom').classList.add('hidden');
    setStatus('host', 'Waiting for a viewer…');
  } catch (error) {
    localStream?.getTracks().forEach(t => t.stop()); localStream = null; $('createRoom').disabled = false; notify(error.message, true);
  }
};
$('copyLink').onclick = async () => {
  try { await navigator.clipboard.writeText($('shareUrl').value); $('copyLink').textContent = 'Copied!'; setTimeout(() => $('copyLink').textContent = 'Copy link', 1600); }
  catch { $('shareUrl').select(); document.execCommand('copy'); }
};
$('flipCamera').onclick = async () => {
  try {
    facingMode = facingMode === 'environment' ? 'user' : 'environment';
    const next = await navigator.mediaDevices.getUserMedia({ video: { facingMode }, audio: true });
    const videoSender = peer?.getSenders().find(s => s.track?.kind === 'video');
    if (videoSender) await videoSender.replaceTrack(next.getVideoTracks()[0]);
    localStream.getTracks().forEach(t => t.stop()); localStream = next; $('localVideo').srcObject = next;
  } catch (error) { notify('Could not switch camera: ' + error.message, true); }
};
$('stopShare').onclick = async () => {
  ended = true;
  try { await send('ended'); } catch {}
  localStream?.getTracks().forEach(t => t.stop()); localStream = null; cleanupPeer(); await removeChannel();
  $('localVideo').srcObject = null; $('hostArea').classList.add('hidden'); $('createRoom').classList.remove('hidden'); $('createRoom').disabled = false;
  setStatus('host', 'Sharing stopped'); notify('Your camera has been turned off and the session ended.');
};
$('requestAccess').onclick = async () => {
  try {
    if (!incomingRoom || !incomingToken) throw new Error('Open the full private link sent by the camera owner.');
    $('requestAccess').disabled = true;
    peerId = 'viewer-' + randomSecret(8);
    await connectRoom(incomingRoom, incomingToken, 'viewer');
    await send('request');
    setStatus('viewer', 'Request sent · Waiting for owner approval…');
    $('leaveSession').classList.remove('hidden');
  } catch (error) { $('requestAccess').disabled = false; notify(error.message, true); }
};
$('leaveSession').onclick = async () => {
  ended = true; cleanupPeer(); $('remoteVideo').srcObject = null; $('remoteFrame').classList.add('hidden');
  await removeChannel(); $('leaveSession').classList.add('hidden'); $('requestAccess').disabled = false;
  setStatus('viewer', 'You left the session');
};
if (!configured) notify('Setup required: the frontend is ready, but live sessions need a dedicated Supabase Realtime project and its public client credentials.', true);
window.addEventListener('beforeunload', () => {
  localStream?.getTracks().forEach(t => t.stop()); cleanupPeer();
});