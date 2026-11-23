import {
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
} from '../util/modelDrafts';
import * as modelDraftBlobs from '../util/modelDraftBlobs';

describe('modelDrafts', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('round-trips a text-only draft', async () => {
    await saveDraft('global', 'abc', {
      name: 'my project',
      files: [{ name: 'main.gms', kind: 'text', content: 'x = 1;' }],
      clArgs: 'lo=3',
    });

    const loaded = await loadDraft('global', 'abc');
    expect(loaded.name).toBe('my project');
    expect(loaded.clArgs).toBe('lo=3');
    expect(loaded.files).toEqual([
      { name: 'main.gms', kind: 'text', content: 'x = 1;' },
    ]);
  });

  it("round-trips a file's excluded-from-run/save state, for every file kind", async () => {
    await saveDraft('global', 'abc', {
      name: 'p',
      files: [
        { name: 'main.gms', kind: 'text', content: 'x = 1;', excluded: true },
        { name: 'huge.gdx', kind: 'oversized', size: 10, excluded: true },
        {
          name: 'data.gdx',
          kind: 'gdx',
          bytes: new Uint8Array([1, 2]),
          excluded: true,
        },
      ],
    });

    const loaded = await loadDraft('global', 'abc');
    expect(loaded.files.map((f) => f.excluded)).toEqual([true, true, true]);
  });

  it("round-trips a text file's Monaco viewState alongside its content", async () => {
    const viewState = { cursor: { lineNumber: 3, column: 5 }, scrollTop: 42 };
    await saveDraft('global', 'abc', {
      name: 'p',
      files: [{ name: 'main.gms', kind: 'text', content: 'x = 1;', viewState }],
    });

    const loaded = await loadDraft('global', 'abc');
    expect(loaded.files[0].viewState).toEqual(viewState);
  });

  it('persists binary/gdx bytes via IndexedDB (not embedded in the localStorage record) and restores them exactly', async () => {
    const bytes = new Uint8Array([1, 2, 3, 4]);
    await saveDraft('global', 'abc', {
      name: 'p',
      files: [{ name: 'data.gdx', kind: 'gdx', bytes }],
    });

    const raw = localStorage.getItem('engine-ui:model-draft:global:abc');
    expect(raw).not.toContain('"1":2'); // no raw byte array serialized in
    expect(JSON.parse(raw).files[0]).toEqual({
      name: 'data.gdx',
      kind: 'gdx',
      size: 4,
    });

    const loaded = await loadDraft('global', 'abc');
    expect(loaded.files[0].omitted).toBeFalsy();
    expect(Array.from(loaded.files[0].bytes)).toEqual([1, 2, 3, 4]);
  });

  it("round-trips an 'oversized' placeholder (see unzipArchive) without touching IndexedDB", async () => {
    const putBlobSpy = vi.spyOn(modelDraftBlobs, 'putBlob');
    await saveDraft('global', 'abc', {
      name: 'p',
      files: [{ name: 'huge.gdx', kind: 'oversized', size: 300 * 1024 * 1024 }],
    });

    expect(putBlobSpy).not.toHaveBeenCalled();
    const loaded = await loadDraft('global', 'abc');
    expect(loaded.files).toEqual([
      { name: 'huge.gdx', kind: 'oversized', size: 300 * 1024 * 1024 },
    ]);
    putBlobSpy.mockRestore();
  });

  it("round-trips a gdx file's own viewState (selected symbol, sort/filters/...) alongside its bytes", async () => {
    const viewState = {
      selectedSymNr: 3,
      symbolView: { rowDims: [0], colDims: [1], sort: null },
    };
    await saveDraft('global', 'abc', {
      name: 'p',
      files: [
        {
          name: 'data.gdx',
          kind: 'gdx',
          bytes: new Uint8Array([1, 2]),
          viewState,
        },
      ],
    });

    const loaded = await loadDraft('global', 'abc');
    expect(loaded.files[0].viewState).toEqual(viewState);
  });

  it("falls back to a size-only 'omitted' placeholder when the bytes can't be written to IndexedDB", async () => {
    const putBlobSpy = vi
      .spyOn(modelDraftBlobs, 'putBlob')
      .mockRejectedValueOnce(new Error('quota exceeded'));

    await saveDraft('global', 'abc', {
      name: 'p',
      files: [
        { name: 'data.gdx', kind: 'gdx', bytes: new Uint8Array([1, 2, 3, 4]) },
      ],
    });

    const loaded = await loadDraft('global', 'abc');
    expect(loaded.files[0]).toEqual({
      name: 'data.gdx',
      kind: 'gdx',
      size: 4,
      omitted: true,
    });
    putBlobSpy.mockRestore();
  });

  it("falls back to a size-only 'omitted' placeholder when a stored blob can no longer be found on load", async () => {
    await saveDraft('global', 'abc', {
      name: 'p',
      files: [
        { name: 'data.gdx', kind: 'gdx', bytes: new Uint8Array([1, 2, 3, 4]) },
      ],
    });
    const getBlobSpy = vi
      .spyOn(modelDraftBlobs, 'getBlob')
      .mockResolvedValueOnce(null);

    const loaded = await loadDraft('global', 'abc');
    expect(loaded.files[0]).toEqual({
      name: 'data.gdx',
      kind: 'gdx',
      size: 4,
      omitted: true,
    });
    getBlobSpy.mockRestore();
  });

  it('keeps an omitted placeholder as-is on the next save instead of storing any bytes for it', async () => {
    const putBlobSpy = vi.spyOn(modelDraftBlobs, 'putBlob');
    await saveDraft('global', 'abc', {
      name: 'p',
      files: [{ name: 'data.gdx', kind: 'gdx', size: 4, omitted: true }],
    });

    expect(putBlobSpy).not.toHaveBeenCalled();
    expect((await loadDraft('global', 'abc')).files[0]).toEqual({
      name: 'data.gdx',
      kind: 'gdx',
      size: 4,
      omitted: true,
    });
    putBlobSpy.mockRestore();
  });

  it('does not rewrite unchanged bytes on every save', async () => {
    const putBlobSpy = vi.spyOn(modelDraftBlobs, 'putBlob');
    const files = [
      { name: 'data.gdx', kind: 'gdx', bytes: new Uint8Array([1, 2]) },
    ];
    await saveDraft('global', 'abc', { name: 'p', files });
    await saveDraft('global', 'abc', { name: 'p', files });
    expect(putBlobSpy).toHaveBeenCalledTimes(1);

    await saveDraft('global', 'abc', {
      name: 'p',
      files: [{ ...files[0], bytes: new Uint8Array([3]) }],
    });
    expect(putBlobSpy).toHaveBeenCalledTimes(2);
    putBlobSpy.mockRestore();
  });

  it('deletes the blobs of files that were renamed or closed since the last save', async () => {
    const bytes = new Uint8Array([1, 2]);
    await saveDraft('global', 'abc', {
      name: 'p',
      files: [
        { name: 'old.gdx', kind: 'gdx', bytes },
        { name: 'closed.bin', kind: 'binary', bytes: new Uint8Array([3]) },
      ],
    });
    await saveDraft('global', 'abc', {
      name: 'p',
      files: [{ name: 'new.gdx', kind: 'gdx', bytes }],
    });

    expect(
      await modelDraftBlobs.getBlob('global', 'abc', 'old.gdx'),
    ).toBeNull();
    expect(
      await modelDraftBlobs.getBlob('global', 'abc', 'closed.bin'),
    ).toBeNull();
    expect(
      Array.from(await modelDraftBlobs.getBlob('global', 'abc', 'new.gdx')),
    ).toEqual([1, 2]);
  });

  it('scopes drafts by namespace', async () => {
    await saveDraft('global', 'a', { name: 'in global', files: [] });
    await saveDraft('other', 'b', { name: 'in other', files: [] });

    expect(listDrafts('global').map((d) => d.name)).toEqual(['in global']);
    expect(listDrafts('other').map((d) => d.name)).toEqual(['in other']);
  });

  it('scopes drafts and model state by server and user', async () => {
    const mine = draftScope('https://a.example/api', 'alice', 'global');

    await saveDraft(mine, 'a', {
      name: 'mine',
      files: [
        { name: 'data.gdx', kind: 'gdx', bytes: new Uint8Array([1, 2, 3]) },
      ],
    });
    await saveModelState(mine, 'transport', { files: [], dirty: true });

    for (const other of [
      draftScope('https://a.example/api', 'bob', 'global'),
      draftScope('https://b.example/api', 'alice', 'global'),
    ]) {
      expect(listDrafts(other)).toEqual([]);
      expect(await loadDraft(other, 'a')).toBeNull();
      expect(await loadModelState(other, 'transport')).toBeNull();
      expect(listUnsavedModelStateNames(other)).toEqual(new Set());
    }
    expect(Array.from((await loadDraft(mine, 'a')).files[0].bytes)).toEqual([
      1, 2, 3,
    ]);
  });

  it("doesn't let a scope's parts run into each other", async () => {
    await saveDraft(draftScope('s', 'u', 'ns:x'), 'a', {
      name: 'colon',
      files: [],
    });

    expect(listDrafts(draftScope('s', 'u', 'ns'))).toEqual([]);
    expect(listDrafts(draftScope('s', 'u:ns', 'x'))).toEqual([]);
  });

  it('lists drafts newest-first', async () => {
    await saveDraft('global', 'older', { name: 'older', files: [] });
    localStorage.setItem(
      'engine-ui:model-draft:global:older',
      JSON.stringify({
        ...JSON.parse(
          localStorage.getItem('engine-ui:model-draft:global:older'),
        ),
        updatedAt: 1000,
      }),
    );
    await saveDraft('global', 'newer', { name: 'newer', files: [] });
    localStorage.setItem(
      'engine-ui:model-draft:global:newer',
      JSON.stringify({
        ...JSON.parse(
          localStorage.getItem('engine-ui:model-draft:global:newer'),
        ),
        updatedAt: 2000,
      }),
    );

    expect(listDrafts('global').map((d) => d.name)).toEqual(['newer', 'older']);
  });

  it('deletes a draft along with its blobs', async () => {
    await saveDraft('global', 'abc', {
      name: 'p',
      files: [
        { name: 'data.gdx', kind: 'gdx', bytes: new Uint8Array([1, 2, 3, 4]) },
      ],
    });
    expect(await loadDraft('global', 'abc')).not.toBeNull();

    await deleteDraft('global', 'abc');

    expect(await loadDraft('global', 'abc')).toBeNull();
    expect(listDrafts('global')).toEqual([]);
    expect(
      await modelDraftBlobs.getBlob('global', 'abc', 'data.gdx'),
    ).toBeNull();
  });

  it('keeps the blobs of the latest save when an earlier one finishes after it', async () => {
    const gdx = (name, value) => ({
      name,
      kind: 'gdx',
      bytes: new Uint8Array([value]),
    });
    // Not awaited in between, like two quick auto-saves.
    const first = saveDraft('global', 'abc', {
      name: 'p',
      files: [gdx('a.gdx', 1)],
    });
    const second = saveDraft('global', 'abc', {
      name: 'p',
      files: [gdx('a.gdx', 1), gdx('b.gdx', 2)],
    });
    await Promise.all([first, second]);

    const loaded = await loadDraft('global', 'abc');
    expect(loaded.files.map((f) => [f.name, Array.from(f.bytes)])).toEqual([
      ['a.gdx', [1]],
      ['b.gdx', [2]],
    ]);
  });

  it("doesn't let a save still in progress revive a deleted draft", async () => {
    const files = [
      { name: 'data.gdx', kind: 'gdx', bytes: new Uint8Array([1]) },
    ];
    const saving = saveDraft('global', 'abc', { name: 'p', files });
    await deleteDraft('global', 'abc');

    expect(await saving).toBeNull();
    expect(await loadDraft('global', 'abc')).toBeNull();

    // The same bytes saved again afterwards are stored again.
    await saveDraft('global', 'abc', { name: 'p', files });
    expect(
      Array.from((await loadDraft('global', 'abc')).files[0].bytes),
    ).toEqual([1]);
  });

  it('returns null and skips corrupt entries instead of throwing', async () => {
    localStorage.setItem('engine-ui:model-draft:global:broken', 'not json{');
    expect(await loadDraft('global', 'broken')).toBeNull();
    expect(listDrafts('global')).toEqual([]);
  });
});

describe('modelDrafts - registered model state', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("round-trips a registered model's editor state, including bytes stored via IndexedDB", async () => {
    await saveModelState('global', 'transport', {
      files: [
        { name: 'main.gms', kind: 'text', content: 'x = 1;' },
        { name: 'data.gdx', kind: 'gdx', bytes: new Uint8Array([1, 2, 3]) },
      ],
      activeName: 'main.gms',
      clArgs: 'lo=3',
    });

    const loaded = await loadModelState('global', 'transport');
    expect(loaded.activeName).toBe('main.gms');
    expect(loaded.clArgs).toBe('lo=3');
    expect(loaded.files[0]).toEqual({
      name: 'main.gms',
      kind: 'text',
      content: 'x = 1;',
    });
    expect(Array.from(loaded.files[1].bytes)).toEqual([1, 2, 3]);
  });

  it('returns null when no state has been persisted for a model yet', async () => {
    expect(await loadModelState('global', 'nope')).toBeNull();
  });

  it("keeps a registered model's state separate from an unregistered draft of the same name", async () => {
    await saveDraft('global', 'transport', { name: 'draft copy', files: [] });
    await saveModelState('global', 'transport', {
      files: [{ name: 'main.gms', kind: 'text', content: 'model copy' }],
    });

    expect((await loadDraft('global', 'transport')).files).toEqual([]);
    expect((await loadModelState('global', 'transport')).files).toEqual([
      { name: 'main.gms', kind: 'text', content: 'model copy' },
    ]);
  });

  it('is invisible to the draft-listing view (see Models.jsx), unlike an actual local draft', async () => {
    await saveModelState('global', 'transport', {
      files: [{ name: 'main.gms', kind: 'text', content: 'model copy' }],
    });

    expect(listDrafts('global')).toEqual([]);
  });

  it("deletes a model's state along with its blob store entry", async () => {
    await saveModelState('global', 'transport', {
      files: [
        { name: 'data.gdx', kind: 'gdx', bytes: new Uint8Array([1, 2, 3, 4]) },
      ],
    });

    await deleteModelState('global', 'transport');

    expect(await loadModelState('global', 'transport')).toBeNull();
    expect(
      await modelDraftBlobs.getBlob(
        'global',
        'model-state:transport',
        'data.gdx',
      ),
    ).toBeNull();
  });

  it("keeps model a:b's blobs when model a is saved", async () => {
    const gdx = { name: 'data.gdx', kind: 'gdx' };
    await saveModelState('global', 'a:b', {
      files: [{ ...gdx, bytes: new Uint8Array([1, 2]) }],
    });
    await saveModelState('global', 'a', {
      files: [{ ...gdx, bytes: new Uint8Array([3]) }],
    });

    const loaded = await loadModelState('global', 'a:b');
    expect(Array.from(loaded.files[0].bytes)).toEqual([1, 2]);
  });

  it('prunes state for models no longer in the given existing-names list, and leaves the rest', async () => {
    await saveModelState('global', 'kept', { files: [] });
    await saveModelState('global', 'stale', { files: [] });
    await saveModelState('global', 'edited', { files: [], dirty: true });
    await saveModelState('other', 'stale', { files: [] });

    pruneModelStates('global', ['kept']);
    await Promise.resolve();

    expect(await loadModelState('global', 'kept')).not.toBeNull();
    await vi.waitFor(async () =>
      expect(await loadModelState('global', 'stale')).toBeNull(),
    );
    // Unsaved edits aren't lost, e.g. to an incomplete model list.
    expect(await loadModelState('global', 'edited')).not.toBeNull();
    // A same-named model in a different namespace is untouched.
    expect(await loadModelState('other', 'stale')).not.toBeNull();
  });

  it('lists the names of every model with unsaved (dirty) local state in a namespace, without touching their files/blobs', async () => {
    await saveModelState('global', 'transport', { files: [], dirty: true });
    await saveModelState('global', 'diet', { files: [], dirty: true });
    await saveModelState('other', 'transport', { files: [], dirty: true });

    expect(listUnsavedModelStateNames('global')).toEqual(
      new Set(['transport', 'diet']),
    );
    expect(listUnsavedModelStateNames('other')).toEqual(new Set(['transport']));
  });

  it('excludes a model whose local state exists but is no longer dirty (e.g. resumed right after a save)', async () => {
    await saveModelState('global', 'transport', { files: [], dirty: true });
    await saveModelState('global', 'diet', { files: [], dirty: false });

    expect(listUnsavedModelStateNames('global')).toEqual(
      new Set(['transport']),
    );
    // The local copy is still there - just no longer flagged as unsaved.
    expect(await loadModelState('global', 'diet')).not.toBeNull();
  });

  it('returns an empty set for a namespace with no local model state', () => {
    expect(listUnsavedModelStateNames('nowhere')).toEqual(new Set());
  });

  it('drops a model from the listed names once its local state is deleted', async () => {
    await saveModelState('global', 'transport', { files: [], dirty: true });
    expect(listUnsavedModelStateNames('global')).toEqual(
      new Set(['transport']),
    );

    await deleteModelState('global', 'transport');

    expect(listUnsavedModelStateNames('global')).toEqual(new Set());
  });
});
