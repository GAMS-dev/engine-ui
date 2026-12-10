import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useParams, useNavigate, useSearchParams } from 'react-router';
import axios from 'axios';
import { Button, Dropdown, Form, Modal, SplitButton } from 'react-bootstrap';
import {
  Download,
  MoreVertical,
  Play,
  RotateCcw,
  Save,
  Settings,
  Square,
  Trash2,
} from 'lucide-react';
import AuthContext from '../contexts/AuthContext';
import AlertContext from '../contexts/AlertContext';
import ServerInfoContext from '../contexts/ServerInfoContext';
import UserSettingsContext from '../contexts/UserSettingsContext';
import Select from './ThemedSelect';
import ClipLoader from './ThemedClipLoader';
import ConfirmModal from './ConfirmModal';
import ModelFileEditor from './ModelFileEditor';
import DownloadProgress from './DownloadProgress';
import { InexJSONSelector } from './InexJSONSelector';
import EnvironmentVariablesSelector from './EnvironmentVariablesSelector';
import JobAccessGroupsSelector from './JobAccessGroupsSelector';
import { MAX_ENV_VARS } from '../util/envVars';
import {
  draftScope,
  listDrafts,
  loadDraft,
  saveDraft,
  deleteDraft,
  loadModelState,
  saveModelState,
  deleteModelState,
} from '../util/modelDrafts';
import {
  fetchArchiveFiles,
  errorMessage,
  isModelUnchangedSinceJob,
  mergeEditorFiles,
  filesToZipBlob,
  getResponseError,
  getInstanceData,
  formatInstancesSelectInput,
  downloadBlob,
  modelEditorPath,
  draftEditorPath,
  isContentAvailable,
  includedFiles,
  stripFileExtension,
  jobExecutableForRunFile,
  deriveRunFileName,
  splitCommaList,
} from '../util/util';
import useResizableWidth from '../util/useResizableWidth';

const DRAFT_SAVE_DEBOUNCE_MS = 600;

// Must match .split-pane-fill's min-width and .split-divider's
// width in gams_bootstrap.scss.
const EDITOR_PANE_MIN_WIDTH = 300;
const SPLIT_DIVIDER_WIDTH = 9;

// A plain loop: several times faster than every() on large files.
const sameBytes = (a, b) => {
  if (!a || !b || a.length !== b.length) {
    return false;
  }
  if (a === b) {
    return true;
  }
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
};

// Oversized files (never loaded) are told apart by size only.
const sameContent = (a, b) =>
  a?.kind === b.kind &&
  (a.kind === 'text'
    ? a.content === b.content
    : a.kind === 'oversized'
      ? a.size === b.size
      : sameBytes(a.bytes, b.bytes));

// Merges in result files that differ from `prev`; new ones start excluded
// from Run/Save, existing ones keep their choice. `replaced` names the latter.
const mergeResultFiles = (prev = [], resultFiles) => {
  const prevByName = new Map(prev.map((f) => [f.name, f]));
  const changed = resultFiles
    .filter((f) => !sameContent(prevByName.get(f.name), f))
    .map((f) => {
      const old = prevByName.get(f.name);
      return { ...f, excluded: old ? Boolean(old.excluded) : true };
    });
  return {
    files: mergeEditorFiles(prev, changed),
    changesUpload: changed.some((f) => !f.excluded),
    replaced: changed.filter((f) => prevByName.has(f.name)).map((f) => f.name),
  };
};

const replacedNote = (replaced) => {
  if (!replaced.length) {
    return '';
  }
  const more = replaced.length > 5 ? ` and ${replaced.length - 5} more` : '';
  return ` Overwritten by the job's results: ${replaced.slice(0, 5).join(', ')}${more}.`;
};

// E.g. a new project's untouched editor, not worth keeping as a draft.
const isBlank = (files) => files.every((f) => f.kind === 'text' && !f.content);

// Waiting, cancelled, corrupted, queued and finished jobs have no logs to
// fetch, so an unread-logs failure for them isn't a transient error.
const NO_LOGS_STATUSES = new Set([-10, -3, -1, 0, 10]);

// Cancelled, corrupted or finished.
const isTerminalJobStatus = (status) =>
  status === -3 || status === -1 || status >= 10;

const jobStatusLabel = (status, jobStatusCodes) =>
  status in jobStatusCodes ? jobStatusCodes[status] : String(status);

// Keeps react-select as tall as the size="sm" toolbar controls.
const MAIN_FILE_SELECT_STYLES = {
  control: (base) => ({ ...base, minHeight: 31 }),
  valueContainer: (base) => ({ ...base, padding: '0 8px' }),
  indicatorsContainer: (base) => ({ ...base, height: 31 }),
  dropdownIndicator: (base) => ({ ...base, padding: 4 }),
  clearIndicator: (base) => ({ ...base, padding: 4 }),
  input: (base) => ({ ...base, margin: 0, padding: 0 }),
  menuPortal: (base) => ({ ...base, zIndex: 1060 }),
};

// Everything persisted with a draft or a model's local state besides its
// files and name.
const DEFAULT_SETTINGS = {
  activeName: '',
  groupColors: {},
  mainFileName: '',
  // As stored with a registered model.
  jobExecutable: '',
  clArgs: '',
  // JSON object, as sent to Engine.
  env: '',
  includeGdx: true,
  textEntries: '',
  streamEntries: '',
  inexJSON: '',
  protectModelFiles: false,
  userGroups: [],
  gamsExtraExtensions: '',
  gamsEolComment: '',
  gdxSignificantDigits: 6,
};

const pickSettings = (record) =>
  Object.fromEntries(
    Object.entries(DEFAULT_SETTINGS).map(([key, fallback]) => [
      key,
      record?.[key] ?? fallback,
    ]),
  );

const toOption = (value) => ({ value, label: value });

// The settings Save stores with a registered model, serialized to tell
// whether they changed since.
const MODEL_SETTING_KEYS = [
  'mainFileName',
  'clArgs',
  'env',
  'textEntries',
  'streamEntries',
  'inexJSON',
  'protectModelFiles',
  'userGroups',
];
const serializeModelSettings = (settings) =>
  JSON.stringify(MODEL_SETTING_KEYS.map((key) => settings[key]));
const parseModelSettings = (serialized) => {
  const values = JSON.parse(serialized);
  return Object.fromEntries(
    MODEL_SETTING_KEYS.map((key, i) => [key, values[i]]),
  );
};

// An option's name, e.g. `lo` for `lo=2`, `-LO=2` or `/lo 2`; null for a flag
// without a value, which can't override anything.
const optionName = (arg) =>
  /[=\s]/.test(arg)
    ? arg
        .replace(/^[-/](?!-)/, '')
        .split(/[=\s]/)[0]
        .toLowerCase()
    : null;

const NO_WRITE_HINT = "You don't have write permission in this namespace.";

const isMainFileCandidate = (f) =>
  f.kind === 'text' && /\.(gms|py)$/i.test(f.name);

// A custom executable (e.g. set in the model form) is kept; otherwise it
// follows the main file.
const jobExecutableOf = (settings) =>
  ['', 'gams', 'python'].includes(settings.jobExecutable)
    ? jobExecutableForRunFile(settings.mainFileName)
    : settings.jobExecutable;

// Engine assumes <model>.gms (case-sensitively) unless `run` names another.
const runOverride = (model, mainFileName) =>
  mainFileName && mainFileName !== `${model}.gms` ? mainFileName : null;

const fetchModelFiles = (server, namespace, modelname, options) =>
  fetchArchiveFiles(
    `${server}/namespaces/${encodeURIComponent(namespace)}/models/${encodeURIComponent(modelname)}`,
    options,
  );

// Passes a download's progress to `setProgress` until `signal` aborts.
const trackProgress = (setProgress, label, signal) => (progress) => {
  if (!signal.aborted) {
    setProgress({ label, ...progress });
  }
};

const fetchJobResultFiles = (server, token, setProgress, signal) =>
  fetchArchiveFiles(`${server}/jobs/${encodeURIComponent(token)}/result`, {
    onProgress: trackProgress(setProgress, 'Downloading job results', signal),
    signal,
  });

// files is null (with filesError) when the archive can't be loaded.
// `baseSettings` supplies the settings the model doesn't store, e.g. the
// editor-only ones.
const fetchServerModel = async (
  server,
  namespace,
  modelname,
  { baseSettings = DEFAULT_SETTINGS, ...options } = {},
) => {
  const [filesRes, metaRes] = await Promise.allSettled([
    fetchModelFiles(server, namespace, modelname, options),
    axios.get(`${server}/namespaces/${encodeURIComponent(namespace)}`, {
      params: { model: modelname },
      headers: { 'X-Fields': '*' },
    }),
  ]);
  const meta =
    metaRes.status === 'fulfilled' ? metaRes.value.data[0] : undefined;
  const settings = meta
    ? {
        ...baseSettings,
        mainFileName: meta.run || `${modelname}.gms`,
        jobExecutable: meta.job_executable ?? '',
        clArgs: (meta.arguments ?? []).join(','),
        env: meta.env ? JSON.stringify(meta.env) : '',
        textEntries: (meta.text_entries ?? []).join(','),
        streamEntries: (meta.stream_entries ?? []).join(','),
        // In the shape InexJSONSelector emits, so opening it changes nothing.
        inexJSON: meta.inex
          ? JSON.stringify({
              type: meta.inex.type,
              files: meta.inex.files,
              globbing_enabled: meta.inex.globbing_enabled,
            })
          : '',
        protectModelFiles: meta.protect_model_files === true,
        userGroups: (meta.user_groups ?? []).map(toOption),
      }
    : undefined;
  return {
    files: filesRes.status === 'fulfilled' ? filesRes.value : null,
    filesError: filesRes.status === 'rejected' ? filesRes.reason : undefined,
    // Both undefined when the model's settings couldn't be loaded.
    settings,
    savedModelSettings: settings && serializeModelSettings(settings),
  };
};

// Why `job`'s results can't be merged into the model (`persisted` is its
// local copy); checked before downloading the model.
const resultMergeConflict = async (
  persisted,
  job,
  { server, namespace, modelname, signal },
) => {
  if (persisted?.dirty) {
    return 'This model has unsaved changes';
  }
  if (
    job.is_temporary_model ||
    job.namespace !== namespace ||
    job.model !== modelname
  ) {
    return "This model isn't the one the job ran";
  }
  try {
    return (await isModelUnchangedSinceJob(server, job, { signal }))
      ? null
      : "This model isn't the version the job ran";
  } catch {
    return "This model's version couldn't be checked";
  }
};

const parseEnv = (env) => (env ? JSON.parse(env) : {});

// What a job adds to a registered model's settings `base` to run with
// `settings`. A job can only append arguments, add or change environment
// variables, add entries, and add an inex filter to a model without one
// (it filters after the model's), so anything else needs the model saved
// first (`blocked` says why).
const jobOverrides = (settings, base, isProtected, runsGams) => {
  const baseArgs = splitCommaList(base.clArgs);
  const currentArgs = splitCommaList(settings.clArgs);
  const args = currentArgs.slice(baseArgs.length);
  const baseOptions = baseArgs.map(optionName).filter(Boolean);
  const appendsArgs =
    baseArgs.every((arg, i) => currentArgs[i] === arg) &&
    !args.some((arg) => baseOptions.includes(optionName(arg)));
  const baseEnv = parseEnv(base.env);
  const currentEnv = parseEnv(settings.env);
  const env = Object.fromEntries(
    Object.entries(currentEnv).filter(([key, value]) => baseEnv[key] !== value),
  );
  const added = (key) =>
    splitCommaList(settings[key]).filter(
      (e) => !splitCommaList(base[key]).includes(e),
    );
  const removesSome =
    !appendsArgs ||
    Object.keys(baseEnv).some((key) => !(key in currentEnv)) ||
    ['textEntries', 'streamEntries'].some((key) =>
      splitCommaList(base[key]).some(
        (e) => !splitCommaList(settings[key]).includes(e),
      ),
    ) ||
    (base.inexJSON !== '' && settings.inexJSON !== base.inexJSON);
  // Engine ignores a protected model's job env, and only takes -- arguments
  // for GAMS.
  const exceedsProtection =
    isProtected &&
    (args.some((arg) => !runsGams || !arg.startsWith('--')) ||
      Object.keys(env).length > 0);
  return {
    args,
    env: Object.keys(env).length > 0 ? JSON.stringify(env) : '',
    textEntries: added('textEntries').join(','),
    streamEntries: added('streamEntries').join(','),
    inexJSON: base.inexJSON === '' ? settings.inexJSON : '',
    blocked: removesSome
      ? "A job can't change, remove or override the model's arguments, remove its environment variables or entries, or change its inex filter."
      : exceedsProtection
        ? "A job for a model with protected files can't set environment variables, and can only add -- arguments when it runs with GAMS."
        : '',
  };
};

// Appends `values` under `field`, or the `clearField` flag when empty.
const appendOrClear = (form, field, values, clearField) => {
  if (values.length > 0) {
    values.forEach((v) => form.append(field, v));
  } else if (clearField) {
    form.append(clearField, 'true');
  }
};

// Fields shared by job submission and model registration/update; with
// withDeleteSentinels, empty values clear the model's existing ones.
const appendEntryFields = (form, settings, withDeleteSentinels) => {
  appendOrClear(
    form,
    'text_entries',
    splitCommaList(settings.textEntries),
    withDeleteSentinels && 'delete_text_entries',
  );
  appendOrClear(
    form,
    'stream_entries',
    splitCommaList(settings.streamEntries),
    withDeleteSentinels && 'delete_stream_entries',
  );
  appendOrClear(
    form,
    'inex_string',
    settings.inexJSON ? [settings.inexJSON] : [],
    withDeleteSentinels && 'delete_inex_file',
  );
};

const appendModelFields = (form, settings, withDeleteSentinels, modelName) => {
  appendEntryFields(form, settings, withDeleteSentinels);
  appendOrClear(
    form,
    'arguments',
    splitCommaList(settings.clArgs),
    withDeleteSentinels && 'delete_arguments',
  );
  appendOrClear(
    form,
    'run',
    [runOverride(modelName, settings.mainFileName)].filter(Boolean),
    withDeleteSentinels && 'delete_run',
  );
  appendOrClear(
    form,
    'env',
    [settings.env].filter(Boolean),
    withDeleteSentinels && 'delete_env',
  );
  appendOrClear(
    form,
    'job_executable',
    [jobExecutableOf(settings)].filter(Boolean),
    withDeleteSentinels && 'delete_job_executable',
  );
  form.append('protect_model_files', settings.protectModelFiles);
  appendOrClear(
    form,
    'user_groups',
    settings.userGroups.map((g) => g.value),
    withDeleteSentinels && 'delete_user_groups',
  );
};

const routeKey = (namespace, modelname, draftId, jobToken) =>
  JSON.stringify(
    [namespace, modelname, draftId, jobToken].map((p) => p ?? null),
  );

const ModelFileEditorPage = () => {
  const { namespace, modelname, draftId: routeDraftId } = useParams();
  // A job whose results to open with the model, or as a new draft.
  const [searchParams] = useSearchParams();
  const jobToken = routeDraftId ? null : searchParams.get('job');
  const navigate = useNavigate();
  const [{ server, username, roles }] = useContext(AuthContext);
  const scope = draftScope(server, username, namespace);
  const [, setAlertMsg] = useContext(AlertContext);
  const [serverInfo] = useContext(ServerInfoContext);
  const [userSettings] = useContext(UserSettingsContext);

  const [files, setFiles] = useState();
  // Read by finishRun, which runs outside render.
  const filesRef = useRef(files);
  useEffect(() => {
    filesRef.current = files;
  }, [files]);
  const [settings, setSettings] = useState(DEFAULT_SETTINGS);
  const {
    activeName,
    groupColors,
    mainFileName,
    clArgs,
    includeGdx,
    inexJSON,
    protectModelFiles,
    userGroups,
    gamsExtraExtensions,
    gamsEolComment,
    gdxSignificantDigits,
  } = settings;
  const setSetting = useCallback(
    (key, value) =>
      setSettings((prev) =>
        prev[key] === value ? prev : { ...prev, [key]: value },
      ),
    [],
  );
  // Stable, since the receiving components call them from effects.
  const setActiveName = useCallback(
    (value) => setSetting('activeName', value),
    [setSetting],
  );
  const setMainFileName = useCallback(
    (value) => setSetting('mainFileName', value),
    [setSetting],
  );
  const setGroupColors = useCallback(
    (value) => setSetting('groupColors', value),
    [setSetting],
  );
  const setInexJSON = useCallback(
    (value) => setSetting('inexJSON', value),
    [setSetting],
  );
  // Rows with errors are shown in the selector and left out of `value`.
  const envValidRef = useRef(true);
  const setEnv = useCallback(
    (value, isValid) => {
      envValidRef.current = isValid;
      setSetting('env', value);
    },
    [setSetting],
  );
  const gdxSettings = useMemo(
    () => ({ significantDigits: gdxSignificantDigits }),
    [gdxSignificantDigits],
  );
  const setGdxSettings = useCallback(
    ({ significantDigits }) =>
      setSetting('gdxSignificantDigits', significantDigits),
    [setSetting],
  );
  const [namespaceUserGroups, setNamespaceUserGroups] = useState([]);
  // Without write permission, models can be run, but not saved or deleted.
  const [canWrite, setCanWrite] = useState(true);
  const [accessGroups, setAccessGroups] = useState([]);
  const [isLoadingFiles, setIsLoadingFiles] = useState(true);
  const [downloadProgress, setDownloadProgress] = useState(null);
  // Bumped to remount ModelFileEditor, which reads its initial* props once.
  const [editorKey, setEditorKey] = useState(0);
  const [projectName, setProjectName] = useState('New Model');
  const [draftId, setDraftId] = useState(null);
  // The route whose content is in memory, so the load effect skips routes
  // this session navigated to itself (a new draft, Save as New).
  const loadedRouteRef = useRef(null);
  // Aborted when another route loads or the editor unmounts, so a job's
  // results only merge into its own route's files.
  const routeAbortRef = useRef(null);
  // A new draft's id from its first save, before draftId state has it.
  const pendingDraftIdRef = useRef(null);
  // Set when the model's files couldn't be fetched, so the empty editor
  // isn't stored as its local state.
  const [loadFailed, setLoadFailed] = useState(false);
  // Reports only the first of a series of failed local saves.
  const localSaveFailedRef = useRef(false);
  // An existing draft with the name a new draft would get, pending the
  // user's choice to re-open or discard it.
  const [duplicateDraft, setDuplicateDraft] = useState(null);
  const [isSaving, setIsSaving] = useState(false);
  // Takes effect before the navigation to the new model's route commits.
  const [savedAsModelName, setSavedAsModelName] = useState('');
  // The files as uploaded by the latest successful save.
  const [savedFiles, setSavedFiles] = useState(null);
  // File changes; with settingsDirty only shown for registered models, as a
  // draft's italic title already marks it as unsaved.
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  // serializeModelSettings of the model's settings as last saved.
  const [savedModelSettings, setSavedModelSettings] = useState(null);
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [showResetDialog, setShowResetDialog] = useState(false);
  const [isResetting, setIsResetting] = useState(false);
  const [showSettings, setShowSettings] = useState(false);

  const effectiveModelName = modelname || savedAsModelName;
  const editsModel = Boolean(effectiveModelName);
  const settingsDirty =
    editsModel &&
    savedModelSettings !== null &&
    serializeModelSettings(settings) !== savedModelSettings;
  const isUnsaved = hasUnsavedChanges || settingsDirty;
  // A registered model's job runs with its saved settings, plus overrides.
  const runBase =
    savedModelSettings !== null
      ? parseModelSettings(savedModelSettings)
      : settings;
  // A protected model's jobs can't overwrite its files or change how it runs.
  const runsProtected =
    Boolean(effectiveModelName) && runBase.protectModelFiles;
  const changesRunFile =
    Boolean(effectiveModelName) && mainFileName !== runBase.mainFileName;
  // A registered model's own executable, unless the job runs another file.
  const runExecutable =
    !effectiveModelName || changesRunFile
      ? jobExecutableForRunFile(mainFileName)
      : jobExecutableOf(settings);
  const runsGams = ['', 'gams'].includes(runExecutable);
  const overrides = jobOverrides(settings, runBase, runsProtected, runsGams);
  const needsSave = (reason) =>
    canWrite ? `Save the model first. ${reason}` : reason;
  const runBlocked =
    editsModel && savedModelSettings === null
      ? "This model's settings couldn't be loaded, so it can't be run here."
      : overrides.blocked && needsSave(overrides.blocked);
  // gdx= is a GAMS argument, and a protected model only accepts -- ones.
  const gdxAllowed = runsGams && !runsProtected;

  const [instancesLoaded, setInstancesLoaded] = useState(false);
  const [availableInstances, setAvailableInstances] = useState([]);
  const [instance, setInstance] = useState(null);

  const [isSubmittingRun, setIsSubmittingRun] = useState(false);
  const [runError, setRunError] = useState('');
  const [runState, setRunState] = useState(null);
  const [logText, setLogText] = useState('');
  // Why no logs are available, for statuses that never have any.
  const [logStatusNote, setLogStatusNote] = useState('');
  const [logFetchTrouble, setLogFetchTrouble] = useState(false);
  const [jobStatusCodes, setJobStatusCodes] = useState({});
  const [showLogPanel, setShowLogPanel] = useState(false);
  const logRef = useRef(null);
  const editorBodyRef = useRef(null);
  const [editorMinWidth, setEditorMinWidth] = useState(EDITOR_PANE_MIN_WIDTH);
  const { width: logPanelWidth, dividerProps: logDividerProps } =
    useResizableWidth({
      initialWidth: 380,
      min: 240,
      max: Math.round(window.innerWidth * 0.8),
      grow: 'end',
      containerRef: editorBodyRef,
      reserve: editorMinWidth + SPLIT_DIVIDER_WIDTH,
    });

  useEffect(() => {
    const key = routeKey(namespace, modelname, routeDraftId, jobToken);
    if (loadedRouteRef.current === key) {
      return;
    }
    loadedRouteRef.current = null;
    let cancelled = false;
    const controller = new AbortController();
    routeAbortRef.current?.abort();
    routeAbortRef.current = new AbortController();
    // A job of the previous route doesn't belong to this one.
    setRunState(null);
    setRunError('');
    setLogText('');
    setShowLogPanel(false);
    const load = async () => {
      setIsLoadingFiles(true);
      const openResultsAsDraft = (reason) => {
        setAlertMsg(
          `${reason}, so the job's results open as a new draft instead.`,
        );
        navigate(
          `${modelEditorPath(namespace)}?job=${encodeURIComponent(jobToken)}`,
          { replace: true },
        );
      };
      let job;
      if (jobToken) {
        try {
          ({ data: job } = await axios.get(
            `${server}/jobs/${encodeURIComponent(jobToken)}`,
            {
              headers: {
                'X-Fields': 'namespace,model,is_temporary_model,submitted_at',
              },
              signal: controller.signal,
            },
          ));
        } catch (err) {
          if (!cancelled) {
            setAlertMsg(
              `Couldn't open the job's results in the editor. Error message: ${getResponseError(err)}.`,
            );
          }
        }
      }
      let session = { files: [] };
      if (routeDraftId) {
        const draft = await loadDraft(scope, routeDraftId);
        if (draft) {
          session = {
            files: draft.files,
            settings: pickSettings(draft),
            name: draft.name ?? '',
            draftId: routeDraftId,
          };
        } else if (!cancelled) {
          setAlertMsg(
            "Couldn't find that local draft - it may have been cleared from this browser.",
          );
        }
      } else if (modelname) {
        const persisted = await loadModelState(scope, modelname);
        const conflict =
          job &&
          (await resultMergeConflict(persisted, job, {
            server,
            namespace,
            modelname,
            signal: controller.signal,
          }));
        if (cancelled) {
          return;
        }
        if (conflict) {
          openResultsAsDraft(conflict);
          return;
        }
        // A job's results merge into the model as saved on the server.
        if (persisted && !job) {
          session = {
            files: persisted.files,
            settings: pickSettings(persisted),
            dirty: persisted.dirty === true,
            savedModelSettings: persisted.savedModelSettings,
          };
        } else {
          session = await fetchServerModel(server, namespace, modelname, {
            onProgress: trackProgress(
              setDownloadProgress,
              'Downloading model files',
              controller.signal,
            ),
            signal: controller.signal,
            baseSettings: pickSettings(persisted),
          });
          session.loadFailed = !session.files;
          if (cancelled) {
            return;
          }
          if (session.loadFailed) {
            if (job) {
              openResultsAsDraft("This model couldn't be loaded");
              return;
            }
            setAlertMsg(
              `Couldn't load this model's existing files for editing - you can still add files below. Error message: ${getResponseError(session.filesError)}.`,
            );
          } else if (persisted) {
            // The server has no excluded files (e.g. earlier results), so
            // they're kept from the local copy.
            const onServer = new Set(session.files.map((f) => f.name));
            session.files = mergeEditorFiles(
              session.files,
              persisted.files.filter(
                (f) => f.excluded && !onServer.has(f.name),
              ),
            );
          }
        }
      }
      if (job && !cancelled) {
        try {
          const resultFiles = await fetchJobResultFiles(
            server,
            jobToken,
            setDownloadProgress,
            controller.signal,
          );
          // Still resolves if the editor was left while unzipping.
          if (cancelled) {
            return;
          }
          if (modelname) {
            const merged = mergeResultFiles(session.files, resultFiles);
            session = {
              ...session,
              files: merged.files,
              savedFiles: session.files,
              dirty: merged.changesUpload,
            };
            setAlertMsg(
              `success:Job results added to the editor.${replacedNote(merged.replaced)}`,
            );
          } else {
            session = {
              files: resultFiles,
              name: `${job.model} (job ${jobToken.slice(0, 8)})`,
              settings: {
                ...DEFAULT_SETTINGS,
                mainFileName: `${job.model}.gms`,
              },
            };
          }
        } catch (err) {
          if (cancelled) {
            return;
          }
          setAlertMsg(
            `Couldn't open the job's results in the editor. Error message: ${getResponseError(err)}.`,
          );
        }
      }
      if (cancelled) {
        return;
      }
      // Dropping ?job below keeps the merged files instead of reloading.
      loadedRouteRef.current =
        jobToken && modelname ? routeKey(namespace, modelname) : key;
      if (jobToken && modelname) {
        // So reloading doesn't merge the results again.
        navigate(modelEditorPath(namespace, modelname), { replace: true });
      }
      setFiles(session.files ?? []);
      setSettings(session.settings ?? DEFAULT_SETTINGS);
      setProjectName(session.name ?? 'New Model');
      setDraftId(session.draftId ?? null);
      pendingDraftIdRef.current = null;
      setLoadFailed(session.loadFailed ?? false);
      setSavedAsModelName('');
      setHasUnsavedChanges(session.dirty ?? false);
      setSavedFiles(session.savedFiles ?? null);
      setSavedModelSettings(session.savedModelSettings ?? null);
      setDownloadProgress(null);
      setIsLoadingFiles(false);
    };
    load();
    return () => {
      cancelled = true;
      controller.abort();
      setDownloadProgress(null);
    };
  }, [
    server,
    namespace,
    scope,
    modelname,
    routeDraftId,
    jobToken,
    navigate,
    setAlertMsg,
  ]);

  useEffect(() => () => routeAbortRef.current?.abort(), []);

  useEffect(() => {
    setCanWrite(true);
    if (roles?.includes('admin')) {
      return;
    }
    let cancelled = false;
    axios
      .get(`${server}/namespaces/`, {
        headers: { 'X-Fields': 'name,permissions' },
      })
      .then((res) => {
        const permission =
          res.data
            .find((ns) => ns.name === namespace)
            ?.permissions.find((p) => p.username === username)?.permission ?? 0;
        if (!cancelled) {
          setCanWrite((permission & 2) === 2);
        }
      })
      // The server still refuses saves without permission.
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [server, namespace, username, roles]);

  useEffect(() => {
    let cancelled = false;
    axios
      .get(`${server}/namespaces/${encodeURIComponent(namespace)}/user-groups`)
      .then((res) => {
        if (!cancelled) {
          setNamespaceUserGroups(res.data.map((g) => g.label));
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [server, namespace]);

  // Includes groups the model already has even if the namespace list
  // doesn't (e.g. when it couldn't be fetched).
  const availableUserGroups = [
    ...new Set([...namespaceUserGroups, ...userGroups.map((g) => g.value)]),
  ].map(toOption);

  // Excluded files won't be uploaded, so they can't be the main file.
  const mainFileCandidates = (files ?? []).filter(
    (f) => isMainFileCandidate(f) && !f.excluded,
  );
  const hasExcludedMainFile =
    mainFileCandidates.length === 0 && (files ?? []).some(isMainFileCandidate);

  useEffect(() => {
    if (mainFileCandidates.length === 0) {
      // Kept while a model's files failed to load, as it still runs as saved.
      if (!loadFailed) {
        setMainFileName('');
      }
      return;
    }
    if (mainFileCandidates.some((f) => f.name === mainFileName)) {
      return;
    }
    const names = mainFileCandidates.map((f) => f.name);
    const preferred = `${effectiveModelName}.gms`;
    setMainFileName(
      effectiveModelName && names.includes(preferred)
        ? preferred
        : deriveRunFileName(names),
    );
    // Only re-derive when the candidates change, not when the user picks one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [files, effectiveModelName]);

  // Resolves to whether the save succeeded.
  const saveLocally = useCallback(
    async (save) => {
      try {
        // Null when the record was deleted while saving.
        if ((await save()) == null) {
          return false;
        }
        localSaveFailedRef.current = false;
        return true;
      } catch (err) {
        if (!localSaveFailedRef.current) {
          localSaveFailedRef.current = true;
          setAlertMsg(
            `Couldn't keep your changes in this browser's storage (${errorMessage(err)}). Save or download them to keep them.`,
          );
        }
        return false;
      }
    },
    [setAlertMsg],
  );

  // Auto-saves an unregistered project as a local draft once it has a name.
  useEffect(() => {
    if (
      effectiveModelName ||
      files == null ||
      (!draftId && isBlank(files)) ||
      isLoadingFiles ||
      duplicateDraft ||
      // Save as New deletes the draft.
      isSaving
    ) {
      return;
    }
    const trimmedName = projectName.trim();
    if (!trimmedName) {
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      if (!draftId) {
        const existing = listDrafts(scope).find(
          (d) =>
            d.name?.trim() === trimmedName &&
            d.id !== pendingDraftIdRef.current,
        );
        if (existing) {
          if (!cancelled) {
            setDuplicateDraft(existing);
          }
          return;
        }
      }
      const id = draftId ?? (pendingDraftIdRef.current ??= crypto.randomUUID());
      const saved = await saveLocally(() =>
        saveDraft(scope, id, { ...settings, name: trimmedName, files }),
      );
      if (!saved || cancelled || draftId) {
        return;
      }
      loadedRouteRef.current = routeKey(namespace, null, id);
      setDraftId(id);
      navigate(draftEditorPath(namespace, id), { replace: true });
    }, DRAFT_SAVE_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [
    effectiveModelName,
    namespace,
    scope,
    draftId,
    duplicateDraft,
    projectName,
    files,
    isLoadingFiles,
    settings,
    navigate,
    saveLocally,
    isSaving,
  ]);

  // Auto-saves a registered model's editor state, so a reload resumes it.
  useEffect(() => {
    if (
      !editsModel ||
      files == null ||
      isLoadingFiles ||
      (loadFailed && !isUnsaved)
    ) {
      return;
    }
    const timer = setTimeout(() => {
      saveLocally(() =>
        saveModelState(scope, effectiveModelName, {
          ...settings,
          files,
          // Lets the Models list flag models with unsaved changes.
          dirty: isUnsaved,
          savedModelSettings,
        }),
      );
    }, DRAFT_SAVE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [
    editsModel,
    effectiveModelName,
    scope,
    files,
    isLoadingFiles,
    loadFailed,
    settings,
    hasUnsavedChanges,
    isUnsaved,
    savedModelSettings,
    saveLocally,
  ]);

  const handleReopenDuplicateDraft = () => {
    navigate(draftEditorPath(namespace, duplicateDraft.id));
    setDuplicateDraft(null);
  };

  // Frees the name for this project; the draft effect then retries.
  const handleDiscardDuplicateDraft = async () => {
    await deleteDraft(scope, duplicateDraft.id);
    setDuplicateDraft(null);
  };

  useEffect(() => {
    const loadInstances = async () => {
      if (serverInfo?.in_kubernetes !== true || instancesLoaded) {
        return;
      }
      try {
        const instanceData = await getInstanceData(server, username);
        const options = formatInstancesSelectInput(
          instanceData.instances,
          userSettings.multiplierUnit,
        );
        setAvailableInstances(options);
        const defaultInstance =
          instanceData.default == null
            ? options[0]
            : options.find((o) => o.value === instanceData.default);
        setInstance(defaultInstance ?? null);
      } catch (err) {
        setAlertMsg(
          `An error occurred fetching instances. Error message: ${getResponseError(err)}.`,
        );
      } finally {
        setInstancesLoaded(true);
      }
    };
    loadInstances();
  }, [
    server,
    serverInfo,
    username,
    instancesLoaded,
    userSettings,
    setAlertMsg,
  ]);

  useEffect(() => {
    if (logRef.current) {
      logRef.current.scrollTop = logRef.current.scrollHeight;
    }
  }, [logText]);

  // Polls the running job's log and status; once finished, merges its
  // results into the open files.
  useEffect(() => {
    if (!runState || runState.phase !== 'running') {
      return;
    }
    const token = runState.token;
    const { signal } = routeAbortRef.current;
    const isStale = () => signal.aborted;
    let stopped = false;
    let logTimer;
    let statusTimer;
    // A local copy, since jobStatusCodes state would be stale in here.
    let statusCodesForPolling = {};

    const pollLogs = async () => {
      try {
        const res = await axios.delete(
          `${server}/jobs/${encodeURIComponent(token)}/unread-logs`,
        );
        if (isStale()) {
          return;
        }
        if (res.data.message) {
          setLogText((prev) => prev + res.data.message);
        }
        setLogStatusNote('');
        setLogFetchTrouble(false);
      } catch {
        // The job's status tells whether there are no logs to fetch or
        // fetching them is failing.
        try {
          const statusRes = await axios.get(
            `${server}/jobs/${encodeURIComponent(token)}`,
            { headers: { 'X-Fields': 'status' } },
          );
          const { status } = statusRes.data;
          if (isStale()) {
            return;
          }
          if (NO_LOGS_STATUSES.has(status)) {
            setLogStatusNote(jobStatusLabel(status, statusCodesForPolling));
            setLogFetchTrouble(false);
          } else {
            setLogStatusNote('');
            setLogFetchTrouble(true);
          }
        } catch {
          setLogFetchTrouble(true);
        }
      }
    };

    const finishRun = async (status, processStatus, resultExists) => {
      stopped = true;
      clearInterval(logTimer);
      clearInterval(statusTimer);
      await pollLogs();
      if (isStale()) {
        return;
      }
      setRunState({ token, phase: 'finished', status, processStatus });
      if (resultExists) {
        try {
          const resultFiles = await fetchJobResultFiles(
            server,
            token,
            setDownloadProgress,
            signal,
          );
          if (isStale()) {
            return;
          }
          const { replaced } = mergeResultFiles(filesRef.current, resultFiles);
          setFiles((prev) => mergeResultFiles(prev, resultFiles).files);
          setAlertMsg(
            `success:Job finished - results added to the editor.${replacedNote(replaced)}`,
          );
        } catch (err) {
          if (!isStale()) {
            setAlertMsg(
              `Job finished, but its results could not be loaded. Error message: ${getResponseError(err)}.`,
            );
          }
        } finally {
          if (!isStale()) {
            setDownloadProgress(null);
          }
        }
      } else if (status >= 10) {
        setAlertMsg(
          processStatus === 0
            ? 'success:Job finished.'
            : 'Job finished with a non-zero return code - check the log.',
        );
      } else {
        // Cancelled or corrupted.
        setAlertMsg(`Job ${jobStatusLabel(status, statusCodesForPolling)}.`);
      }
    };

    const pollStatus = async () => {
      let statusRes;
      try {
        statusRes = await axios.get(
          `${server}/jobs/${encodeURIComponent(token)}`,
          { headers: { 'X-Fields': 'status,process_status,result_exists' } },
        );
      } catch {
        return;
      }
      if (stopped) {
        return;
      }
      const {
        status,
        process_status: processStatus,
        result_exists: resultExists,
      } = statusRes.data;
      if (isTerminalJobStatus(status)) {
        await finishRun(status, processStatus, resultExists);
      } else {
        setRunState((prev) =>
          prev ? { ...prev, status, processStatus } : prev,
        );
      }
    };

    const start = async () => {
      // Best-effort; jobStatusLabel falls back to the raw status.
      try {
        const res = await axios.get(`${server}/jobs/status-codes`);
        const codes = {};
        res.data.forEach((entry) => {
          codes[entry.status_code] = entry.description;
        });
        statusCodesForPolling = codes;
        setJobStatusCodes(codes);
      } catch {
        // keep the raw status codes
      }
      if (stopped) {
        return;
      }
      pollLogs();
      pollStatus();
      logTimer = setInterval(pollLogs, 1500);
      statusTimer = setInterval(pollStatus, 2000);
    };
    start();

    return () => {
      stopped = true;
      clearInterval(logTimer);
      clearInterval(statusTimer);
    };
    // The loop updates runState itself, so only token/phase restart it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runState?.token, runState?.phase, server, setAlertMsg]);

  // A registered model's files as saved, or null when they can't be loaded.
  const loadSavedFiles = async () => {
    return fetchModelFiles(server, namespace, effectiveModelName).catch(
      () => null,
    );
  };

  // Appends the files a registered model's job needs on top of the saved
  // ones; resolves to why it can't, if so.
  const appendJobData = async (form) => {
    if (!hasUnsavedChanges) {
      return '';
    }
    const saved = await loadSavedFiles();
    if (!saved) {
      return "Couldn't load the model's saved files to compare against.";
    }
    const savedByName = new Map(saved.map((f) => [f.name, f]));
    const included = includedFiles(files);
    const removed = saved.filter(
      (f) => !included.some((g) => g.name === f.name),
    );
    if (removed.length > 0) {
      return needsSave(
        `A job can't remove the model's files (${removed.map((f) => f.name).join(', ')}).`,
      );
    }
    const data = included.filter(
      (f) => !sameContent(savedByName.get(f.name), f),
    );
    const overwritten = data.filter((f) => savedByName.has(f.name));
    if (runsProtected && overwritten.length > 0) {
      return `This model's files are protected, so a job can't overwrite ${overwritten.map((f) => f.name).join(', ')}.`;
    }
    if (data.length > 0) {
      form.append('data', await filesToZipBlob(data), 'data.zip');
    }
    return '';
  };

  const handleRun = async () => {
    if (!mainFileName || files == null || runBlocked) {
      return;
    }
    const { signal } = routeAbortRef.current;
    setIsSubmittingRun(true);
    setRunError('');
    try {
      const mainBaseName = stripFileExtension(mainFileName);
      const gdxArgs =
        includeGdx && gdxAllowed ? [`gdx=${mainBaseName}.gdx`] : [];
      const form = new FormData();
      form.append('namespace', namespace);
      // Fields a registered model's job may add, or a draft's job needs.
      let added = { ...settings, args: splitCommaList(clArgs) };
      if (effectiveModelName) {
        form.append('model', effectiveModelName);
        const problem = await appendJobData(form);
        if (problem) {
          if (!signal.aborted) {
            setRunError(problem);
          }
          return;
        }
        added = overrides;
      } else {
        form.append('model', mainBaseName);
        const modelData = await filesToZipBlob(includedFiles(files));
        form.append('model_data', modelData, 'model.zip');
      }
      // A protected model's jobs can't set these.
      if (!runsProtected) {
        if (
          effectiveModelName
            ? changesRunFile
            : mainFileName !== `${mainBaseName}.gms`
        ) {
          form.append('run', mainFileName);
          form.append(
            'job_executable',
            jobExecutableForRunFile(mainFileName) || 'gams',
          );
        }
        if (added.env) {
          form.append('env', added.env);
        }
        form.append('stdout_filename', 'log_stdout.txt');
      }
      [...added.args, ...gdxArgs].forEach((arg) =>
        form.append('arguments', arg),
      );
      appendEntryFields(form, added, false);

      accessGroups.forEach((g) => form.append('access_groups', g.value));
      if (serverInfo?.in_kubernetes === true && instance?.value) {
        form.append('labels', `instance=${instance.value}`);
      }
      const jobsEndpoint = serverInfo?.use_brokerv2
        ? `${server}/v2/jobs/`
        : `${server}/jobs/`;
      const res = await axios.post(jobsEndpoint, form, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });
      // The editor shows another route now.
      if (signal.aborted) {
        return;
      }
      setLogText('');
      setShowLogPanel(true);
      setRunState({
        token: res.data.token,
        phase: 'running',
        status: 0,
        processStatus: null,
      });
    } catch (err) {
      if (!signal.aborted) {
        setRunError(
          `Problems posting job. Error message: ${getResponseError(err)}.`,
        );
      }
    } finally {
      setIsSubmittingRun(false);
    }
  };

  // Once the job is cancelling (status -2), only a hard kill does anything.
  const handleInterruptOrKill = async (hardKill) => {
    if (!runState) {
      return;
    }
    try {
      await axios.delete(
        `${server}/jobs/${encodeURIComponent(runState.token)}?hard_kill=${hardKill}`,
      );
    } catch (err) {
      setRunError(
        `Problems ${hardKill ? 'hard killing' : 'interrupting'} the job. Error message: ${getResponseError(err)}.`,
      );
    }
  };

  // Includes excluded files, which only affects Run/Save.
  const handleDownloadFiles = async () => {
    if (!files || files.length === 0) {
      return;
    }
    const downloadable = files.filter(isContentAvailable);
    const skipped = files.filter((f) => !isContentAvailable(f));
    if (downloadable.length === 0) {
      setAlertMsg(
        "None of the open files' contents are available in this browser to download.",
      );
      return;
    }
    try {
      downloadBlob(
        await filesToZipBlob(downloadable),
        `${effectiveModelName || projectName.trim() || 'model'}.zip`,
      );
      if (skipped.length > 0) {
        setAlertMsg(
          `Downloaded, but skipped ${skipped.length} file(s) whose content isn't available in this browser: ${skipped.map((f) => f.name).join(', ')}.`,
        );
      }
    } catch (err) {
      setAlertMsg(
        `Problems preparing the download. Error message: ${errorMessage(err)}.`,
      );
    }
  };

  // Resolves to the uploaded files, or null when there are none to upload.
  const uploadModel = async (
    method,
    modelName,
    withDeleteSentinels,
    signal,
  ) => {
    const uploaded = files;
    const uploadedSettings = settings;
    // Unless they were loaded, the model's settings would be overwritten
    // with the editor's defaults, so only its files are saved.
    const withSettings = method === 'post' || savedModelSettings !== null;
    if (includedFiles(uploaded).length === 0) {
      setAlertMsg('Add at least one file before saving.');
      return null;
    }
    const form = new FormData();
    form.append(
      'data',
      await filesToZipBlob(includedFiles(uploaded)),
      'model.zip',
    );
    if (withSettings) {
      appendModelFields(form, uploadedSettings, withDeleteSentinels, modelName);
    }
    await axios[method](
      `${server}/namespaces/${encodeURIComponent(namespace)}/models/${encodeURIComponent(modelName)}`,
      form,
      { headers: { 'Content-Type': 'multipart/form-data' } },
    );
    if (withSettings && !signal.aborted) {
      setSavedModelSettings(serializeModelSettings(uploadedSettings));
    }
    return uploaded;
  };

  const handleSaveExisting = async () => {
    const { signal } = routeAbortRef.current;
    setIsSaving(true);
    try {
      const uploaded = await uploadModel(
        'patch',
        effectiveModelName,
        true,
        signal,
      );
      if (uploaded) {
        setAlertMsg(
          savedModelSettings === null
            ? "success:Model files saved - its settings couldn't be loaded, so they weren't changed."
            : 'success:Model files saved.',
        );
        // Unless the editor shows another route now.
        if (!signal.aborted) {
          setSavedFiles(uploaded);
        }
      }
    } catch (err) {
      setAlertMsg(
        `Problems saving model files. Error message: ${getResponseError(err)}.`,
      );
    } finally {
      setIsSaving(false);
    }
  };

  const handleSaveAsNew = async () => {
    const trimmed = projectName.trim();
    if (!trimmed) {
      setAlertMsg('Please enter a name for the new model.');
      return;
    }
    const { signal } = routeAbortRef.current;
    const savedDraftId = draftId ?? pendingDraftIdRef.current;
    setIsSaving(true);
    try {
      const uploaded = await uploadModel('post', trimmed, false, signal);
      if (!uploaded) {
        return;
      }
      setAlertMsg('success:Model successfully added.');
      // Before deleting the draft, so its auto-save stops; skipped once
      // another route is open.
      if (!signal.aborted) {
        setSavedAsModelName(trimmed);
        setSavedFiles(uploaded);
      }
      if (savedDraftId) {
        await deleteDraft(scope, savedDraftId);
      }
      if (signal.aborted) {
        return;
      }
      loadedRouteRef.current = routeKey(namespace, trimmed, null);
      navigate(modelEditorPath(namespace, trimmed), { replace: true });
    } catch (err) {
      setAlertMsg(
        `Problems registering model. Error message: ${getResponseError(err)}.`,
      );
    } finally {
      setIsSaving(false);
    }
  };

  const handleConfirmDelete = async () => {
    setIsDeleting(true);
    try {
      if (effectiveModelName) {
        await axios.delete(
          `${server}/namespaces/${encodeURIComponent(namespace)}/models/${encodeURIComponent(effectiveModelName)}`,
        );
        await deleteModelState(scope, effectiveModelName);
      } else if (draftId) {
        await deleteDraft(scope, draftId);
      }
      setShowDeleteDialog(false);
      setAlertMsg(
        effectiveModelName
          ? 'success:Model deleted.'
          : 'success:Local draft deleted.',
      );
      navigate(`/models/${encodeURIComponent(namespace)}`);
    } catch (err) {
      setAlertMsg(
        `Problems deleting the ${effectiveModelName ? 'model' : 'local draft'}. Error message: ${(effectiveModelName ? getResponseError : errorMessage)(err)}.`,
      );
    } finally {
      setIsDeleting(false);
    }
  };

  // Replaces local state with the model as saved on the server.
  const handleConfirmReset = async () => {
    setShowResetDialog(false);
    setIsResetting(true);
    try {
      const serverModel = await fetchServerModel(
        server,
        namespace,
        effectiveModelName,
      );
      if (!serverModel.files) {
        setAlertMsg(
          "Couldn't reload this model's files from the server - it hasn't been reset.",
        );
        return;
      }
      await deleteModelState(scope, effectiveModelName);
      setLoadFailed(false);
      setFiles(serverModel.files);
      setSettings(serverModel.settings ?? DEFAULT_SETTINGS);
      setHasUnsavedChanges(false);
      setSavedFiles(null);
      setSavedModelSettings(serverModel.savedModelSettings ?? null);
      setEditorKey((k) => k + 1);
      setAlertMsg('success:Editor reset to the latest saved version.');
    } finally {
      setIsResetting(false);
    }
  };

  const closeSettings = () => {
    setShowSettings(false);
    if (!envValidRef.current) {
      setAlertMsg(
        `Check the environment variables: rows with errors are left out, and at most ${MAX_ENV_VARS} are allowed.`,
      );
      envValidRef.current = true;
    }
  };

  const isRunning = runState?.phase === 'running';
  const canDelete = (editsModel && canWrite) || Boolean(draftId);
  const deleteHint = editsModel
    ? canWrite
      ? 'Delete this model from the server'
      : NO_WRITE_HINT
    : draftId
      ? 'Delete this local draft'
      : 'Nothing to delete yet';
  // A draft has no saved state on the server to reset to.
  const canReset = editsModel;

  return (
    <div className="model-editor-page d-flex flex-column">
      <div className="model-editor-toolbar d-flex flex-wrap align-items-center gap-2 mb-2">
        {effectiveModelName ? (
          // Models can't be renamed, so the name is plain text here.
          <h5 className="mb-0 me-2">
            {namespace}/{effectiveModelName}
            {isUnsaved && '*'}
          </h5>
        ) : (
          // Italic marks the draft as unsaved.
          <div className="model-editor-title-block h5 mb-0 d-flex align-items-center me-2 fst-italic">
            <span className="text-nowrap">{namespace}/</span>
            <Form.Control
              className="model-editor-title-input"
              placeholder="Project name"
              value={projectName}
              onChange={(e) => setProjectName(e.target.value)}
              aria-label="Project name"
              title="Project name - click to rename"
            />
          </div>
        )}
        <div className="ms-auto d-flex flex-wrap align-items-center gap-2">
          {/* A disabled button gets no hover, so its wrapper shows why. */}
          <span title={canWrite ? undefined : NO_WRITE_HINT}>
            <Button
              size="sm"
              variant="outline-primary"
              disabled={isSaving || files == null || !canWrite}
              onClick={
                effectiveModelName ? handleSaveExisting : handleSaveAsNew
              }
              title={effectiveModelName ? 'Save Model' : 'Save as New Model'}
              aria-label={
                effectiveModelName ? 'Save Model' : 'Save as New Model'
              }
            >
              <Save size={14} />
            </Button>
          </span>
          <Dropdown>
            <Dropdown.Toggle
              size="sm"
              variant="outline-secondary"
              id="model-editor-more-actions-toggle"
            >
              <MoreVertical size={14} />
              <span className="visually-hidden">More actions</span>
            </Dropdown.Toggle>
            <Dropdown.Menu align="end">
              <Dropdown.Item
                onClick={() => setShowSettings(true)}
                title="Additional model options"
              >
                <Settings size={14} className="me-2" />
                Settings
              </Dropdown.Item>
              <Dropdown.Item
                disabled={!files || files.length === 0}
                onClick={handleDownloadFiles}
                title="Download every file currently open here as a .zip"
              >
                <Download size={14} className="me-2" />
                Download
              </Dropdown.Item>
              {canReset && (
                <Dropdown.Item
                  disabled={isResetting || isLoadingFiles}
                  onClick={() => setShowResetDialog(true)}
                  title="Discard local edits and reload this model's files as last saved on the server"
                >
                  <RotateCcw size={14} className="me-2" />
                  Reset to Saved State
                </Dropdown.Item>
              )}
              <Dropdown.Divider />
              <div title={deleteHint}>
                <Dropdown.Item
                  disabled={!canDelete || isDeleting}
                  onClick={() => setShowDeleteDialog(true)}
                  className="text-danger"
                >
                  <Trash2 size={14} className="me-2" />
                  Delete
                </Dropdown.Item>
              </div>
            </Dropdown.Menu>
          </Dropdown>
          <div className="vr" />
          {mainFileCandidates.length > 1 && (
            <div
              style={{ minWidth: 180 }}
              title={
                runsProtected
                  ? 'A model with protected files always runs its own main file'
                  : undefined
              }
            >
              <Select
                inputId="mainFile"
                isDisabled={runsProtected}
                isClearable={false}
                isSearchable={true}
                value={{ value: mainFileName, label: mainFileName }}
                onChange={(selected) => setMainFileName(selected.value)}
                options={mainFileCandidates.map((f) => ({
                  value: f.name,
                  label: f.name,
                }))}
                styles={MAIN_FILE_SELECT_STYLES}
                menuPortalTarget={document.body}
              />
            </div>
          )}
          <Form.Control
            size="sm"
            style={{ width: 200 }}
            placeholder="Command line arguments (comma-separated, optional)"
            value={clArgs}
            onChange={(e) => setSetting('clArgs', e.target.value)}
          />
          {isRunning ? (
            runState.status === -2 ? (
              <Button
                size="sm"
                variant="danger"
                onClick={() => handleInterruptOrKill(true)}
                title="Force-stop this job immediately"
              >
                <Square size={14} className="me-1" />
                Hard Kill
              </Button>
            ) : (
              <SplitButton
                id="interrupt-kill-toggle"
                size="sm"
                variant="danger"
                title={
                  <>
                    <Square size={14} className="me-1" />
                    Interrupt
                  </>
                }
                onClick={() => handleInterruptOrKill(false)}
                toggleLabel="More stop options"
              >
                <Dropdown.Item onClick={() => handleInterruptOrKill(true)}>
                  Hard Kill
                </Dropdown.Item>
              </SplitButton>
            )
          ) : (
            <span
              title={
                mainFileName
                  ? runBlocked || undefined
                  : hasExcludedMainFile
                    ? 'The only .gms/.py file is excluded - click its tab to include it again'
                    : 'Add a .gms or .py file to run it'
              }
            >
              <SplitButton
                id="run-options-toggle"
                size="sm"
                variant="success"
                disabled={
                  !mainFileName ||
                  Boolean(runBlocked) ||
                  isSubmittingRun ||
                  isSaving
                }
                title={
                  <>
                    <Play size={14} className="me-1" />
                    Run
                  </>
                }
                onClick={handleRun}
                toggleLabel="More options (gdx, instance, access groups)"
              >
                <div className="model-editor-run-options">
                  <Form.Check
                    type="switch"
                    id="includeGdx"
                    label="gdx"
                    checked={includeGdx && gdxAllowed}
                    disabled={!gdxAllowed}
                    onChange={(e) => setSetting('includeGdx', e.target.checked)}
                    title={
                      gdxAllowed
                        ? 'Append gdx=<file>.gdx for the selected main file'
                        : 'Only for GAMS main files of models whose files are not protected'
                    }
                  />
                  {serverInfo?.in_kubernetes === true &&
                    availableInstances.length > 0 && (
                      <div className="mt-3">
                        <label
                          htmlFor="instance"
                          className="form-label small mb-1"
                        >
                          Instance
                        </label>
                        <Select
                          inputId="instance"
                          isClearable={false}
                          isSearchable={true}
                          value={instance}
                          onChange={setInstance}
                          options={availableInstances}
                          menuPortalTarget={document.body}
                        />
                      </div>
                    )}
                  <div className="mt-3 small">
                    <JobAccessGroupsSelector
                      namespace={namespace}
                      value={accessGroups}
                      onChange={setAccessGroups}
                      hideIfNoGroupsAvailable={true}
                    />
                  </div>
                </div>
              </SplitButton>
            </span>
          )}
          {runState && (
            <Button
              size="sm"
              variant="outline-secondary"
              onClick={() => setShowLogPanel((v) => !v)}
            >
              {showLogPanel ? 'Hide Log' : 'Show Log'}
            </Button>
          )}
        </div>
      </div>
      {runError && (
        <div className="invalid-feedback d-block mb-2">{runError}</div>
      )}
      {downloadProgress && (
        <DownloadProgress progress={downloadProgress} className="mb-2" />
      )}
      {isLoadingFiles ? (
        !downloadProgress && <ClipLoader />
      ) : (
        <div className="d-flex flex-fill min-h-0" ref={editorBodyRef}>
          <div className="split-pane-fill">
            <ModelFileEditor
              key={editorKey}
              initialFiles={files ?? []}
              onChange={setFiles}
              initialActiveName={activeName}
              onActiveNameChange={setActiveName}
              initialGroupColors={groupColors}
              onGroupColorsChange={setGroupColors}
              savedFiles={savedFiles}
              onDirtyChange={setHasUnsavedChanges}
              initialDirty={hasUnsavedChanges}
              onMinWidthChange={setEditorMinWidth}
              gamsExtraExtensions={gamsExtraExtensions}
              gamsEolComment={gamsEolComment}
              gdxSettings={gdxSettings}
              onGdxSettingsChange={setGdxSettings}
            />
          </div>
          {runState && showLogPanel && (
            <>
              <div
                className="split-divider"
                aria-label="Resize job log panel"
                {...logDividerProps}
              />
              <div
                className="model-editor-log-panel"
                style={{ width: logPanelWidth }}
              >
                <div className="d-flex justify-content-between align-items-center mb-1">
                  <strong className="d-inline-flex align-items-center gap-2">
                    Job Log
                    {isRunning ? (
                      <span className="d-inline-flex align-items-center gap-1 fw-normal text-muted small">
                        <ClipLoader size={11} />
                        {jobStatusLabel(runState.status, jobStatusCodes)}
                      </span>
                    ) : (
                      '(finished)'
                    )}
                  </strong>
                </div>
                {isRunning &&
                  (runState.status === 0 || runState.status === -10) && (
                    <div className="text-muted small mb-1">
                      This can take a few minutes - still checking every couple
                      of seconds…
                    </div>
                  )}
                {logStatusNote && (
                  <div className="text-muted small mb-1">
                    Job {logStatusNote} - no logs available.
                  </div>
                )}
                {logFetchTrouble && (
                  <div className="text-warning small mb-1">
                    Having trouble fetching new log output - still retrying…
                  </div>
                )}
                <pre ref={logRef} className="model-editor-pre">
                  {logText}
                </pre>
              </div>
            </>
          )}
        </div>
      )}
      <Modal show={showSettings} onHide={closeSettings} size="lg">
        <Modal.Header closeButton>
          <Modal.Title>Model Options</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          <div className="mb-3">
            <EnvironmentVariablesSelector
              idPrefix="editorEnv"
              initialEnv={settings.env}
              onChange={setEnv}
            />
          </div>
          <div className="mb-3">
            <label htmlFor="editorTextEntries" className="form-label">
              Text Entries (comma-separated)
            </label>
            <Form.Control
              id="editorTextEntries"
              value={settings.textEntries}
              onChange={(e) => setSetting('textEntries', e.target.value)}
            />
          </div>
          <div className="mb-3">
            <label htmlFor="editorStreamEntries" className="form-label">
              Stream Entries (comma-separated)
            </label>
            <Form.Control
              id="editorStreamEntries"
              value={settings.streamEntries}
              onChange={(e) => setSetting('streamEntries', e.target.value)}
            />
          </div>
          {!isLoadingFiles && (
            <InexJSONSelector
              label="Filter results (e.g. to reduce the size of the results archive or to restrict users from seeing certain files)?"
              inexObject={inexJSON ? JSON.parse(inexJSON) : ''}
              onChangeHandler={setInexJSON}
            />
          )}
          {availableUserGroups.length > 0 && (
            <div className="mb-3 mt-3">
              <label htmlFor="editorUserGroups" className="form-label">
                User Groups
              </label>
              <Select
                inputId="editorUserGroups"
                value={userGroups}
                isMulti={true}
                isSearchable={true}
                closeMenuOnSelect={false}
                blurInputOnSelect={false}
                onChange={(value) => setSetting('userGroups', value)}
                options={availableUserGroups}
              />
            </div>
          )}
          <div className="form-check mt-3">
            <input
              type="checkbox"
              className="form-check-input"
              checked={protectModelFiles}
              onChange={(e) =>
                setSetting('protectModelFiles', e.target.checked)
              }
              id="editorProtectModelFiles"
            />
            <label
              className="form-check-label"
              htmlFor="editorProtectModelFiles"
            >
              Should model files be protected from being overwritten by data
              files?
            </label>
          </div>
          <hr className="mt-4" />
          <h6>Editor</h6>
          <div className="mb-3">
            <label htmlFor="editorGamsExtraExtensions" className="form-label">
              Additional GAMS file extensions (comma-separated)
            </label>
            <Form.Control
              id="editorGamsExtraExtensions"
              placeholder="e.g. dat, txt"
              value={gamsExtraExtensions}
              onChange={(e) =>
                setSetting('gamsExtraExtensions', e.target.value)
              }
            />
            <Form.Text>
              File extensions (besides .gms and .inc) that should get GAMS
              syntax highlighting in this model&apos;s editor.
            </Form.Text>
          </div>
          <div className="mb-3">
            <label htmlFor="editorGamsEolComment" className="form-label">
              End-of-line comment marker
            </label>
            <Form.Control
              id="editorGamsEolComment"
              placeholder="e.g. //"
              value={gamsEolComment}
              onChange={(e) => setSetting('gamsEolComment', e.target.value)}
            />
            <Form.Text>
              The character(s) that start an end-of-line comment, matching this
              model&apos;s <code>eolCom</code> command line option or{' '}
              <code>$eolCom</code> dollar control directive. Leave empty to
              disable.
            </Form.Text>
          </div>
          <hr className="mt-4" />
          <h6>GDX Viewer</h6>
          <div className="mb-3">
            <label htmlFor="gdxSignificantDigits" className="form-label">
              Significant digits
            </label>
            <Form.Select
              id="gdxSignificantDigits"
              value={gdxSignificantDigits}
              onChange={(e) =>
                setSetting('gdxSignificantDigits', Number(e.target.value))
              }
            >
              {Array.from({ length: 18 }, (_, digits) => (
                <option key={digits} value={digits}>
                  {digits === 0 ? 'All (exact values)' : digits}
                </option>
              ))}
            </Form.Select>
          </div>
        </Modal.Body>
        <Modal.Footer>
          <Button variant="secondary" onClick={closeSettings}>
            Close
          </Button>
        </Modal.Footer>
      </Modal>
      <Modal show={!!duplicateDraft} backdrop="static" keyboard={false}>
        <Modal.Header>
          <Modal.Title>Local Model Already Exists</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          You already have a local, unregistered model named &quot;
          {duplicateDraft?.name}&quot; in this namespace. Discard it and keep
          this one, or re-open it instead?
        </Modal.Body>
        <Modal.Footer>
          <Button
            variant="outline-danger"
            onClick={handleDiscardDuplicateDraft}
          >
            Discard Existing
          </Button>
          <Button variant="primary" onClick={handleReopenDuplicateDraft}>
            Re-open Existing
          </Button>
        </Modal.Footer>
      </Modal>
      <ConfirmModal
        show={showDeleteDialog}
        onCancel={() => setShowDeleteDialog(false)}
        onConfirm={handleConfirmDelete}
        confirmLabel="Delete"
        disabled={isDeleting}
      >
        {effectiveModelName ? (
          <>
            Are you sure you want to delete the model:{' '}
            <code>{effectiveModelName}</code> from the namespace:{' '}
            <code>{namespace}</code>? This cannot be undone!
          </>
        ) : (
          'Delete this local draft? This only removes it from this browser and cannot be undone.'
        )}
      </ConfirmModal>
      <ConfirmModal
        show={showResetDialog}
        onCancel={() => setShowResetDialog(false)}
        onConfirm={handleConfirmReset}
        confirmLabel="Reset"
        disabled={isResetting}
      >
        Reset the editor to <code>{effectiveModelName}</code>&apos;s latest
        saved version? Every local edit (including anything not yet saved) will
        be discarded and replaced with what&apos;s currently on the server.
      </ConfirmModal>
    </div>
  );
};

export default ModelFileEditorPage;
