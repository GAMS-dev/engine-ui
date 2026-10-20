// Browser-local storage for unregistered model drafts and for unsaved editor
// state of registered models, scoped per namespace. Metadata and text go to
// localStorage; binary/gdx bytes go to IndexedDB (see modelDraftBlobs.js).
import { putBlob, getBlob, deleteBlobsForDraft } from './modelDraftBlobs';
import { isContentAvailable } from './util';

const DRAFT_KEY_PREFIX = 'engine-ui:model-draft:';
const MODEL_STATE_KEY_PREFIX = 'engine-ui:model-state:';

const draftKey = (namespace, draftId) =>
  `${DRAFT_KEY_PREFIX}${namespace}:${draftId}`;

const modelStateKey = (namespace, modelname) =>
  `${MODEL_STATE_KEY_PREFIX}${namespace}:${modelname}`;

// Blob-storage id for a registered model's state; can't collide with a
// draft's UUID.
const modelStateBlobId = (modelname) => `model-state:${modelname}`;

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

const toDraftFiles = async (namespace, draftId, files, generation) => {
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
      const blobId = JSON.stringify([namespace, draftId, f.name, generation]);
      try {
        if (storedBlobs.get(f.bytes) !== blobId) {
          await putBlob(namespace, draftId, f.name, f.bytes);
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
  await deleteBlobsForDraft(namespace, draftId, storedNames).catch(() => {});
  return draftFiles;
};

const fromDraftFiles = (namespace, draftId, draftFiles) =>
  Promise.all(
    (draftFiles ?? []).map(async (f) => {
      if (f.kind === 'text' || !isContentAvailable(f)) {
        return f;
      }
      const bytes = await getBlob(namespace, draftId, f.name).catch(() => null);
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
const readRecord = async (key, namespace, blobDraftId) => {
  try {
    const parsed = JSON.parse(localStorage.getItem(key));
    if (!parsed) {
      return null;
    }
    return {
      ...parsed,
      files: await fromDraftFiles(namespace, blobDraftId, parsed.files),
    };
  } catch {
    return null;
  }
};

// Resolves to null if the record was deleted meanwhile; rejects when
// localStorage is full.
const writeRecord = (key, namespace, blobDraftId, data) => {
  const generation = generationOf(key);
  return serialized(key, async () => {
    const files = await toDraftFiles(
      namespace,
      blobDraftId,
      data.files,
      generation,
    );
    if (generationOf(key) !== generation) {
      return null;
    }
    const record = { ...data, files, namespace, updatedAt: Date.now() };
    localStorage.setItem(key, JSON.stringify(record));
    return record;
  });
};

const removeRecord = (key, namespace, blobDraftId) => {
  localStorage.removeItem(key);
  generations.set(key, generationOf(key) + 1);
  // Best-effort: an orphaned blob is never looked up again.
  return serialized(key, () =>
    deleteBlobsForDraft(namespace, blobDraftId).catch(() => {}),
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
const listDrafts = (namespace) =>
  scanRecords(`${DRAFT_KEY_PREFIX}${namespace}:`)
    .map(([, parsed]) => parsed)
    .filter((parsed) => parsed?.id)
    .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));

const loadDraft = (namespace, draftId) =>
  readRecord(draftKey(namespace, draftId), namespace, draftId);

const saveDraft = (namespace, draftId, data) =>
  writeRecord(draftKey(namespace, draftId), namespace, draftId, {
    ...data,
    id: draftId,
  });

const deleteDraft = (namespace, draftId) =>
  removeRecord(draftKey(namespace, draftId), namespace, draftId);

const loadModelState = (namespace, modelname) =>
  readRecord(
    modelStateKey(namespace, modelname),
    namespace,
    modelStateBlobId(modelname),
  );

const saveModelState = (namespace, modelname, data) =>
  writeRecord(
    modelStateKey(namespace, modelname),
    namespace,
    modelStateBlobId(modelname),
    { ...data, modelname },
  );

const deleteModelState = (namespace, modelname) =>
  removeRecord(
    modelStateKey(namespace, modelname),
    namespace,
    modelStateBlobId(modelname),
  );

// Names of models whose local state has unsaved changes. The state itself
// outlives a save, so this goes by each record's `dirty` flag.
const listUnsavedModelStateNames = (namespace) =>
  new Set(
    scanRecords(`${MODEL_STATE_KEY_PREFIX}${namespace}:`)
      .filter(([, parsed]) => parsed?.dirty)
      .map(([modelname]) => modelname),
  );

// Removes state for models that no longer exist on the server, e.g. ones
// deleted from another session. Unsaved edits are kept.
const pruneModelStates = (namespace, existingModelNames) => {
  const keep = new Set(existingModelNames);
  scanRecords(`${MODEL_STATE_KEY_PREFIX}${namespace}:`)
    .filter(([modelname, parsed]) => !keep.has(modelname) && !parsed?.dirty)
    .map(([modelname]) => modelname)
    .forEach((modelname) => {
      deleteModelState(namespace, modelname).catch(() => {});
    });
};

export {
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
