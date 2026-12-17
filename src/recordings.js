import './recordings.css';
import { listLocalRecordings, getLocalRecording, deleteLocalRecording } from './local-recordings.js';

const list = document.getElementById('recording-list');
const status = document.getElementById('recording-status');
const activeUrls = new Set();
window.addEventListener('pagehide', () => activeUrls.forEach(url => URL.revokeObjectURL(url)));

function formatDate(value) {
  return new Date(value).toLocaleString();
}
function formatSize(bytes) {
  return bytes < 1048576 ? (bytes / 1024).toFixed(0) + ' KB' : (bytes / 1048576).toFixed(1) + ' MB';
}
async function refresh() {
  list.replaceChildren();
  const records = (await listLocalRecordings()).sort((a, b) => b.createdAt - a.createdAt);
  status.textContent = records.length ? records.length + ' recording(s) stored on this device.' : 'No recordings saved on this device yet.';
  for (const record of records) {
    const card = document.createElement('article');
    card.className = 'recording-card';
    const heading = document.createElement('h2');
    heading.textContent = record.title || 'Camera recording';
    const meta = document.createElement('p');
    meta.textContent = formatDate(record.createdAt) + ' · ' + (record.status === 'complete' ? 'Saved' : 'Interrupted recording — available segments may be recoverable');
    const actions = document.createElement('div');
    actions.className = 'actions';
    const play = document.createElement('button');
    play.textContent = 'Prepare playback';
    play.addEventListener('click', async () => {
      play.disabled = true;
      try {
        const result = await getLocalRecording(record.id);
        if (!result || !result.blob.size) throw new Error('No playable video data was saved.');
        const url = URL.createObjectURL(result.blob);
        activeUrls.add(url);
        const video = document.createElement('video');
        video.controls = true;
        video.playsInline = true;
        video.src = url;
        const old = card.querySelector('video');
        if (old) { URL.revokeObjectURL(old.src); activeUrls.delete(old.src); old.remove(); }
        card.insertBefore(video, actions);
        await video.play().catch(() => {});
      } catch (error) {
        status.textContent = error.message || 'Could not prepare this recording.';
      } finally { play.disabled = false; }
    });
    const download = document.createElement('button');
    download.textContent = 'Download';
    download.addEventListener('click', async () => {
      download.disabled = true;
      try {
        const result = await getLocalRecording(record.id);
        if (!result || !result.blob.size) throw new Error('No recording data is available to download.');
        const url = URL.createObjectURL(result.blob);
        activeUrls.add(url);
        const ext = result.record.mimeType.includes('mp4') ? 'mp4' : 'webm';
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = (result.record.title || 'CamLink-recording').replace(/[^a-z0-9-_]+/gi, '-').replace(/^-|-$/g, '') + '.' + ext;
        anchor.click();
        setTimeout(() => { URL.revokeObjectURL(url); activeUrls.delete(url); }, 60000);
      } catch (error) {
        status.textContent = error.message || 'Could not download this recording.';
      } finally { download.disabled = false; }
    });
    const remove = document.createElement('button');
    remove.className = 'delete';
    remove.textContent = 'Delete';
    remove.addEventListener('click', async () => {
      if (!confirm('Delete this recording from this device?')) return;
      remove.disabled = true;
      try { await deleteLocalRecording(record.id); await refresh(); }
      catch (error) { status.textContent = error.message || 'Could not delete this recording.'; remove.disabled = false; }
    });
    actions.append(play, download, remove);
    card.append(heading, meta, actions);
    list.append(card);
  }
}
refresh().catch(error => { status.textContent = error.message || 'Could not load local recordings.'; });
