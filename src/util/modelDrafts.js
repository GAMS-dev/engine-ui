// Browser-local storage for unregistered model drafts and for unsaved editor
// state of registered models, scoped per server, user and namespace (see
// draftScope). Metadata and text go to localStorage; binary/gdx bytes go to
// IndexedDB (see modelDraftBlobs.js).
import { putBlob, getBlob, deleteBlobsForDraft } from './modelDraftBlobs';
import { isContentAvailable } from './util';

const DRAFT_KEY_PREFIX = 'engine-ui:model-draft:';
const MODEL_STATE_KEY_PREFIX = 'engine-ui:model-state:';

// So another user of the same browser, or the same user on another server,
// doesn't see these drafts. Encoded, so no part can contain the `:` separator
// and a prefix scan can't match another scope.
const draftScope = (server, username, namespace) =>
  [server, username, namespace].map(encodeURIComponent).join(':');

const draftKey = (scope, draftId) => `${DRAFT_KEY_PREFIX}${scope}:${draftId}`;

const modelStateKey = (scope, modelname) =>
  `${MODEL_STATE_KEY_PREFIX}${scope}:${modelname}`;

// Blob-storage id for a registered model's state; can't collide with a
// draft's UUID. Encoded, so model `a`'s blob prefix doesn't match `a:b`'s.
const modelStateBlobId = (modelname) =>
  `model-state:${encodeURIComponent(modelname)}`;

// Bytes array -> the blob it was last stored as, so a debounced auto-save
// doesn't rewrite unchanged (possibly huge) files every time.
const storedBlobs = new WeakMap();

// Bumped by each delete, so saves begun before it neither write the record
// back nor reuse blobs from storedBlobs.
const generations = new Map();
const generationOf = (key) => generations.get(key) ?? 0;

// Runs each record's writes and blob cleanups one at a time, so an older
// save can't drop blobs a newer one stored.
const queues = new Map();
const serialized = (key, task) => {
  const run = (queues.get(key) ?? Promise.resolve()).then(task);
  const settled = run.catch(() => {});
  queues.set(key, settled);
  settled.then(() => {
    if (queues.get(key) === settled) {
      queues.delete(key);
    }
  });
  return run;
};

// Placeholders without bytes: 'oversized' files were never loaded, and
// 'omitted' ones couldn't be stored or restored.
const placeholder = (f, omitted) => ({
  name: f.name,
  kind: f.kind,
  size: f.size,
  omitted,
  excluded: f.excluded,
});

const toDraftFiles = async (scope, draftId, files, generation) => {
  const storedNames = new Set();
  const draftFiles = await Promise.all(
    (files ?? []).map(async (f) => {
      if (f.kind === 'text') {
        return {
          name: f.name,
          kind: f.kind,
          content: f.content,
          viewState: f.viewState,
          excluded: f.excluded,
        };
      }
      if (!isContentAvailable(f)) {
        return placeholder(f, f.omitted);
      }
      const blobId = JSON.stringify([scope, draftId, f.name, generation]);
      try {
        if (storedBlobs.get(f.bytes) !== blobId) {
          await putBlob(scope, draftId, f.name, f.bytes);
          storedBlobs.set(f.bytes, blobId);
        }
        storedNames.add(f.name);
        return {
          name: f.name,
          kind: f.kind,
          size: f.bytes.length,
          viewState: f.viewState,
          excluded: f.excluded,
        };
      } catch {
        return placeholder({ ...f, size: f.bytes.length }, true);
      }
    }),
  );
  // Drops blobs of files that were closed or renamed since the last save.
  await deleteBlobsForDraft(scope, draftId, storedNames).catch(() => {});
  return draftFiles;
};

const fromDraftFiles = (scope, draftId, draftFiles) =>
  Promise.all(
    (draftFiles ?? []).map(async (f) => {
      if (f.kind === 'text' || !isContentAvailable(f)) {
        return f;
      }
      const bytes = await getBlob(scope, draftId, f.name).catch(() => null);
      if (!bytes) {
        return placeholder(f, true);
      }
      return {
        name: f.name,
        kind: f.kind,
        bytes,
        viewState: f.viewState,
        excluded: f.excluded,
      };
    }),
  );

// A record's metadata lives under `key`, its bytes under `blobDraftId`.
const readRecord = async (key, scope, blobDraftId) => {
  try {
    const parsed = JSON.parse(localStorage.getItem(key));
    if (!parsed) {
      return null;
    }
    return {
      ...parsed,
      files: await fromDraftFiles(scope, blobDraftId, parsed.files),
    };
  } catch {
    return null;
  }
};

// Resolves to null if the record was deleted meanwhile; rejects when
// localStorage is full.
const writeRecord = (key, scope, blobDraftId, data) => {
  const generation = generationOf(key);
  return serialized(key, async () => {
    const files = await toDraftFiles(
      scope,
      blobDraftId,
      data.files,
      generation,
    );
    if (generationOf(key) !== generation) {
      return null;
    }
    const record = { ...data, files, updatedAt: Date.now() };
    localStorage.setItem(key, JSON.stringify(record));
    return record;
  });
};

const removeRecord = (key, scope, blobDraftId) => {
  localStorage.removeItem(key);
  generations.set(key, generationOf(key) + 1);
  // Best-effort: an orphaned blob is never looked up again.
  return serialized(key, () =>
    deleteBlobsForDraft(scope, blobDraftId).catch(() => {}),
  );
};

// [name, parsed record or null if corrupt] for each key under `prefix`.
const scanRecords = (prefix) => {
  const records = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key?.startsWith(prefix)) {
      continue;
    }
    let parsed = null;
    try {
      parsed = JSON.parse(localStorage.getItem(key));
    } catch {
      // corrupt
    }
    records.push([key.slice(prefix.length), parsed]);
  }
  return records;
};

// Metadata only (no file bytes), newest first.
const listDrafts = (scope) =>
  scanRecords(`${DRAFT_KEY_PREFIX}${scope}:`)
    .map(([, parsed]) => parsed)
    .filter((parsed) => parsed?.id)
    .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));

const loadDraft = (scope, draftId) =>
  readRecord(draftKey(scope, draftId), scope, draftId);

const saveDraft = (scope, draftId, data) =>
  writeRecord(draftKey(scope, draftId), scope, draftId, {
    ...data,
    id: draftId,
  });

const deleteDraft = (scope, draftId) =>
  removeRecord(draftKey(scope, draftId), scope, draftId);

const loadModelState = (scope, modelname) =>
  readRecord(
    modelStateKey(scope, modelname),
    scope,
    modelStateBlobId(modelname),
  );

const saveModelState = (scope, modelname, data) =>
  writeRecord(
    modelStateKey(scope, modelname),
    scope,
    modelStateBlobId(modelname),
    { ...data, modelname },
  );

const deleteModelState = (scope, modelname) =>
  removeRecord(
    modelStateKey(scope, modelname),
    scope,
    modelStateBlobId(modelname),
  );

// Names of models whose local state has unsaved changes. The state itself
// outlives a save, so this goes by each record's `dirty` flag.
const listUnsavedModelStateNames = (scope) =>
  new Set(
    scanRecords(`${MODEL_STATE_KEY_PREFIX}${scope}:`)
      .filter(([, parsed]) => parsed?.dirty)
      .map(([modelname]) => modelname),
  );

// Removes state for models that no longer exist on the server, e.g. ones
// deleted from another session. Unsaved edits are kept.
const pruneModelStates = (scope, existingModelNames) => {
  const keep = new Set(existingModelNames);
  scanRecords(`${MODEL_STATE_KEY_PREFIX}${scope}:`)
    .filter(([modelname, parsed]) => !keep.has(modelname) && !parsed?.dirty)
    .map(([modelname]) => modelname)
    .forEach((modelname) => {
      deleteModelState(scope, modelname).catch(() => {});
    });
};

export {
  draftScope,
  listDrafts,
  loadDraft,
  saveDraft,
  deleteDraft,
  loadModelState,
  saveModelState,
  deleteModelState,
  pruneModelStates,
  listUnsavedModelStateNames,
};
