// IndexedDB storage for draft binary/gdx bytes, which can be far larger than
// localStorage's quota allows.
const DB_NAME = 'engine-ui-model-drafts';
const DB_VERSION = 1;
const STORE_NAME = 'fileBlobs';

// Flat string keys let deleteBlobsForDraft find a draft's blobs with one
// key-range scan.
const blobKey = (namespace, draftId, fileName) =>
  `${namespace}:${draftId}:${fileName}`;

let dbPromise;
function openDb() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        req.result.createObjectStore(STORE_NAME, { keyPath: 'key' });
      };
      req.onsuccess = () => {
        // Lets another tab upgrade the database; the next call reopens it.
        req.result.onversionchange = () => {
          req.result.close();
          dbPromise = undefined;
        };
        resolve(req.result);
      };
      req.onerror = () => reject(req.error);
    }).catch((err) => {
      // E.g. blocked in a private window; a later call may succeed.
      dbPromise = undefined;
      throw err;
    });
  }
  return dbPromise;
}

const requestToPromise = (req) =>
  new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

const txDone = (tx) =>
  new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });

async function putBlob(namespace, draftId, fileName, bytes) {
  const db = await openDb();
  const tx = db.transaction(STORE_NAME, 'readwrite');
  tx.objectStore(STORE_NAME).put({
    key: blobKey(namespace, draftId, fileName),
    bytes,
  });
  await txDone(tx);
}

async function getBlob(namespace, draftId, fileName) {
  const db = await openDb();
  const tx = db.transaction(STORE_NAME, 'readonly');
  const result = await requestToPromise(
    tx.objectStore(STORE_NAME).get(blobKey(namespace, draftId, fileName)),
  );
  return result?.bytes ?? null;
}

// Deletes every blob of a draft except those for file names in `keepNames`.
async function deleteBlobsForDraft(namespace, draftId, keepNames = new Set()) {
  const db = await openDb();
  const tx = db.transaction(STORE_NAME, 'readwrite');
  const prefix = `${namespace}:${draftId}:`;
  const range = IDBKeyRange.bound(prefix, `${prefix}￿`);
  await new Promise((resolve, reject) => {
    const cursorReq = tx.objectStore(STORE_NAME).openCursor(range);
    cursorReq.onsuccess = () => {
      const cursor = cursorReq.result;
      if (cursor) {
        if (!keepNames.has(cursor.key.slice(prefix.length))) {
          cursor.delete();
        }
        cursor.continue();
      } else {
        resolve();
      }
    };
    cursorReq.onerror = () => reject(cursorReq.error);
  });
  await txDone(tx);
}

export { putBlob, getBlob, deleteBlobsForDraft };
