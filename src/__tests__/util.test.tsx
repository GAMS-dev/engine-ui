import JSZip from 'jszip';
import {
  downloadBlob,
  zipAsync,
  jobExecutableForRunFile,
  deriveRunFileName,
  stripFileExtension,
  formatFileSize,
  unzipArchive,
  filesToZipBlob,
  filesToEditorEntries,
  mergeEditorFiles,
  isSafeFilePath,
  MAX_ZIP_TOTAL_SIZE,
} from '../util/util.jsx';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

declare global {
  var JSZip: typeof import('jszip');
}

describe('zipAsync', () => {
  const blobSupport = JSZip.support.blob;

  beforeEach(() => {
    globalThis.JSZip = JSZip;
  });

  afterEach(() => {
    globalThis.JSZip.support.blob = blobSupport;
    vi.restoreAllMocks();
  });

  it('should reject if JSZip does not support blobs', async () => {
    globalThis.JSZip.support.blob = false;

    await expect(zipAsync([])).rejects.toThrow(EvalError);
    await expect(zipAsync([])).rejects.toThrow(
      'Your browser does not support zipping files',
    );
  });

  it('should reject if more than 500 files are provided', async () => {
    globalThis.JSZip.support.blob = true;
    const files = Array.from({ length: 501 }, (_, i) => ({
      name: `file${i}.txt`,
      size: 1000,
    }));

    await expect(zipAsync(files)).rejects.toThrow(EvalError);
    await expect(zipAsync(files)).rejects.toThrow(
      'Engine UI does not support zipping more than 500 individual files. Please zip the files first',
    );
  });

  it('should reject if total file size exceeds 100MB', async () => {
    globalThis.JSZip.support.blob = true;
    const files = [{ name: 'bigfile.txt', size: 100e6 + 1 }];

    await expect(zipAsync(files)).rejects.toThrow(EvalError);
    await expect(zipAsync(files)).rejects.toThrow(
      'Engine UI does not support zipping files larger than 100.00MB in total. Please zip the files first',
    );
  });

  it('should successfully zip files when within limits', async () => {
    globalThis.JSZip.support.blob = true;
    const files = [
      new File(['Hello World'], 'file1.txt', { type: 'text/plain' }),
      new File(['Hello World'], 'file2.txt', { type: 'text/plain' }),
    ];
    const zipBlob = await zipAsync(files);

    expect(zipBlob).toBeInstanceOf(Blob);
  });

  it('should call generateAsync with correct options', async () => {
    globalThis.JSZip.support.blob = true;
    const files = [
      new File(['Hello World'], 'test.txt', { type: 'text/plain' }),
    ];

    const spy = vi
      .spyOn(JSZip.prototype, 'generateAsync')
      .mockResolvedValue(new Blob());

    await zipAsync(files);

    expect(spy).toHaveBeenCalledWith({
      type: 'blob',
      platform: 'UNIX',
    });
  });
});

describe('jobExecutableForRunFile', () => {
  it.each([
    ['solve.py', 'python'],
    ['Solve.PY', 'python'],
    ['  solve.py  ', 'python'],
  ])('runs %s with python', (runFileName, expected) => {
    expect(jobExecutableForRunFile(runFileName)).toBe(expected);
  });

  it.each([
    ['trnsport.gms'],
    ['model.zip'],
    ['pyproject.toml'],
    // A name that merely contains ".py" is not a Python entry point.
    ['not.python.gms'],
    [''],
    [undefined],
  ])(
    'leaves %s to Engine’s default executable (gams)',
    (runFileName?: string) => {
      expect(jobExecutableForRunFile(runFileName)).toBe('');
    },
  );
});

describe('deriveRunFileName', () => {
  it('keeps a dropped .py file as the run file rather than renaming it .gms', () => {
    expect(deriveRunFileName(['trnsport.py'])).toBe('trnsport.py');
  });

  it('keeps a dropped .gms file as-is', () => {
    expect(deriveRunFileName(['trnsport.gms'])).toBe('trnsport.gms');
  });

  it('prefers the .gms model when a Python helper script sits next to it', () => {
    expect(deriveRunFileName(['plot.py', 'trnsport.gms'])).toBe('trnsport.gms');
  });

  it('picks the entry point out of a pile of data files, whatever the drop order', () => {
    expect(deriveRunFileName(['data.inc', 'input.csv', 'trnsport.py'])).toBe(
      'trnsport.py',
    );
  });

  it('takes the first candidate when several of the same kind are dropped', () => {
    expect(deriveRunFileName(['a.py', 'b.py'])).toBe('a.py');
  });

  it('falls back to <name>.gms for an archive, whose contents it cannot inspect', () => {
    expect(deriveRunFileName(['trnsport.zip'])).toBe('trnsport.gms');
    expect(deriveRunFileName(['my.model.zip'])).toBe('my.model.gms');
  });

  it('matches an extension regardless of case', () => {
    expect(deriveRunFileName(['Trnsport.PY'])).toBe('Trnsport.PY');
  });
});

describe('stripFileExtension', () => {
  it.each([
    ['trnsport.py', 'trnsport'],
    ['trnsport.gms', 'trnsport'],
    ['trnsport.zip', 'trnsport'],
    // Only the final extension goes - the rest is part of the name.
    ['my.model.gms', 'my.model'],
    // Nothing to strip.
    ['trnsport', 'trnsport'],
    // A leading dot is not an extension separator.
    ['.env', '.env'],
    ['', ''],
  ])('turns %s into the model name %s', (fileName, expected) => {
    expect(stripFileExtension(fileName)).toBe(expected);
  });
});

describe('formatFileSize', () => {
  it.each([
    [1500, {}, '1.50KB'],
    [2.5e6, {}, '2.50MB'],
    [999996, {}, '1.00MB'],
    [1.45 * 1024 ** 3, { binary: true, decimals: 1 }, '1.4GiB'],
    [1023.96 * 1024 ** 2, { binary: true, decimals: 1 }, '1.0GiB'],
    [512 * 1024, { binary: true, decimals: 1 }, '512.0KiB'],
  ])('formats %d with %j as %s', (size, options, expected) => {
    expect(formatFileSize(size, options)).toBe(expected);
  });
});

describe('unzipArchive', () => {
  it('unzips a normal-sized entry into a classified file', async () => {
    const zip = new JSZip();
    zip.file('main.gms', 'x = 1;');
    const blob = await zip.generateAsync({ type: 'blob' });

    const files = await unzipArchive(blob);

    expect(files).toEqual([
      { name: 'main.gms', kind: 'text', content: 'x = 1;' },
    ]);
  });

  it('keeps a legitimately nested entry as one file, folder and all', async () => {
    const zip = new JSZip();
    zip.file('data/input.gms', 'x = 1;');
    const blob = await zip.generateAsync({ type: 'blob' });

    const files = await unzipArchive(blob);

    expect(files).toEqual([
      { name: 'data/input.gms', kind: 'text', content: 'x = 1;' },
    ]);
  });

  const mockZipEntries = (entries: Record<string, number | string>) => {
    const textEncoder = new TextEncoder();
    vi.spyOn(JSZip.prototype, 'loadAsync').mockResolvedValue({
      files: Object.fromEntries(
        Object.entries(entries).map(([name, contentOrSize]) => [
          name,
          {
            dir: false,
            name,
            _data: {
              uncompressedSize:
                typeof contentOrSize === 'number'
                  ? contentOrSize
                  : contentOrSize.length,
            },
            async: () => textEncoder.encode(String(contentOrSize)),
          },
        ]),
      ),
    } as unknown as JSZip);
  };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // JSZip can't create these entries itself, so loadAsync is mocked.
  it('drops an entry whose name tries to walk out of the archive via ".."', async () => {
    mockZipEntries({ 'main.gms': 'x = 1;', '../../evil.gms': 'rm -rf /' });

    const files = await unzipArchive(new Blob());

    expect(files).toEqual([
      { name: 'main.gms', kind: 'text', content: 'x = 1;' },
    ]);
  });

  it('normalizes backslash-separated entry names into nested folders', async () => {
    mockZipEntries({ 'data\\input.gms': 'x = 1;' });

    const files = await unzipArchive(new Blob());

    expect(files).toEqual([
      { name: 'data/input.gms', kind: 'text', content: 'x = 1;' },
    ]);
  });

  it('returns a placeholder instead of reading an entry over the size limit', async () => {
    mockZipEntries({
      'huge.gdx': MAX_ZIP_TOTAL_SIZE + 1,
      'limit.gdx': MAX_ZIP_TOTAL_SIZE,
    });

    const files = await unzipArchive(new Blob());

    expect(files[0]).toEqual({
      name: 'huge.gdx',
      kind: 'oversized',
      size: MAX_ZIP_TOTAL_SIZE + 1,
    });
    expect(files[1]).toMatchObject({ name: 'limit.gdx', kind: 'text' });
  });

  it('loads the smallest entries first and leaves the rest unloaded beyond the total limit', async () => {
    mockZipEntries({
      'big.gdx': MAX_ZIP_TOTAL_SIZE - 10,
      'main.gms': 'x = 1;',
      'data.gms': 20,
    });

    const files = await unzipArchive(new Blob());

    expect(files.map((f) => [f.name, f.kind])).toEqual([
      ['big.gdx', 'oversized'],
      ['main.gms', 'text'],
      ['data.gms', 'text'],
    ]);
  });
});

describe('isSafeFilePath', () => {
  it('accepts a plain file name', () => {
    expect(isSafeFilePath('main.gms')).toBe(true);
  });

  it('accepts a name nested in one or more folders', () => {
    expect(isSafeFilePath('data/input.gms')).toBe(true);
    expect(isSafeFilePath('data/sub/input.gms')).toBe(true);
  });

  it('rejects an empty name', () => {
    expect(isSafeFilePath('')).toBe(false);
  });

  it('rejects a name that tries to go up a directory', () => {
    expect(isSafeFilePath('../evil.gms')).toBe(false);
    expect(isSafeFilePath('data/../../evil.gms')).toBe(false);
  });

  it('rejects a bare "." segment', () => {
    expect(isSafeFilePath('./main.gms')).toBe(false);
  });

  it('rejects a leading slash (looks absolute)', () => {
    expect(isSafeFilePath('/main.gms')).toBe(false);
  });

  it('rejects a trailing or doubled slash (an empty path segment)', () => {
    expect(isSafeFilePath('data/')).toBe(false);
    expect(isSafeFilePath('data//main.gms')).toBe(false);
  });

  it('rejects a backslash', () => {
    expect(isSafeFilePath('data\\main.gms')).toBe(false);
  });
});

// react-dropzone reports a dropped folder's file location as `.relativePath`.
const droppedFile = (relativePath: string, content: string) => {
  const file = new File([content], relativePath.split('/').pop() as string, {
    type: 'text/plain',
  });
  Object.defineProperty(file, 'relativePath', { value: relativePath });
  return file;
};

describe('filesToEditorEntries', () => {
  it('keeps each dropped file as a plain top-level entry when nothing carries a folder path', async () => {
    const entries = await filesToEditorEntries([
      new File(['a'], 'a.gms', { type: 'text/plain' }),
      new File(['b'], 'b.gms', { type: 'text/plain' }),
    ]);

    expect(entries.map((f) => f.name)).toEqual(['a.gms', 'b.gms']);
  });

  it("preserves a dropped folder structure using each file's relativePath", async () => {
    const entries = await filesToEditorEntries([
      droppedFile('models/main.gms', 'x = 1;'),
      droppedFile('models/data/input.gms', 'y = 2;'),
    ]);

    expect(entries.map((f) => f.name)).toEqual([
      'models/main.gms',
      'models/data/input.gms',
    ]);
  });

  it('falls back to webkitRelativePath (as set by <input webkitdirectory>) when relativePath is absent', async () => {
    const file = new File(['x = 1;'], 'main.gms', { type: 'text/plain' });
    Object.defineProperty(file, 'webkitRelativePath', {
      value: 'models/main.gms',
    });

    const entries = await filesToEditorEntries([file]);

    expect(entries.map((f) => f.name)).toEqual(['models/main.gms']);
  });

  it('strips the leading slash a real dropped-folder entry reports its path with', async () => {
    const file = new File(['x = 1;'], 'main.gms', { type: 'text/plain' });
    Object.defineProperty(file, 'path', { value: '/models/main.gms' });

    const entries = await filesToEditorEntries([file]);

    expect(entries.map((f) => f.name)).toEqual(['models/main.gms']);
  });

  it('drops a file whose reported path would escape the model folder rather than trusting it blindly', async () => {
    const entries = await filesToEditorEntries([
      droppedFile('../evil.gms', 'x = 1;'),
    ]);

    expect(entries).toEqual([]);
  });

  it('leaves files beyond the total size limit unloaded', async () => {
    const huge = new File(['x'], 'huge.gdx');
    Object.defineProperty(huge, 'size', { value: MAX_ZIP_TOTAL_SIZE + 1 });

    const entries = await filesToEditorEntries([
      huge,
      new File(['x = 1;'], 'main.gms'),
    ]);

    expect(entries).toEqual([
      { name: 'huge.gdx', kind: 'oversized', size: MAX_ZIP_TOTAL_SIZE + 1 },
      { name: 'main.gms', kind: 'text', content: 'x = 1;' },
    ]);
  });
});

describe('mergeEditorFiles', () => {
  const f = (name: string) => ({ name, kind: 'text', content: '' });
  const names = (files: { name: string }[]) => files.map((file) => file.name);

  it('updates an existing entry by name in place, leaving every other entry exactly where it was', () => {
    const prev = [f('a.gms'), f('b.gms'), f('c.gms')];
    const incoming = [{ name: 'b.gms', kind: 'text', content: 'new' }];

    const merged = mergeEditorFiles(prev, incoming);

    expect(names(merged)).toEqual(['a.gms', 'b.gms', 'c.gms']);
    expect(merged[1].content).toBe('new');
  });

  it('appends a brand new root-level file at the end, same as before', () => {
    const prev = [f('a.gms'), f('b.gms')];
    const merged = mergeEditorFiles(prev, [f('c.gms')]);
    expect(names(merged)).toEqual(['a.gms', 'b.gms', 'c.gms']);
  });

  it("joins a new file's own existing folder group contiguously, instead of always landing at the very end", () => {
    // root.gms after the group catches a naive append.
    const prev = [f('out/a.gdx'), f('out/b.gdx'), f('root.gms')];
    const merged = mergeEditorFiles(prev, [f('out/c.gdx')]);

    expect(names(merged)).toEqual([
      'out/a.gdx',
      'out/b.gdx',
      'out/c.gdx',
      'root.gms',
    ]);
  });

  it('keeps multiple new files for the same existing folder in their own relative (incoming) order once joined', () => {
    const prev = [f('out/a.gdx'), f('root.gms')];
    const merged = mergeEditorFiles(prev, [f('out/c.gdx'), f('out/d.gdx')]);

    expect(names(merged)).toEqual([
      'out/a.gdx',
      'out/c.gdx',
      'out/d.gdx',
      'root.gms',
    ]);
  });

  it('does not try to group root-level files together - they land at the end, unreordered, same as always', () => {
    const prev = [f('out/a.gdx'), f('root1.gms')];
    const merged = mergeEditorFiles(prev, [f('root2.gms')]);

    expect(names(merged)).toEqual(['out/a.gdx', 'root1.gms', 'root2.gms']);
  });

  it('leaves several new files that together form a brand new folder alone - already contiguous, nothing to join yet', () => {
    const prev = [f('root.gms')];
    const merged = mergeEditorFiles(prev, [f('new/a.gdx'), f('new/b.gdx')]);

    expect(names(merged)).toEqual(['root.gms', 'new/a.gdx', 'new/b.gdx']);
  });

  it('keeps each new folder contiguous when subfolder files arrive interleaved', () => {
    const merged = mergeEditorFiles(
      [f('root.gms')],
      [f('src/a.gms'), f('src/sub/x.gms'), f('src/b.gms')],
    );

    expect(names(merged)).toEqual([
      'root.gms',
      'src/a.gms',
      'src/b.gms',
      'src/sub/x.gms',
    ]);
  });
  it('keeps new folders contiguous alongside files joining an existing one', () => {
    const merged = mergeEditorFiles(
      [f('src/a.gms'), f('root.gms')],
      [
        f('src/new.gms'),
        f('other/a.gms'),
        f('src/sub/x.gms'),
        f('other/b.gms'),
      ],
    );

    expect(names(merged)).toEqual([
      'src/a.gms',
      'src/new.gms',
      'root.gms',
      'other/a.gms',
      'other/b.gms',
      'src/sub/x.gms',
    ]);
  });
});

describe('filesToZipBlob', () => {
  it.each([
    [{ kind: 'oversized', size: MAX_ZIP_TOTAL_SIZE + 1 }, /too large/],
    [{ kind: 'gdx', size: 10, omitted: true }, /couldn't be restored/],
  ])(
    'rejects a placeholder that has no bytes (%o)',
    async (placeholder, reason) => {
      const files = [
        { name: 'main.gms', kind: 'text', content: 'x = 1;' },
        { name: 'huge.gdx', ...placeholder },
      ];

      await expect(filesToZipBlob(files)).rejects.toThrow(
        new RegExp(`"huge\\.gdx" .*${reason.source}`),
      );
    },
  );

  it('zips normally when no oversized files are present', async () => {
    const files = [{ name: 'main.gms', kind: 'text', content: 'x = 1;' }];

    const blob = await filesToZipBlob(files);

    expect(blob).toBeInstanceOf(Blob);
  });

  it('rejects too many files without the upload "zip first" advice', async () => {
    const files = Array.from({ length: 501 }, (_, i) => ({
      name: `file${i}.gms`,
      kind: 'text',
      content: 'x = 1;',
    }));

    await expect(filesToZipBlob(files)).rejects.toThrow(
      new EvalError(
        'Engine UI does not support zipping more than 500 individual files.',
      ),
    );
  });
});

describe('downloadBlob', () => {
  it('downloads via a detached link and revokes the URL later', () => {
    vi.useFakeTimers();
    window.URL.createObjectURL = vi.fn(() => 'blob:x');
    window.URL.revokeObjectURL = vi.fn();
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {});

    downloadBlob(new Blob(['a']), 'f.txt');
    const link = click.mock.contexts[0] as HTMLAnchorElement;
    expect(link.download).toBe('f.txt');
    expect(link.href).toBe('blob:x');
    expect(link.isConnected).toBe(false);
    expect(window.URL.revokeObjectURL).not.toHaveBeenCalled();

    vi.runAllTimers();
    expect(window.URL.revokeObjectURL).toHaveBeenCalledWith('blob:x');
    vi.useRealTimers();
  });
});
