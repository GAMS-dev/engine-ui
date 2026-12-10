import axios from 'axios';
import JSZip from 'jszip';
import { Layers } from 'lucide-react';

// Without a final period, which the messages that include it add.
const errorMessage = (err) => String(err?.message).replace(/\.$/, '');

// As errorMessage, but prefers the server's message.
const getResponseError = (err) => {
  if (!navigator.onLine) {
    return 'You are not connected to the internet';
  }
  const message = err.response?.data?.message;
  return message && typeof message === 'string'
    ? message.replace(/\.$/, '')
    : errorMessage(err);
};
const formatDecimal = (val) =>
  new Intl.NumberFormat('en-US', { style: 'decimal' }).format(val);

const MAX_ZIP_FILE_COUNT = 500;
// Also the most the editor loads per file (job outputs can be GBs and would
// hang the tab): a bigger one couldn't be zipped back for Run/Save anyway.
export const MAX_ZIP_TOTAL_SIZE = 100e6;

const zipFiles = (filesToZip) => {
  if (!JSZip.support.blob) {
    return Promise.reject(
      new EvalError('Your browser does not support zipping files.'),
    );
  }
  if (filesToZip.length > MAX_ZIP_FILE_COUNT) {
    return Promise.reject(
      new EvalError(
        `Engine UI does not support zipping more than ${MAX_ZIP_FILE_COUNT} individual files.`,
      ),
    );
  }
  let accumulatedFileSize = 0;
  for (let i = 0; i < filesToZip.length; i++) {
    accumulatedFileSize += filesToZip[i].size;
  }
  if (accumulatedFileSize > MAX_ZIP_TOTAL_SIZE) {
    return Promise.reject(
      new EvalError(
        `Engine UI does not support zipping files larger than ${formatFileSize(MAX_ZIP_TOTAL_SIZE)} in total.`,
      ),
    );
  }
  const dataZip = new JSZip();
  for (let i = 0; i < filesToZip.length; i++) {
    const f = filesToZip[i];
    dataZip.file(f.name, f);
  }
  return dataZip.generateAsync({ type: 'blob', platform: 'UNIX' });
};

// For upload forms, where the user can zip the files themselves instead.
const zipAsync = (filesToZip) =>
  zipFiles(filesToZip).catch((err) => {
    if (err instanceof EvalError) {
      throw new EvalError(
        `${err.message} Please zip the files first and try to upload the zip archive instead.`,
      );
    }
    throw err;
  });

const classifyFileBytes = (name, bytes) => {
  try {
    const content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return { name, kind: 'text', content };
  } catch {
    return {
      name,
      kind: name.toLowerCase().endsWith('.gdx') ? 'gdx' : 'binary',
      bytes,
    };
  }
};

// Rejects anything that is not a plain relative path, so a name (typed or
// from a crafted zip) can't escape the model folder.
const isSafeFilePath = (name) => {
  if (!name || name.includes('\\') || name.startsWith('/')) {
    return false;
  }
  return name
    .split('/')
    .every((seg) => seg !== '' && seg !== '.' && seg !== '..');
};

// Indexes of the `sizes` to load, smallest first, up to MAX_ZIP_TOTAL_SIZE in
// total: more couldn't be zipped back for Run/Save, and could hang the tab.
const pickLoadable = (sizes) => {
  const loadable = new Set();
  let total = 0;
  sizes
    .map((size, i) => [size ?? 0, i])
    .sort((a, b) => a[0] - b[0])
    .forEach(([size, i]) => {
      if (total + size <= MAX_ZIP_TOTAL_SIZE) {
        total += size;
        loadable.add(i);
      }
    });
  return loadable;
};

const oversized = (name, size) => ({ name, kind: 'oversized', size });

const unzipArchive = async (blob) => {
  const zip = await JSZip.loadAsync(blob);
  const entries = Object.values(zip.files)
    .filter((entry) => !entry.dir)
    // Some (Windows) zip writers use `\` as path separator.
    .map((entry) => ({ entry, name: entry.name.replace(/\\/g, '/') }))
    .filter(({ name }) => isSafeFilePath(name));
  // `_data` is private JSZip API, but the only way to get the size
  // without decompressing.
  const sizes = entries.map(({ entry }) => entry._data?.uncompressedSize);
  const loadable = pickLoadable(sizes);
  const files = [];
  for (const [i, { entry, name }] of entries.entries()) {
    files.push(
      loadable.has(i)
        ? classifyFileBytes(name, await entry.async('uint8array'))
        : oversized(name, sizes[i]),
    );
  }
  return files;
};

// Dropped folders report each file's location as relativePath/path (with a
// leading "/" or "./"); `.name` is only the bare filename.
const editorEntryNameFromFile = (file) =>
  (
    file.relativePath ||
    file.path ||
    file.webkitRelativePath ||
    file.name
  ).replace(/^\.?\/+/, '');

// A single dropped .zip is expanded (kept as one binary entry if it isn't a
// valid zip).
const filesToEditorEntries = async (acceptedFiles) => {
  if (
    acceptedFiles.length === 1 &&
    acceptedFiles[0].name.toLowerCase().endsWith('.zip')
  ) {
    try {
      return await unzipArchive(acceptedFiles[0]);
    } catch {
      const bytes = new Uint8Array(await acceptedFiles[0].arrayBuffer());
      return [{ name: acceptedFiles[0].name, kind: 'binary', bytes }];
    }
  }
  const entries = acceptedFiles
    .map((file) => ({ file, name: editorEntryNameFromFile(file) }))
    .filter(({ name }) => isSafeFilePath(name));
  const loadable = pickLoadable(entries.map(({ file }) => file.size));
  return Promise.all(
    entries.map(async ({ file, name }, i) =>
      loadable.has(i)
        ? classifyFileBytes(name, new Uint8Array(await file.arrayBuffer()))
        : oversized(name, file.size),
    ),
  );
};

const splitPath = (name) => {
  const idx = name.lastIndexOf('/');
  return idx === -1
    ? { dir: '', base: name }
    : { dir: name.slice(0, idx), base: name.slice(idx + 1) };
};

// Makes each directory's files contiguous, keeping first-appearance order.
const groupFilesByDirectory = (files) => {
  const dirOrder = [];
  const byDir = new Map();
  files.forEach((f) => {
    const { dir } = splitPath(f.name);
    if (!byDir.has(dir)) {
      byDir.set(dir, []);
      dirOrder.push(dir);
    }
    byDir.get(dir).push(f);
  });
  return dirOrder.flatMap((dir) => byDir.get(dir));
};

// Merges `incoming` into `prev` by name (last wins), keeping existing order.
// A new file whose folder already has files is inserted after that folder's
// last existing file (in incoming order) so a folder never splits into two runs.
const mergeEditorFiles = (prev, incoming) => {
  const byName = new Map(prev.map((f) => [f.name, f]));
  const newNames = new Set(
    incoming.filter((entry) => !byName.has(entry.name)).map((e) => e.name),
  );
  incoming.forEach((entry) => byName.set(entry.name, entry));
  const existing = [...byName.values()].filter((f) => !newNames.has(f.name));

  const insertAfter = new Map();
  existing.forEach((f, i) => {
    const dir = splitPath(f.name).dir;
    if (dir !== '') {
      insertAfter.set(dir, i + 1);
    }
  });

  const queuedAt = new Map();
  const appended = [];
  incoming.forEach((entry) => {
    if (!newNames.has(entry.name)) {
      return;
    }
    const dir = splitPath(entry.name).dir;
    const at = dir === '' ? undefined : insertAfter.get(dir);
    if (at === undefined) {
      appended.push(entry);
      return;
    }
    if (!queuedAt.has(at)) {
      queuedAt.set(at, []);
    }
    queuedAt.get(at).push(entry);
  });

  const merged = [];
  existing.forEach((f, i) => {
    merged.push(f);
    if (queuedAt.has(i + 1)) {
      merged.push(...queuedAt.get(i + 1));
    }
  });
  merged.push(...groupFilesByDirectory(appended));
  return merged;
};

// False for placeholders of files whose bytes aren't in memory.
const isContentAvailable = (f) => f.kind !== 'oversized' && !f.omitted;

// Excluded files are left out of Run/Save uploads.
const includedFiles = (files) => (files ?? []).filter((f) => !f.excluded);

// Converts the editor's files into one upload blob; a lone .zip is passed through.
const filesToZipBlob = (files) => {
  const missing = files.find((f) => !isContentAvailable(f));
  if (missing) {
    const reason = missing.omitted
      ? "couldn't be restored from this browser's storage"
      : `(${formatFileSize(missing.size)}) wasn't loaded, as it's too large (over ${formatFileSize(MAX_ZIP_TOTAL_SIZE)}, alone or with the other files)`;
    return Promise.reject(
      new EvalError(
        `"${missing.name}" ${reason}. Exclude it before running or saving.`,
      ),
    );
  }
  const fileObjs = files.map((f) =>
    f.kind === 'text'
      ? new File([f.content], f.name)
      : new File([f.bytes], f.name),
  );
  if (
    fileObjs.length === 1 &&
    files[0].kind !== 'text' &&
    fileObjs[0].name.toLowerCase().endsWith('.zip')
  ) {
    return Promise.resolve(fileObjs[0]);
  }
  return zipFiles(fileObjs);
};

const isActiveJob = (status) =>
  status < 10 && (status === -2 || status === -10 || status >= 0);

const calcRemainingQuotaInternal = (
  quotaObj,
  quotaKey,
  usedKey,
  noQuotaVal = Infinity,
) =>
  Math.min(
    ...quotaObj.map(
      (el) => (el[quotaKey] == null ? noQuotaVal : el[quotaKey]) - el[usedKey],
    ),
  );

const calcRemainingQuota = (data, noQuotaVal = Infinity) => ({
  volume: calcRemainingQuotaInternal(
    data,
    'volume_quota',
    'volume_used',
    noQuotaVal,
  ),
  disk: calcRemainingQuotaInternal(data, 'disk_quota', 'disk_used', noQuotaVal),
});
const getQuotaWarningMessage = (quotaWarningData, quotaFormattingFn) => {
  const remainingQuota = calcRemainingQuota(quotaWarningData);
  const remainingVolumeStr = quotaFormattingFn(remainingQuota.volume);
  const remainingDiskStr = formatFileSize(remainingQuota.disk);
  return (
    <>
      <strong>Quota warning</strong>
      {Number.isFinite(remainingQuota.volume) ? (
        <div>
          Remaining <span className="fst-italic">volume</span> quota:{' '}
          {remainingVolumeStr}
        </div>
      ) : (
        <></>
      )}
      {Number.isFinite(remainingQuota.disk) ? (
        <>
          Remaining <span className="fst-italic">disk</span> quota:{' '}
          {remainingDiskStr}
        </>
      ) : (
        <></>
      )}
    </>
  );
};
const mergeSortedArrays = (arraysToMerge, comparisonFunction) => {
  const mergeInner = (arrL, arrR, comparisonFunction) => {
    if (arrR == null) {
      return arrL;
    }
    const arrLen = arrL.length + arrR.length;
    const retArr = new Array(arrLen);
    let ptrL = 0;
    let ptrR = 0;
    while (ptrL + ptrR < arrLen) {
      if (
        ptrL < arrL.length &&
        (ptrR === arrR.length ||
          comparisonFunction(arrL[ptrL], arrR[ptrR]) <= 0)
      ) {
        retArr[ptrL + ptrR] = arrL[ptrL];
        ptrL++;
      } else {
        retArr[ptrL + ptrR] = arrR[ptrR];
        ptrR++;
      }
    }
    return retArr;
  };
  if (arraysToMerge.length === 0) {
    return [];
  }
  while (arraysToMerge.length > 1) {
    let arrTmp = [];
    for (let i = 0; i < arraysToMerge.length; i += 2) {
      arrTmp.push(
        mergeInner(arraysToMerge[i], arraysToMerge[i + 1], comparisonFunction),
      );
    }
    arraysToMerge = arrTmp;
  }
  return arraysToMerge[0];
};

// Unit is chosen after rounding.
const formatFileSize = (fileSize, { binary = false, decimals = 2 } = {}) => {
  if (!Number.isFinite(fileSize)) {
    return new Intl.NumberFormat('en-US', { style: 'decimal' }).format(
      fileSize,
    );
  }
  const base = binary ? 1024 : 1e3;
  const units = binary ? ['KiB', 'MiB', 'GiB'] : ['KB', 'MB', 'GB'];
  let value = fileSize / base;
  let unitIdx = 0;
  while (
    unitIdx < units.length - 1 &&
    Number(value.toFixed(decimals)) >= base
  ) {
    value /= base;
    unitIdx += 1;
  }
  return `${value.toFixed(decimals)}${units[unitIdx]}`;
};

const getInstanceData = async (server, username) => {
  const instancePoolDataPromise = axios.get(
    `${server}/usage/pools/${encodeURIComponent(username)}`,
  );
  const instanceDataPromise = axios.get(
    `${server}/usage/instances/${encodeURIComponent(username)}`,
  );
  const defaultInstanceDataPromise = axios.get(
    `${server}/usage/instances/${encodeURIComponent(username)}/default`,
  );
  const defaultInstanceData = await defaultInstanceDataPromise;
  const instanceData = await instanceDataPromise;
  const instancePoolData = await instancePoolDataPromise;
  const availableInstancesTmp = instanceData.data.instances_available
    .concat(
      instancePoolData.data.instance_pools_available.map((el) => ({
        ...el,
        is_pool: true,
      })),
    )
    .sort((a, b) => ('' + a.label).localeCompare(b.label));
  return {
    instances: availableInstancesTmp,
    default: defaultInstanceData.data.default_instance?.label,
    rawResourceRequestsAllowed:
      instanceData.data.instances_inherited_from == null,
    inheritedFrom: instanceData.data.instances_inherited_from,
    defaultInheritedFrom: defaultInstanceData.data.default_inherited_from,
  };
};
const formatInstanceSpecsParts = (instance, multiplierUnit) => ({
  label: instance.label,
  specs: `${instance.cpu_request} vCPU, ${formatDecimal(instance.memory_request)} MiB RAM, ${formatDecimal(instance.multiplier)}${multiplierUnit}`,
});
const formatInstanceSpecs = (instance, multiplierUnit) => {
  const { label, specs } = formatInstanceSpecsParts(instance, multiplierUnit);
  return `${label} (${specs})`;
};
const formatInstancesSelectInput = (instances, multiplierUnit) => {
  return instances
    .filter((instance) => instance.cancelling !== true)
    .map((instance) => ({
      value: instance.label,
      multiplier: instance.multiplier,
      isPool: instance.is_pool === true,
      label:
        instance.is_pool === true ? (
          <>
            <Layers size={12} />
            <span style={{ paddingLeft: '5px' }}>
              {formatInstanceSpecs(
                Object.assign(instance.instance, { label: instance.label }),
                multiplierUnit,
              )}
            </span>
          </>
        ) : (
          formatInstanceSpecs(instance, multiplierUnit)
        ),
    }))
    .sort((a, b) => ('' + a.label).localeCompare(b.label));
};
const formatDurationString = (duration) => {
  if (duration > 3600) {
    return `${formatDecimal(duration / 3600)}h`;
  }
  return `${formatDecimal(duration)}s`;
};
const getEventsString = (events, parameterized_events) => {
  let eventsStr = events == null ? '' : events.join(',');
  if (parameterized_events?.length > 0) {
    eventsStr +=
      (eventsStr === '' ? '' : ',') +
      parameterized_events
        .map((el) => `${el.event}=${el.parameters.join(',')}`)
        .join(',');
  }
  return eventsStr;
};
const urlB64ToUint8Array = (base64String) => {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
};
const getRandomInt = (max) => {
  return Math.floor(Math.random() * max);
};
// '' means "leave job_executable unset", i.e. Engine's default: gams.
const jobExecutableForRunFile = (runFileName) =>
  (runFileName ?? '').trim().toLowerCase().endsWith('.py') ? 'python' : '';
// `my.model.gms` -> `my.model`. A leading dot is not a separator, so a
// dotfile keeps its whole name.
const stripFileExtension = (fileName) => {
  const name = fileName ?? '';
  const lastDot = name.lastIndexOf('.');
  return lastDot > 0 ? name.slice(0, lastDot) : name;
};
// Entry point to pre-fill from dropped files, extension kept verbatim.
// .gms beats .py (a .py beside a model is usually a helper script); for
// anything else (e.g. a zip we can't look inside) it guesses <name>.gms.
const deriveRunFileName = (fileNames) => {
  const named = (extension) => (name) => name.toLowerCase().endsWith(extension);
  return (
    fileNames.find(named('.gms')) ??
    fileNames.find(named('.py')) ??
    `${stripFileExtension(fileNames[0])}.gms`
  );
};
// Corrupted/malformed JSON in localStorage (a stale value from an older app
// version, manual tampering, another script writing to the same key, ...)
// would otherwise throw synchronously out of a provider's initial render,
// whitescreening the whole app until the user manually clears storage.
const getLocalStorageJSON = (key) => {
  try {
    return JSON.parse(localStorage.getItem(key));
  } catch {
    return null;
  }
};
const isMobileDevice = function () {
  let check = false;
  (function (a) {
    if (
      /(android|bb\d+|meego).+mobile|avantgo|bada\/|blackberry|blazer|compal|elaine|fennec|hiptop|iemobile|ip(hone|od)|iris|kindle|lge |maemo|midp|mmp|mobile.+firefox|netfront|opera m(ob|in)i|palm( os)?|phone|p(ixi|re)\/|plucker|pocket|psp|series(4|6)0|symbian|treo|up\.(browser|link)|vodafone|wap|windows ce|xda|xiino|android|ipad|playbook|silk/i.test(
        a,
      ) ||
      /1207|6310|6590|3gso|4thp|50[1-6]i|770s|802s|a wa|abac|ac(er|oo|s-)|ai(ko|rn)|al(av|ca|co)|amoi|an(ex|ny|yw)|aptu|ar(ch|go)|as(te|us)|attw|au(di|-m|r |s )|avan|be(ck|ll|nq)|bi(lb|rd)|bl(ac|az)|br(e|v)w|bumb|bw-(n|u)|c55\/|capi|ccwa|cdm-|cell|chtm|cldc|cmd-|co(mp|nd)|craw|da(it|ll|ng)|dbte|dc-s|devi|dica|dmob|do(c|p)o|ds(12|-d)|el(49|ai)|em(l2|ul)|er(ic|k0)|esl8|ez([4-7]0|os|wa|ze)|fetc|fly(-|_)|g1 u|g560|gene|gf-5|g-mo|go(\.w|od)|gr(ad|un)|haie|hcit|hd-(m|p|t)|hei-|hi(pt|ta)|hp( i|ip)|hs-c|ht(c(-| |_|a|g|p|s|t)|tp)|hu(aw|tc)|i-(20|go|ma)|i230|iac( |-|\/)|ibro|idea|ig01|ikom|im1k|inno|ipaq|iris|ja(t|v)a|jbro|jemu|jigs|kddi|keji|kgt( |\/)|klon|kpt |kwc-|kyo(c|k)|le(no|xi)|lg( g|\/(k|l|u)|50|54|-[a-w])|libw|lynx|m1-w|m3ga|m50\/|ma(te|ui|xo)|mc(01|21|ca)|m-cr|me(rc|ri)|mi(o8|oa|ts)|mmef|mo(01|02|bi|de|do|t(-| |o|v)|zz)|mt(50|p1|v )|mwbp|mywa|n10[0-2]|n20[2-3]|n30(0|2)|n50(0|2|5)|n7(0(0|1)|10)|ne((c|m)-|on|tf|wf|wg|wt)|nok(6|i)|nzph|o2im|op(ti|wv)|oran|owg1|p800|pan(a|d|t)|pdxg|pg(13|-([1-8]|c))|phil|pire|pl(ay|uc)|pn-2|po(ck|rt|se)|prox|psio|pt-g|qa-a|qc(07|12|21|32|60|-[2-7]|i-)|qtek|r380|r600|raks|rim9|ro(ve|zo)|s55\/|sa(ge|ma|mm|ms|ny|va)|sc(01|h-|oo|p-)|sdk\/|se(c(-|0|1)|47|mc|nd|ri)|sgh-|shar|sie(-|m)|sk-0|sl(45|id)|sm(al|ar|b3|it|t5)|so(ft|ny)|sp(01|h-|v-|v )|sy(01|mb)|t2(18|50)|t6(00|10|18)|ta(gt|lk)|tcl-|tdg-|tel(i|m)|tim-|t-mo|to(pl|sh)|ts(70|m-|m3|m5)|tx-9|up(\.b|g1|si)|utst|v400|v750|veri|vi(rg|te)|vk(40|5[0-3]|-v)|vm40|voda|vulc|vx(52|53|60|61|70|80|81|83|85|98)|w3c(-| )|webc|whit|wi(g |nc|nw)|wmlb|wonu|x700|yas-|your|zeto|zte-/i.test(
        a.substr(0, 4),
      )
    )
      check = true;
  })(navigator.userAgent || navigator.vendor || window.opera);
  return check;
};

const splitCommaList = (value) =>
  value
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);

// Detached, so its click never reaches document-level click listeners. The URL
// is revoked later: Safari may start the download only after the click.
const downloadBlob = (blob, filename) => {
  const url = window.URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => window.URL.revokeObjectURL(url), 60_000);
};

const MAX_EDITOR_DOWNLOAD_SIZE = 500e6;

// Downloads and unzips an archive, reporting `onProgress({ loaded, total,
// extracting })`. Stops once the announced size or the bytes received (held
// in memory) exceed MAX_EDITOR_DOWNLOAD_SIZE.
const fetchArchiveFiles = async (url, { onProgress, signal } = {}) => {
  // Follows `signal` without AbortSignal.any, which needs Safari 17.4.
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal?.aborted) {
    abort();
  } else {
    signal?.addEventListener('abort', abort, { once: true });
  }
  let tooLarge;
  try {
    const { data } = await axios.get(url, {
      responseType: 'blob',
      signal: controller.signal,
      onDownloadProgress: ({ loaded, total }) => {
        if (Math.max(loaded, total ?? 0) > MAX_EDITOR_DOWNLOAD_SIZE) {
          const max = formatFileSize(MAX_EDITOR_DOWNLOAD_SIZE);
          tooLarge = new Error(
            `The archive is ${total > MAX_EDITOR_DOWNLOAD_SIZE ? formatFileSize(total) : `over ${max}`}, but the editor opens at most ${max}`,
          );
          controller.abort();
        } else {
          // A compressed transfer may count decoded bytes against the
          // encoded total, so that total says nothing about progress.
          onProgress?.({ loaded, total: total >= loaded ? total : undefined });
        }
      },
    });
    onProgress?.({ extracting: true });
    return await unzipArchive(data);
  } catch (err) {
    throw tooLarge ?? err;
  } finally {
    signal?.removeEventListener('abort', abort);
  }
};

// Whether `job`'s model was uploaded before the job was submitted. TODO:
// submission isn't when the model is extracted, so this can give false
// positives; the start time from /usage would be exact.
const isModelUnchangedSinceJob = async (server, job, config) => {
  const { data } = await axios.get(
    `${server}/namespaces/${encodeURIComponent(job.namespace)}`,
    {
      ...config,
      params: { model: job.model },
      headers: { 'X-Fields': 'upload_date' },
    },
  );
  return (
    data.length === 1 &&
    Date.parse(data[0].upload_date) < Date.parse(job.submitted_at)
  );
};

const draftEditorPath = (namespace, draftId) =>
  `/models/${encodeURIComponent(namespace)}/drafts/${encodeURIComponent(draftId)}/editor`;

// Omit `model` for a new model. Its path is under drafts/ (whose ids are
// UUIDs), so it can't match a model's path, e.g. one named "new".
const modelEditorPath = (namespace, model) =>
  model == null
    ? draftEditorPath(namespace, 'new')
    : `/models/${encodeURIComponent(namespace)}/${encodeURIComponent(model)}/editor`;

export {
  errorMessage,
  fetchArchiveFiles,
  isModelUnchangedSinceJob,
  isContentAvailable,
  includedFiles,
  downloadBlob,
  splitCommaList,
  modelEditorPath,
  draftEditorPath,
  zipAsync,
  unzipArchive,
  isSafeFilePath,
  filesToEditorEntries,
  splitPath,
  mergeEditorFiles,
  groupFilesByDirectory,
  filesToZipBlob,
  isActiveJob,
  getResponseError,
  calcRemainingQuota,
  mergeSortedArrays,
  formatFileSize,
  getInstanceData,
  formatInstancesSelectInput,
  getEventsString,
  urlB64ToUint8Array,
  getRandomInt,
  isMobileDevice,
  getLocalStorageJSON,
  getQuotaWarningMessage,
  formatDurationString,
  formatInstanceSpecs,
  formatInstanceSpecsParts,
  formatDecimal,
  jobExecutableForRunFile,
  deriveRunFileName,
  stripFileExtension,
};
