import { putBlob, getBlob, deleteBlobsForDraft } from '../util/modelDraftBlobs';

describe('modelDraftBlobs', () => {
  it('round-trips bytes for a given namespace/draft/file', async () => {
    const bytes = new Uint8Array([1, 2, 3, 4, 5]);
    await putBlob('ns1', 'draft-1', 'data.gdx', bytes);

    const loaded = await getBlob('ns1', 'draft-1', 'data.gdx');
    expect(Array.from(loaded)).toEqual([1, 2, 3, 4, 5]);
  });

  it('returns null for a blob that was never stored', async () => {
    expect(await getBlob('ns1', 'draft-1', 'missing.gdx')).toBeNull();
  });

  it('overwrites a blob stored under the same key', async () => {
    await putBlob('ns1', 'draft-1', 'data.gdx', new Uint8Array([1]));
    await putBlob('ns1', 'draft-1', 'data.gdx', new Uint8Array([2, 3]));

    expect(Array.from(await getBlob('ns1', 'draft-1', 'data.gdx'))).toEqual([
      2, 3,
    ]);
  });

  it('keeps blobs from different drafts (even in the same namespace) independent', async () => {
    await putBlob('ns1', 'draft-1', 'data.gdx', new Uint8Array([1]));
    await putBlob('ns1', 'draft-2', 'data.gdx', new Uint8Array([2]));

    expect(Array.from(await getBlob('ns1', 'draft-1', 'data.gdx'))).toEqual([
      1,
    ]);
    expect(Array.from(await getBlob('ns1', 'draft-2', 'data.gdx'))).toEqual([
      2,
    ]);
  });

  it("deletes every blob for a draft without touching other drafts' blobs", async () => {
    await putBlob('ns1', 'draft-1', 'a.gdx', new Uint8Array([1]));
    await putBlob('ns1', 'draft-1', 'b.gdx', new Uint8Array([2]));
    await putBlob('ns1', 'draft-2', 'a.gdx', new Uint8Array([3]));

    await deleteBlobsForDraft('ns1', 'draft-1');

    expect(await getBlob('ns1', 'draft-1', 'a.gdx')).toBeNull();
    expect(await getBlob('ns1', 'draft-1', 'b.gdx')).toBeNull();
    expect(Array.from(await getBlob('ns1', 'draft-2', 'a.gdx'))).toEqual([3]);
  });
});
