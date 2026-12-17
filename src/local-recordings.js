const DB_NAME = 'camlink-local-recordings';
const DB_VERSION = 1;
const RECORDS = 'recordings';
const CHUNKS = 'chunks';

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(RECORDS)) db.createObjectStore(RECORDS, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(CHUNKS)) {
        const chunks = db.createObjectStore(CHUNKS, { keyPath: ['recordingId', 'index'] });
        chunks.createIndex('recordingId', 'recordingId', { unique: false });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Could not open local recording storage.'));
  });
}

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Local recording storage failed.'));
  });
}

async function saveRecord(record) {
  const db = await openDatabase();
  try {
    const tx = db.transaction(RECORDS, 'readwrite');
    tx.objectStore(RECORDS).put(record);
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('Could not save recording details.'));
    });
  } finally { db.close(); }
}

export async function startLocalRecording(stream, title) {
  if (!window.MediaRecorder) throw new Error('This browser does not support local video recording.');
  const candidates = [
    'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
    'video/mp4;codecs=avc1,mp4a',
    'video/mp4',
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm'
  ];
  const mimeType = candidates.find(type => MediaRecorder.isTypeSupported(type));
  if (!mimeType) throw new Error('This browser does not support a compatible recording format.');
  const id = crypto.randomUUID?.() || (Date.now() + '-' + Math.random().toString(16).slice(2));
  const record = { id, title: String(title || 'Camera recording').slice(0, 100), createdAt: Date.now(), mimeType, status: 'recording', chunkCount: 0 };
  await saveRecord(record);
  const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 2500000, audioBitsPerSecond: 128000 });
  let index = 0;
  let writeQueue = Promise.resolve();
  let stopped = false;
  recorder.addEventListener('dataavailable', event => {
    if (!event.data?.size) return;
    const chunkIndex = index++;
    writeQueue = writeQueue.then(async () => {
      const db = await openDatabase();
      try {
        const tx = db.transaction([CHUNKS, RECORDS], 'readwrite');
        tx.objectStore(CHUNKS).put({ recordingId: id, index: chunkIndex, blob: event.data });
        const store = tx.objectStore(RECORDS);
        const get = store.get(id);
        get.onsuccess = () => {
          const current = get.result;
          if (current) store.put({ ...current, chunkCount: chunkIndex + 1 });
        };
        await new Promise((resolve, reject) => {
          tx.oncomplete = resolve;
          tx.onerror = () => reject(tx.error);
          tx.onabort = () => reject(tx.error || new Error('Could not save a recording segment.'));
        });
      } finally { db.close(); }
    }).catch(error => console.error('[CamLink] Recording segment could not be saved:', error));
  });
  recorder.addEventListener('stop', () => {
    stopped = true;
    writeQueue.then(async () => {
      const db = await openDatabase();
      try {
        const tx = db.transaction(RECORDS, 'readwrite');
        const store = tx.objectStore(RECORDS);
        const get = store.get(id);
        get.onsuccess = () => {
          const current = get.result;
          if (current) store.put({ ...current, status: 'complete', stoppedAt: Date.now(), chunkCount: index });
        };
        await new Promise((resolve, reject) => {
          tx.oncomplete = resolve;
          tx.onerror = () => reject(tx.error);
          tx.onabort = () => reject(tx.error || new Error('Could not finalize recording.'));
        });
      } finally { db.close(); }
    }).catch(error => console.error('[CamLink] Recording finalization failed:', error));
  });
  recorder.start(2000);
  return {
    id,
    stop() {
      if (!stopped && recorder.state !== 'inactive') {
        try { recorder.stop(); } catch (error) { console.warn('[CamLink] Could not stop recorder cleanly:', error); }
      }
    },
    get state() { return recorder.state; }
  };
}

export async function listLocalRecordings() {
  const db = await openDatabase();
  try { return await requestResult(db.transaction(RECORDS, 'readonly').objectStore(RECORDS).getAll()); }
  finally { db.close(); }
}

export async function getLocalRecording(id) {
  const db = await openDatabase();
  try {
    const record = await requestResult(db.transaction(RECORDS, 'readonly').objectStore(RECORDS).get(id));
    if (!record) return null;
    const chunks = await requestResult(db.transaction(CHUNKS, 'readonly').objectStore(CHUNKS).index('recordingId').getAll(id));
    chunks.sort((a, b) => a.index - b.index);
    return { record, blob: new Blob(chunks.map(chunk => chunk.blob), { type: record.mimeType }) };
  } finally { db.close(); }
}

export async function deleteLocalRecording(id) {
  const db = await openDatabase();
  try {
    const tx = db.transaction([RECORDS, CHUNKS], 'readwrite');
    tx.objectStore(RECORDS).delete(id);
    const request = tx.objectStore(CHUNKS).index('recordingId').openKeyCursor(IDBKeyRange.only(id));
    request.onsuccess = () => {
      const cursor = request.result;
      if (cursor) { tx.objectStore(CHUNKS).delete(cursor.primaryKey); cursor.continue(); }
    };
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('Could not delete recording.'));
    });
  } finally { db.close(); }
}
