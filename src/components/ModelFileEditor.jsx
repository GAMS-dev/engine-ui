import {
  useContext,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Button, InputGroup, Form } from 'react-bootstrap';
import { useDropzone } from 'react-dropzone';
import {
  X,
  FileSearch,
  ChevronRight,
  GitCompare,
  Download,
  Eye,
  EyeOff,
} from 'lucide-react';
import ThemedMonacoEditor from './ThemedMonacoEditor';
import GdxViewer from './GdxViewer';
import QuickOpenPalette from './QuickOpenPalette';
import ConfirmModal from './ConfirmModal';
import AlertContext from '../contexts/AlertContext';
import useUnsavedChangesGuard from '../util/useUnsavedChangesGuard';
import useResizableWidth from '../util/useResizableWidth';
import {
  downloadBlob,
  formatFileSize,
  filesToEditorEntries,
  splitPath,
  mergeEditorFiles,
  isSafeFilePath,
  MAX_ZIP_TOTAL_SIZE,
  isContentAvailable,
} from '../util/util';

// Must match .split-pane-fill's min-width and .split-divider's
// width in gams_bootstrap.scss.
const CONTENT_PANE_MIN_WIDTH = 300;
const SPLIT_DIVIDER_WIDTH = 9;

const cx = (...classes) => classes.filter(Boolean).join(' ');

const plural = (count, word, suffix = 's') =>
  `${count} ${word}${count === 1 ? '' : suffix}`;

// Deletes `keys` from a copied Set/Map.
const withoutKeys = (copy, keys) => {
  keys.forEach((key) => copy.delete(key));
  return copy;
};

const filesInDir = (files, dir) =>
  files.filter((f) => splitPath(f.name).dir === dir);

const buildSearchMatcher = (query, { matchCase, useRegex, wholeWord }) => {
  const source = useRegex
    ? query
    : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = wholeWord ? `\\b(?:${source})\\b` : source;
  return new RegExp(pattern, matchCase ? 'g' : 'gi');
};

const findMatches = (files, query, options) => {
  if (!query) {
    return [];
  }
  let matcher;
  try {
    matcher = buildSearchMatcher(query, options);
  } catch {
    return [];
  }
  const results = [];
  files.forEach((file) => {
    if (file.kind !== 'text') {
      return;
    }
    file.content.split('\n').forEach((line, idx) => {
      matcher.lastIndex = 0;
      if (matcher.test(line)) {
        results.push({ name: file.name, line: idx + 1, snippet: line.trim() });
      }
    });
  });
  return results;
};

const replaceAcrossFiles = (files, query, replacement, options) => {
  let matcher;
  try {
    matcher = buildSearchMatcher(query, options);
  } catch {
    return files;
  }
  // Without regex, `$&` etc. in the replacement are literal text.
  const replacer = options.useRegex ? replacement : () => replacement;
  return files.map((file) => {
    if (file.kind !== 'text' || isGeneratedReadOnly(file)) {
      return file;
    }
    const content = file.content.replace(matcher, replacer);
    return content === file.content ? file : { ...file, content };
  });
};

// Whether `files` would upload the same as `saved` did.
const sameUpload = (files, saved) =>
  files.length === saved.length &&
  files.every((f, i) => {
    const s = saved[i];
    return (
      f.name === s.name &&
      Boolean(f.excluded) === Boolean(s.excluded) &&
      (f.kind === 'text' ? f.content === s.content : f.bytes === s.bytes)
    );
  });

// Generated output, not source.
const isGeneratedReadOnly = (file) => file.name.toLowerCase().endsWith('.lst');

// Beyond this, Monaco gets sluggish, so the file is shown in a plain <pre>.
const LARGE_FILE_THRESHOLD = 3_000_000;
const isTooLargeForEditor = (file) =>
  file.content.length > LARGE_FILE_THRESHOLD;

const MAX_VISIBLE_SEARCH_RESULTS = 20;

const revealLine = (editor, line) => {
  editor.revealLineInCenter(line);
  editor.setPosition({ lineNumber: line, column: 1 });
  editor.focus();
};

const nextUntitledName = (files) => {
  const taken = new Set(files.map((f) => f.name));
  let n = 1;
  while (taken.has(`untitled-${n}.gms`)) {
    n += 1;
  }
  return `untitled-${n}.gms`;
};

const ensureNonEmpty = (files) =>
  files.length > 0
    ? files
    : [{ name: nextUntitledName(files), kind: 'text', content: '' }];

// Makes each directory's files contiguous, keeping first-appearance order.
// Only applied on mount so it never fights the user's own reordering.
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

// Moves `sourceName` to just before (side: 'before') or after (side: 'after')
// `targetName`, leaving every other file's relative order untouched.
const reorderFiles = (files, sourceName, targetName, side) => {
  if (sourceName === targetName) {
    return files;
  }
  const sourceIdx = files.findIndex((f) => f.name === sourceName);
  if (sourceIdx === -1) {
    return files;
  }
  const next = [...files];
  const [moved] = next.splice(sourceIdx, 1);
  const targetIdx = next.findIndex((f) => f.name === targetName);
  if (targetIdx === -1) {
    return files;
  }
  next.splice(side === 'after' ? targetIdx + 1 : targetIdx, 0, moved);
  return next;
};

// Whether every named folder's files form one contiguous run. Root-level
// files have no header, so they may be scattered between folders.
const isGroupedOrder = (files) => {
  const seenDirs = new Set();
  let lastDir;
  for (const f of files) {
    const dir = splitPath(f.name).dir;
    if (dir === lastDir) {
      continue;
    }
    if (dir !== '') {
      if (seenDirs.has(dir)) {
        return false;
      }
      seenDirs.add(dir);
    }
    lastDir = dir;
  }
  return true;
};

const isValidReorder = (files, sourceName, targetName, side) => {
  if (sourceName === targetName) {
    return true;
  }
  const reordered = reorderFiles(files, sourceName, targetName, side);
  return reordered !== files && isGroupedOrder(reordered);
};

// A group header is hovered as its first file's name; dropping after a
// foreign group's header means after the whole group.
const resolveDropTarget = (files, draggingDir, hoveredName, side) => {
  const hoveredDir = splitPath(hoveredName).dir;
  if (side !== 'after' || hoveredDir === draggingDir || hoveredDir === '') {
    return { targetName: hoveredName, side };
  }
  const groupFiles = filesInDir(files, hoveredDir);
  if (hoveredName !== groupFiles[0].name) {
    return { targetName: hoveredName, side };
  }
  return {
    targetName: groupFiles[groupFiles.length - 1].name,
    side: 'after',
  };
};

const sameFileOrder = (a, b) =>
  a.length === b.length && a.every((f, i) => f.name === b[i].name);

// Moves all files in `sourceDir`, as one block, before/after `targetName`.
const reorderGroup = (files, sourceDir, targetName, side) => {
  const groupFiles = filesInDir(files, sourceDir);
  if (groupFiles.length === 0) {
    return files;
  }
  const without = files.filter((f) => splitPath(f.name).dir !== sourceDir);
  const targetIdx = without.findIndex((f) => f.name === targetName);
  if (targetIdx === -1) {
    return files;
  }
  const next = [...without];
  next.splice(side === 'after' ? targetIdx + 1 : targetIdx, 0, ...groupFiles);
  return next;
};

// Dropping a group onto one of its own members is a valid no-op.
const isValidGroupReorder = (files, sourceDir, targetName, side) => {
  const targetFile = files.find((f) => f.name === targetName);
  if (!targetFile) {
    return false;
  }
  if (splitPath(targetFile.name).dir === sourceDir) {
    return true;
  }
  const reordered = reorderGroup(files, sourceDir, targetName, side);
  return reordered !== files && isGroupedOrder(reordered);
};

// The row that shows the drop indicator for a resolved landing spot. Before
// a foreign folder's first file is shown on its header, so it reads as
// "before the folder" rather than "first in the folder"; after its last file
// falls back to the header while that row is collapsed away.
const indicatorRowKey = (
  files,
  draggingDir,
  targetName,
  side,
  collapsedGroups,
) => {
  const dir = splitPath(targetName).dir;
  if (dir === '' || dir === draggingDir) {
    return `file:${targetName}`;
  }
  const groupFiles = filesInDir(files, dir);
  const isFirst = targetName === groupFiles[0].name;
  const isLast = targetName === groupFiles[groupFiles.length - 1].name;
  if (side === 'before' && isFirst) {
    return `group:${dir}`;
  }
  if (side === 'after' && isLast && collapsedGroups.has(dir)) {
    return `group:${dir}`;
  }
  return `file:${targetName}`;
};

// One header row where each folder's run starts, followed by its files
// unless collapsed. Root-level files never get a header.
const buildSidebarRows = (files, collapsedGroups) => {
  const counts = new Map();
  files.forEach((f) => {
    const { dir } = splitPath(f.name);
    counts.set(dir, (counts.get(dir) ?? 0) + 1);
  });
  const rows = [];
  let lastDir = null;
  files.forEach((file) => {
    const { dir } = splitPath(file.name);
    if (dir !== '' && dir !== lastDir) {
      rows.push({
        type: 'group',
        dir,
        count: counts.get(dir),
        firstName: file.name,
      });
    }
    lastDir = dir;
    if (dir === '' || !collapsedGroups.has(dir)) {
      rows.push({ type: 'file', file, dir });
    }
  });
  return rows;
};

const NO_COLLAPSED_GROUPS = new Set();

const ModelFileEditor = ({
  initialFiles,
  onChange,
  initialActiveName,
  onActiveNameChange,
  initialGroupColors,
  onGroupColorsChange,
  // The files as uploaded by the latest successful save.
  savedFiles,
  onDirtyChange,
  initialDirty = false,
  // Reports the narrowest width this component can be laid out in.
  onMinWidthChange,
  gamsExtraExtensions,
  gamsEolComment,
  gdxSettings,
  onGdxSettingsChange,
}) => {
  const [seedFiles] = useState(() =>
    groupFilesByDirectory(ensureNonEmpty(initialFiles)),
  );
  const [files, setFiles] = useState(seedFiles);
  const [dirty, setDirty] = useState(initialDirty);
  const [activeName, setActiveName] = useState(
    seedFiles.some((f) => f.name === initialActiveName)
      ? initialActiveName
      : (seedFiles[0]?.name ?? ''),
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [replaceValue, setReplaceValue] = useState('');
  const [matchCase, setMatchCase] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [useRegex, setUseRegex] = useState(false);
  const [renamingName, setRenamingName] = useState(null);
  const [renameValue, setRenameValue] = useState('');
  const [draggingName, setDraggingName] = useState(null);
  // Set when dragging a group header, which moves the whole folder.
  const [draggingWholeGroup, setDraggingWholeGroup] = useState(false);
  // The resolved landing spot ({targetName, side}) and the row showing it
  // (`key`), which can differ from the hovered row.
  const [dropIndicator, setDropIndicator] = useState(null);
  const [collapsedGroups, setCollapsedGroups] = useState(() => new Set());
  const [sidebarFilter, setSidebarFilter] = useState('');
  const fileEditorBodyRef = useRef(null);
  const { width: sidebarWidth, dividerProps: sidebarDividerProps } =
    useResizableWidth({
      initialWidth: 240,
      min: 128,
      max: 512,
      grow: 'start',
      containerRef: fileEditorBodyRef,
      reserve: CONTENT_PANE_MIN_WIDTH + SPLIT_DIVIDER_WIDTH,
    });
  useEffect(() => {
    onMinWidthChange?.(
      sidebarWidth + SPLIT_DIVIDER_WIDTH + CONTENT_PANE_MIN_WIDTH,
    );
  }, [sidebarWidth, onMinWidthChange]);
  // dir -> CSS color shown on its group header.
  const [groupColors, setGroupColors] = useState(
    () => initialGroupColors ?? {},
  );
  const [showQuickOpen, setShowQuickOpen] = useState(false);
  const [fileToClose, setFileToClose] = useState(null);
  const [groupToClose, setGroupToClose] = useState(null);
  const editorRef = useRef(null);
  const monacoRef = useRef(null);
  // A search result to show once its file's editor mounts.
  const pendingRevealRef = useRef(null);
  const tabTitleRefs = useRef(new Map());
  // Names in `files` as of the last onChange, to spot externally added files.
  const previousNamesRef = useRef(new Set(seedFiles.map((f) => f.name)));
  // The files last passed to onChange, to tell our own changes echoed back
  // as initialFiles apart from external ones.
  const lastEmittedFilesRef = useRef(seedFiles);
  const isFirstSyncRef = useRef(true);
  // name -> text content as of the last save (or arrival), for the diff view
  // and modified markers.
  const [savedContent, setSavedContent] = useState(
    () =>
      new Map(
        seedFiles
          .filter((f) => f.kind === 'text')
          .map((f) => [f.name, f.content]),
      ),
  );
  const [diffMode, setDiffMode] = useState(false);
  const isFirstSavedFilesRef = useRef(true);
  // GDX tabs stay mounted once visited, so their viewer survives tab switches.
  const [visitedGdxNames, setVisitedGdxNames] = useState(() => new Set());

  const [, setAlertMsg] = useContext(AlertContext);

  const unsavedChangesDialog = useUnsavedChangesGuard(dirty);

  // E.g. after jumping to a file via Quick Open.
  useEffect(() => {
    tabTitleRefs.current
      .get(activeName)
      ?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  }, [activeName]);

  // Capture phase so it runs before Monaco; preventDefault stops printing.
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (
        (e.ctrlKey || e.metaKey) &&
        !e.shiftKey &&
        e.key.toLowerCase() === 'p'
      ) {
        e.preventDefault();
        setShowQuickOpen(true);
      }
    };
    document.addEventListener('keydown', handleKeyDown, true);
    return () => document.removeEventListener('keydown', handleKeyDown, true);
  }, []);

  useEffect(() => {
    onChange(files);
    lastEmittedFilesRef.current = files;
    previousNamesRef.current = new Set(files.map((f) => f.name));
    // New files get their arrival content as baseline.
    const newEntries = files.filter(
      (f) => f.kind === 'text' && !savedContent.has(f.name),
    );
    if (newEntries.length > 0) {
      setSavedContent((prev) => {
        const next = new Map(prev);
        newEntries.forEach((f) => next.set(f.name, f.content));
        return next;
      });
    }
    // savedContent is only read to detect new names.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [files, onChange]);

  // On each save (not on mount), the saved content becomes the baseline;
  // changes made while it uploaded stay unsaved.
  useEffect(() => {
    if (isFirstSavedFilesRef.current || !savedFiles) {
      isFirstSavedFilesRef.current = false;
      return;
    }
    const current = lastEmittedFilesRef.current;
    const currentNames = new Set(current.map((f) => f.name));
    setSavedContent((prev) => {
      const next = new Map(prev);
      savedFiles.forEach((f) => {
        // Skips files closed or renamed during the upload.
        if (f.kind === 'text' && currentNames.has(f.name)) {
          next.set(f.name, f.content);
        }
      });
      return next;
    });
    if (sameUpload(current, savedFiles)) {
      setDirty(false);
    }
  }, [savedFiles]);

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  useEffect(() => {
    onActiveNameChange?.(activeName);
  }, [activeName, onActiveNameChange]);

  useEffect(() => {
    onGroupColorsChange?.(groupColors);
  }, [groupColors, onGroupColorsChange]);

  const mutateFiles = (updater) => {
    setFiles(updater);
    setDirty(true);
  };

  const activeFile = files.find((f) => f.name === activeName);
  // For the unmount cleanup below.
  const activeNameRef = useRef(activeName);
  useEffect(() => {
    activeNameRef.current = activeName;
  }, [activeName]);

  const draggingFile = files.find((f) => f.name === draggingName);
  const draggingDir = draggingFile ? splitPath(draggingFile.name).dir : null;

  // ThemedMonacoEditor keeps models alive across remounts, so they must be
  // disposed explicitly.
  const disposeModelFor = (name) => {
    const monaco = monacoRef.current;
    if (!monaco) {
      return;
    }
    monaco.editor.getModel(monaco.Uri.parse(name))?.dispose();
  };

  // For files that are closed or renamed away.
  const releaseFiles = (names) => {
    names.forEach(disposeModelFor);
    setVisitedGdxNames((prev) => withoutKeys(new Set(prev), names));
    setSavedContent((prev) => withoutKeys(new Map(prev), names));
  };

  if (activeFile?.kind === 'gdx' && !visitedGdxNames.has(activeFile.name)) {
    setVisitedGdxNames(new Set(visitedGdxNames).add(activeFile.name));
  }

  // Monaco only exists for the active tab, so its view state (cursor,
  // scroll) is saved onto the file before switching away. Not a content edit,
  // hence setFiles rather than mutateFiles.
  const switchActiveTab = (nextName) => {
    pendingRevealRef.current = null;
    // Otherwise the active file's model would be disposed with no remount.
    if (nextName === activeName) {
      return;
    }
    if (activeFile?.kind === 'text' && editorRef.current?.saveViewState) {
      const viewState = editorRef.current.saveViewState();
      setFiles((prev) =>
        prev.map((f) => (f.name === activeFile.name ? { ...f, viewState } : f)),
      );
    }
    if (activeFile?.kind === 'text') {
      disposeModelFor(activeFile.name);
    }
    setActiveName(nextName);
    // Keeps the newly active file visible in the sidebar.
    const nextDir = splitPath(nextName).dir;
    setCollapsedGroups((prev) => {
      if (!prev.has(nextDir)) {
        return prev;
      }
      const next = new Set(prev);
      next.delete(nextDir);
      return next;
    });
  };

  useEffect(() => {
    return () => disposeModelFor(activeNameRef.current);
  }, []);

  const toggleGroupCollapsed = (dir) => {
    setCollapsedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(dir)) {
        next.delete(dir);
      } else {
        next.add(dir);
      }
      return next;
    });
  };

  const handleGroupColorChange = (dir, color) => {
    setGroupColors((prev) => {
      if (!color) {
        if (!(dir in prev)) {
          return prev;
        }
        const next = { ...prev };
        delete next[dir];
        return next;
      }
      return { ...prev, [dir]: color };
    });
  };

  // Picks up external changes to initialFiles (e.g. merged job results),
  // ignoring our own onChange output echoed back down.
  useEffect(() => {
    if (isFirstSyncRef.current) {
      isFirstSyncRef.current = false;
      return;
    }
    if (initialFiles === lastEmittedFilesRef.current) {
      return;
    }
    const previousNames = previousNamesRef.current;
    const newEntry = initialFiles.find((f) => !previousNames.has(f.name));
    setFiles(ensureNonEmpty(initialFiles));
    setDirty(true);
    if (newEntry) {
      switchActiveTab(newEntry.name);
    }
    // Must only re-run when initialFiles changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialFiles]);

  // Typing in a file shouldn't wait for the search to rescan every file.
  const deferredFiles = useDeferredValue(files);
  const searchResults = useMemo(
    () =>
      findMatches(deferredFiles, searchQuery, {
        matchCase,
        wholeWord,
        useRegex,
      }),
    [deferredFiles, searchQuery, matchCase, wholeWord, useRegex],
  );

  const isFileModified = (file) => {
    if (file.kind !== 'text') {
      return false;
    }
    const baseline = savedContent.get(file.name);
    return baseline !== undefined && file.content !== baseline;
  };

  const modifiedDirs = useMemo(() => {
    const dirs = new Set();
    files.forEach((f) => {
      if (isFileModified(f)) {
        dirs.add(splitPath(f.name).dir);
      }
    });
    return dirs;
    // isFileModified only depends on savedContent.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [files, savedContent]);

  // The name filter is only offered once finding a tab by eye gets hard.
  const showSidebarFilter = files.length > 10;
  const sidebarFilterQuery = showSidebarFilter
    ? sidebarFilter.trim().toLowerCase()
    : '';
  // Filtering shows every match, even inside collapsed folders.
  const sidebarRows = useMemo(
    () =>
      sidebarFilterQuery
        ? buildSidebarRows(
            files.filter((f) =>
              f.name.toLowerCase().includes(sidebarFilterQuery),
            ),
            NO_COLLAPSED_GROUPS,
          )
        : buildSidebarRows(files, collapsedGroups),
    [files, collapsedGroups, sidebarFilterQuery],
  );

  // Double-clicking empty sidebar space creates a new tab, as in VS Code.
  const handleTabBarDoubleClick = (e) => {
    if (e.target.closest('.model-file-editor-row')) {
      return;
    }
    const name = nextUntitledName(files);
    mutateFiles((prev) => [...prev, { name, kind: 'text', content: '' }]);
    switchActiveTab(name);
    startRename(name);
  };

  // Ignores the excluded flag, which only affects Run/Save.
  const handleDownloadFile = (file) => {
    downloadBlob(
      file.kind === 'text'
        ? new Blob([file.content], { type: 'text/plain' })
        : new Blob([file.bytes]),
      splitPath(file.name).base,
    );
  };

  const confirmCloseFile = () => {
    const name = fileToClose;
    setFileToClose(null);
    const nextFiles = files.filter((f) => f.name !== name);
    mutateFiles(() => nextFiles);
    if (activeName === name) {
      switchActiveTab(nextFiles[0]?.name ?? '');
    }
    releaseFiles([name]);
  };

  const confirmCloseGroup = () => {
    const dir = groupToClose;
    setGroupToClose(null);
    const groupFiles = filesInDir(files, dir);
    const nextFiles = files.filter((f) => splitPath(f.name).dir !== dir);
    mutateFiles(() => nextFiles);
    if (groupFiles.some((f) => f.name === activeName)) {
      switchActiveTab(nextFiles[0]?.name ?? '');
    }
    releaseFiles(groupFiles.map((f) => f.name));
  };

  const startRename = (name) => {
    setRenamingName(name);
    setRenameValue(name);
  };

  // Tab drags must not reach the surrounding react-dropzone, which expects
  // file drags; external file drags (draggingName unset) are left to it.
  const handleTabDragStart = (e, name) => {
    e.stopPropagation();
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', name);
    setDraggingName(name);
    setDraggingWholeGroup(false);
  };

  const handleGroupDragStart = (e, dir) => {
    e.stopPropagation();
    const groupFiles = filesInDir(files, dir);
    if (groupFiles.length === 0) {
      return;
    }
    const representative = groupFiles[0].name;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', representative);
    setDraggingName(representative);
    setDraggingWholeGroup(true);
  };

  // `forcedSide` skips the pointer-position check.
  const handleTabDragOver = (e, name, forcedSide) => {
    if (!draggingName) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    const hoveredDir = splitPath(name).dir;
    if (
      draggingWholeGroup ? hoveredDir === draggingDir : name === draggingName
    ) {
      e.dataTransfer.dropEffect = 'move';
      setDropIndicator(null);
      return;
    }
    let rawSide = forcedSide;
    if (!rawSide) {
      const rect = e.currentTarget.getBoundingClientRect();
      rawSide = e.clientY - rect.top < rect.height / 2 ? 'before' : 'after';
    }
    const { targetName, side } = resolveDropTarget(
      files,
      draggingDir,
      name,
      rawSide,
    );
    // Refuses drops that would split a folder's run.
    const isValid = draggingWholeGroup
      ? isValidGroupReorder(files, draggingDir, targetName, side)
      : isValidReorder(files, draggingName, targetName, side);
    if (!isValid) {
      e.dataTransfer.dropEffect = 'none';
      setDropIndicator(null);
      return;
    }
    e.dataTransfer.dropEffect = 'move';
    const reordered = draggingWholeGroup
      ? reorderGroup(files, draggingDir, targetName, side)
      : reorderFiles(files, draggingName, targetName, side);
    if (sameFileOrder(reordered, files)) {
      setDropIndicator(null);
      return;
    }
    const key = indicatorRowKey(
      files,
      draggingDir,
      targetName,
      side,
      collapsedGroups,
    );
    // dragover fires continuously; avoid re-rendering for the same spot.
    setDropIndicator((prev) =>
      prev &&
      prev.key === key &&
      prev.side === side &&
      prev.targetName === targetName
        ? prev
        : { key, side, targetName },
    );
  };

  const resetDrag = () => {
    setDraggingName(null);
    setDraggingWholeGroup(false);
    setDropIndicator(null);
  };

  // Drops where the indicator is, not on the row the drop event hit.
  const handleTabDrop = (e) => {
    if (!draggingName) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    const sourceName = e.dataTransfer.getData('text/plain');
    const isGroup = draggingWholeGroup;
    const indicator = dropIndicator;
    resetDrag();
    if (!sourceName || !indicator) {
      return;
    }
    const sourceDir = splitPath(sourceName).dir;
    const { targetName, side } = indicator;
    if (isGroup) {
      if (!isValidGroupReorder(files, sourceDir, targetName, side)) {
        return;
      }
      mutateFiles((prev) => reorderGroup(prev, sourceDir, targetName, side));
    } else {
      if (!isValidReorder(files, sourceName, targetName, side)) {
        return;
      }
      mutateFiles((prev) => reorderFiles(prev, sourceName, targetName, side));
    }
  };

  // Dragging over the empty space below the last row drops after it. Rows
  // stop propagation, so this only fires for that space.
  const lastSidebarRow = sidebarRows[sidebarRows.length - 1];
  const lastSidebarDropTargetName = !lastSidebarRow
    ? null
    : lastSidebarRow.type === 'group'
      ? lastSidebarRow.firstName
      : lastSidebarRow.file.name;

  const handleSidebarEdgeDragOver = (e) => {
    if (!lastSidebarDropTargetName) {
      return;
    }
    handleTabDragOver(e, lastSidebarDropTargetName, 'after');
  };

  const commitRename = () => {
    const original = renamingName;
    const trimmed = renameValue.trim();
    setRenamingName(null);
    if (!trimmed || trimmed === original) {
      return;
    }
    if (!isSafeFilePath(trimmed)) {
      setAlertMsg(
        'Use a plain file name, optionally nested in folders like ' +
          '"data/input.gms" - ".." and a leading/trailing/double slash ' +
          "aren't allowed.",
      );
      return;
    }
    // A zip can't hold both `x` and `x/y`.
    const clash = files.find(
      (f) =>
        f.name !== original &&
        (f.name === trimmed ||
          f.name.startsWith(`${trimmed}/`) ||
          trimmed.startsWith(`${f.name}/`)),
    );
    if (clash) {
      setAlertMsg(
        clash.name === trimmed
          ? 'A file with that name already exists.'
          : `That name clashes with "${clash.name}" - a file and a folder can't share a name.`,
      );
      return;
    }
    mutateFiles((prev) => {
      const renamed = prev.map((f) =>
        f.name === original ? { ...f, name: trimmed } : f,
      );
      // Moving into another existing folder joins the end of its run.
      const oldDir = splitPath(original).dir;
      const newDir = splitPath(trimmed).dir;
      if (newDir === oldDir) {
        return renamed;
      }
      const destGroup = renamed.filter(
        (f) => f.name !== trimmed && splitPath(f.name).dir === newDir,
      );
      if (destGroup.length === 0) {
        return renamed;
      }
      return reorderFiles(
        renamed,
        trimmed,
        destGroup[destGroup.length - 1].name,
        'after',
      );
    });
    setSavedContent((prev) => {
      if (!prev.has(original)) {
        return prev;
      }
      const next = new Map(prev);
      next.set(trimmed, next.get(original));
      next.delete(original);
      return next;
    });
    releaseFiles([original]);
    if (activeName === original) {
      setActiveName(trimmed);
    }
  };

  const handleContentChange = (name, content) => {
    mutateFiles((prev) =>
      prev.map((f) => (f.name === name ? { ...f, content } : f)),
    );
  };

  // Not a content edit, like the Monaco view state in switchActiveTab.
  const handleGdxViewStateChange = (name, viewState) => {
    setFiles((prev) =>
      prev.map((f) => (f.name === name ? { ...f, viewState } : f)),
    );
  };

  // Excluded files are left out of Run/Save uploads.
  const handleToggleExcluded = (name, excluded) => {
    mutateFiles((prev) =>
      prev.map((f) => (f.name === name ? { ...f, excluded } : f)),
    );
  };

  const jumpToResult = (result) => {
    const target = files.find((f) => f.name === result.name);
    if (!target || isTooLargeForEditor(target)) {
      switchActiveTab(result.name);
    } else if (result.name === activeName) {
      if (editorRef.current) {
        revealLine(editorRef.current, result.line);
      }
    } else {
      switchActiveTab(result.name);
      // Revealed once the newly active tab's editor mounts.
      pendingRevealRef.current = result;
    }
  };

  const handleReplaceAll = () => {
    const next = replaceAcrossFiles(files, searchQuery, replaceValue, {
      matchCase,
      wholeWord,
      useRegex,
    });
    if (searchQuery && next.some((f, i) => f !== files[i])) {
      mutateFiles(() => next);
    }
  };

  const handleFilesDropped = async (acceptedFiles) => {
    if (acceptedFiles.length === 0) {
      return;
    }
    const entries = await filesToEditorEntries(acceptedFiles);
    mutateFiles((prev) => mergeEditorFiles(prev, entries));
    if (entries[0]) {
      switchActiveTab(entries[0].name);
    }
  };

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    onDrop: handleFilesDropped,
    noClick: true,
    noKeyboard: true,
  });

  return (
    <div className="d-flex flex-column h-100 min-h-0">
      {unsavedChangesDialog}
      {showQuickOpen && (
        <QuickOpenPalette
          files={files}
          onSelect={(name) => {
            switchActiveTab(name);
            setShowQuickOpen(false);
          }}
          onClose={() => setShowQuickOpen(false)}
        />
      )}
      <div className="position-relative mb-2">
        <div className="d-flex">
          <Button
            size="sm"
            variant="outline-secondary"
            className="model-file-editor-quick-open-button"
            onClick={() => setShowQuickOpen(true)}
            title="Go to file (Ctrl/Cmd+P)"
          >
            <FileSearch size={14} />
          </Button>
          <div className="model-file-editor-search-input-wrap">
            <Form.Control
              size="sm"
              placeholder="Search across files"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
            <div className="model-file-editor-search-toggles">
              {[
                ['Match Case', 'Aa', matchCase, setMatchCase],
                ['Match Whole Word', 'ab', wholeWord, setWholeWord],
                ['Use Regular Expression', '.*', useRegex, setUseRegex],
              ].map(([label, text, pressed, setPressed]) => (
                <button
                  key={label}
                  type="button"
                  className={cx(
                    'model-file-editor-toggle',
                    pressed && 'active',
                  )}
                  aria-pressed={pressed}
                  aria-label={label}
                  onClick={() => setPressed((v) => !v)}
                  title={label}
                >
                  {text}
                </button>
              ))}
            </div>
          </div>
        </div>
        {searchQuery !== '' && (
          <div className="model-file-editor-search-panel">
            <InputGroup size="sm">
              <Form.Control
                placeholder="Replace"
                value={replaceValue}
                onChange={(e) => setReplaceValue(e.target.value)}
              />
              <Button
                variant="outline-secondary"
                disabled={!searchResults.some((r) => !isGeneratedReadOnly(r))}
                onClick={handleReplaceAll}
              >
                Replace All
              </Button>
            </InputGroup>
            <div className="mt-2 mb-1 text-muted small">
              {searchResults.length === 0
                ? 'No matches'
                : `${plural(searchResults.length, 'matching line')}`}
            </div>
            {searchResults.length > 0 && (
              <ul className="model-file-editor-search-results list-unstyled mb-0">
                {searchResults
                  .slice(0, MAX_VISIBLE_SEARCH_RESULTS)
                  .map((result, idx) => (
                    <li key={`${result.name}:${result.line}:${idx}`}>
                      <button
                        type="button"
                        className="btn btn-link btn-sm p-0 d-block w-100 text-start"
                        onClick={() => jumpToResult(result)}
                      >
                        <span className="d-block fw-semibold">
                          {result.name}:{result.line}
                        </span>
                        <span className="model-file-editor-search-result-snippet">
                          {result.snippet}
                        </span>
                      </button>
                    </li>
                  ))}
              </ul>
            )}
            {searchResults.length > MAX_VISIBLE_SEARCH_RESULTS && (
              <div className="model-file-editor-search-panel-more text-muted small">
                +
                {plural(
                  searchResults.length - MAX_VISIBLE_SEARCH_RESULTS,
                  'more line',
                )}{' '}
                not shown — narrow your search to see them.
              </div>
            )}
          </div>
        )}
      </div>
      <div
        {...getRootProps({
          className: `model-file-editor-dropzone position-relative d-flex flex-column flex-fill min-h-0${isDragActive ? ' model-file-editor-dropzone-active' : ''}`,
        })}
      >
        <input {...getInputProps()} />
        {isDragActive && (
          <div className="model-file-editor-drop-overlay">
            Drop files to add them
          </div>
        )}
        <div className="d-flex flex-fill min-h-0" ref={fileEditorBodyRef}>
          <div
            className="model-file-editor-sidebar"
            style={{ width: sidebarWidth }}
            role="tablist"
            onDoubleClick={handleTabBarDoubleClick}
            onDragOver={handleSidebarEdgeDragOver}
            onDrop={handleTabDrop}
          >
            {showSidebarFilter && (
              <div className="model-file-editor-sidebar-filter">
                <input
                  type="text"
                  className="form-control form-control-sm"
                  placeholder="Filter tabs…"
                  value={sidebarFilter}
                  onChange={(e) => setSidebarFilter(e.target.value)}
                  onClick={(e) => e.stopPropagation()}
                  onDoubleClick={(e) => e.stopPropagation()}
                />
              </div>
            )}
            {sidebarFilterQuery && sidebarRows.length === 0 && (
              <div className="p-2 text-muted small">No matching tabs</div>
            )}
            {files.length === 0 && (
              <div className="p-2 text-muted small">
                Double-click here to add a file, or drop files.
              </div>
            )}
            {sidebarRows.map((row) => {
              if (row.type === 'group') {
                const { dir, count, firstName } = row;
                const groupKey = `group:${dir}`;
                const collapsed = collapsedGroups.has(dir);
                const isDragging = draggingWholeGroup && dir === draggingDir;
                const groupColor = groupColors[dir];
                const hasModified = modifiedDirs.has(dir);
                return (
                  <div
                    key={groupKey}
                    className={cx(
                      'model-file-editor-row',
                      'model-file-editor-group-header',
                      collapsed && 'collapsed',
                      isDragging && 'dragging',
                      hasModified && 'modified',
                      dropIndicator?.key === groupKey &&
                        `drop-${dropIndicator.side}`,
                    )}
                    style={{ borderBottomColor: groupColor || 'transparent' }}
                    role="button"
                    tabIndex={0}
                    aria-expanded={!collapsed}
                    title={`${dir} (${plural(count, 'file')}) - click to ${collapsed ? 'expand' : 'collapse'}, drag to move the whole folder`}
                    draggable
                    onClick={() => toggleGroupCollapsed(dir)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        toggleGroupCollapsed(dir);
                      }
                    }}
                    data-testid={`group-header-${dir}`}
                    onDragStart={(e) => handleGroupDragStart(e, dir)}
                    onDragOver={(e) => handleTabDragOver(e, firstName)}
                    onDrop={handleTabDrop}
                    onDragEnd={resetDrag}
                  >
                    <ChevronRight
                      size={14}
                      className="model-file-editor-group-chevron"
                    />
                    <span className="model-file-editor-group-name">
                      {dir}
                      {hasModified && '*'}
                    </span>
                    <span className="model-file-editor-group-count">
                      {count}
                    </span>
                    <input
                      type="color"
                      className={cx(
                        'model-file-editor-group-color-input',
                        groupColor ? 'set' : 'model-file-editor-row-action',
                      )}
                      value={groupColor || '#6c757d'}
                      title={`Set a color for "${dir}"`}
                      aria-label={`Set a color for ${dir}`}
                      data-testid={`group-color-${dir}`}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) =>
                        handleGroupColorChange(dir, e.target.value)
                      }
                    />
                    {groupColor && (
                      <button
                        type="button"
                        className="model-file-editor-icon-button model-file-editor-row-action"
                        title={`Clear "${dir}"'s color`}
                        aria-label={`Clear ${dir} color`}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleGroupColorChange(dir, null);
                        }}
                      >
                        <X size={10} />
                      </button>
                    )}
                    <button
                      type="button"
                      className="model-file-editor-icon-button model-file-editor-row-action danger"
                      title={`Close all ${plural(count, 'file')} in "${dir}"`}
                      aria-label={`Close all files in ${dir}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setGroupToClose(dir);
                      }}
                    >
                      <X size={12} />
                    </button>
                  </div>
                );
              }

              const { file, dir } = row;
              const { base } = splitPath(file.name);
              const fileKey = `file:${file.name}`;
              const isActive = activeName === file.name;
              const isDragging = draggingWholeGroup
                ? dir === draggingDir
                : file.name === draggingName;
              const modified = isFileModified(file);

              return (
                <div
                  key={file.name}
                  ref={(el) => {
                    if (el) {
                      tabTitleRefs.current.set(file.name, el);
                    } else {
                      tabTitleRefs.current.delete(file.name);
                    }
                  }}
                  role="tab"
                  tabIndex={0}
                  aria-selected={isActive}
                  className={cx(
                    'model-file-editor-row',
                    'model-file-editor-file-row',
                    isActive && 'active',
                    dir && 'model-file-editor-file-row-nested',
                    isDragging && 'dragging',
                    modified && 'modified',
                    dropIndicator?.key === fileKey &&
                      `drop-${dropIndicator.side}`,
                    file.excluded && 'excluded',
                  )}
                  title={
                    file.excluded
                      ? `${file.name} (excluded from Run/Save)`
                      : file.name
                  }
                  data-testid={`tab-title-${file.name}`}
                  draggable={renamingName !== file.name}
                  onClick={() => switchActiveTab(file.name)}
                  onKeyDown={(e) => {
                    if (e.target !== e.currentTarget) {
                      return;
                    }
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      switchActiveTab(file.name);
                    } else if (e.key === 'F2') {
                      e.preventDefault();
                      startRename(file.name);
                    }
                  }}
                  onDragStart={(e) => handleTabDragStart(e, file.name)}
                  onDragOver={(e) => handleTabDragOver(e, file.name)}
                  onDrop={handleTabDrop}
                  onDragEnd={resetDrag}
                >
                  {renamingName === file.name ? (
                    <Form.Control
                      size="sm"
                      autoFocus
                      className="model-file-editor-tab-rename"
                      value={renameValue}
                      title={
                        'Use folder/name.gms to nest this file in a folder - ".." is not allowed.'
                      }
                      onClick={(e) => e.stopPropagation()}
                      onDoubleClick={(e) => e.stopPropagation()}
                      onChange={(e) => setRenameValue(e.target.value)}
                      onBlur={commitRename}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          commitRename();
                        } else if (e.key === 'Escape') {
                          e.preventDefault();
                          setRenamingName(null);
                        }
                      }}
                    />
                  ) : (
                    <>
                      <span
                        className="model-file-editor-tab-name"
                        onDoubleClick={(e) => {
                          e.stopPropagation();
                          startRename(file.name);
                        }}
                      >
                        {base}
                        {modified && '*'}
                      </span>
                      <button
                        type="button"
                        className={cx(
                          'model-file-editor-icon-button',
                          !file.excluded && 'model-file-editor-row-action',
                        )}
                        aria-pressed={Boolean(file.excluded)}
                        aria-label={`Exclude ${file.name} from Run/Save`}
                        title={
                          file.excluded
                            ? 'Excluded from Run/Save - click to include'
                            : 'Exclude from Run/Save'
                        }
                        onClick={(e) => {
                          e.stopPropagation();
                          handleToggleExcluded(file.name, !file.excluded);
                        }}
                      >
                        {file.excluded ? (
                          <EyeOff size={12} />
                        ) : (
                          <Eye size={12} />
                        )}
                      </button>
                      {isContentAvailable(file) && (
                        <button
                          type="button"
                          className="model-file-editor-icon-button model-file-editor-row-action"
                          aria-label={`Download ${file.name}`}
                          title="Download"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleDownloadFile(file);
                          }}
                        >
                          <Download size={12} />
                        </button>
                      )}
                      <button
                        type="button"
                        className="model-file-editor-icon-button model-file-editor-row-action danger"
                        aria-label={`Remove ${file.name}`}
                        title="Remove"
                        onClick={(e) => {
                          e.stopPropagation();
                          setFileToClose(file.name);
                        }}
                      >
                        <X size={12} />
                      </button>
                    </>
                  )}
                </div>
              );
            })}
          </div>
          <div
            className="split-divider"
            aria-label="Resize file sidebar"
            {...sidebarDividerProps}
          />
          <div className="split-pane-fill">
            {files.map((file) => {
              const isActive = activeFile?.name === file.name;
              if (file.kind === 'gdx' && !file.omitted) {
                return (
                  (isActive || visitedGdxNames.has(file.name)) && (
                    <div
                      key={file.name}
                      className={
                        'model-file-editor-pane' + (isActive ? '' : ' d-none')
                      }
                    >
                      <GdxViewer
                        bytes={file.bytes}
                        viewState={file.viewState}
                        onViewStateChange={(viewState) =>
                          handleGdxViewStateChange(file.name, viewState)
                        }
                        settings={gdxSettings}
                        onSettingsChange={onGdxSettingsChange}
                      />
                    </div>
                  )
                );
              }
              return (
                isActive && (
                  <div key={file.name} className="model-file-editor-pane">
                    {file.omitted && (
                      <div className="text-muted p-3">
                        {formatFileSize(file.size)} — this file&apos;s content
                        wasn&apos;t kept in the local draft.
                        <div className="mt-1">
                          Re-add it (or re-run the job) before saving or
                          running.
                        </div>
                      </div>
                    )}
                    {file.kind === 'oversized' && (
                      <div className="text-muted p-3">
                        {formatFileSize(file.size)} — never loaded into the
                        browser, as files over{' '}
                        {formatFileSize(MAX_ZIP_TOTAL_SIZE)}, alone or in total,
                        aren&apos;t opened here.
                        <div className="mt-1">
                          It can&apos;t be included in a Run/Save upload or the
                          Download button&apos;s archive either - get it
                          directly from the job&apos;s results instead.
                        </div>
                      </div>
                    )}
                    {file.kind === 'text' && isTooLargeForEditor(file) && (
                      <div className="d-flex flex-column h-100 min-h-0">
                        <div className="text-muted small p-2">
                          {formatFileSize(new Blob([file.content]).size)} — too
                          large to edit here, showing as read-only plain text.
                        </div>
                        <pre className="model-editor-pre wrap p-2 text-break">
                          {file.content}
                        </pre>
                      </div>
                    )}
                    {file.kind === 'text' && !isTooLargeForEditor(file) && (
                      <div className="d-flex flex-column h-100 min-h-0">
                        <div className="model-file-editor-editor-toolbar">
                          <button
                            type="button"
                            className={
                              'model-file-editor-toggle d-inline-flex align-items-center' +
                              (diffMode ? ' active' : '')
                            }
                            aria-pressed={diffMode}
                            title={
                              diffMode
                                ? 'Showing changes since last save - click to go back to the plain editor'
                                : 'Show changes since last save'
                            }
                            onClick={() => setDiffMode((v) => !v)}
                          >
                            <GitCompare size={13} className="me-1" />
                            Compare to last version
                          </button>
                        </div>
                        <div className="flex-fill min-h-0">
                          <ThemedMonacoEditor
                            filename={file.name}
                            value={file.content}
                            height="100%"
                            options={{ readOnly: isGeneratedReadOnly(file) }}
                            gamsExtraExtensions={gamsExtraExtensions}
                            gamsEolComment={gamsEolComment}
                            original={
                              diffMode
                                ? (savedContent.get(file.name) ?? '')
                                : undefined
                            }
                            onChange={(value) =>
                              handleContentChange(file.name, value ?? '')
                            }
                            onMount={(editor, monaco) => {
                              editorRef.current = editor;
                              monacoRef.current = monaco;
                              if (file.viewState) {
                                editor.restoreViewState(file.viewState);
                              }
                              const pending = pendingRevealRef.current;
                              pendingRevealRef.current = null;
                              if (pending?.name === file.name) {
                                revealLine(editor, pending.line);
                              } else if (renamingName !== file.name) {
                                editor.focus();
                              }
                            }}
                          />
                        </div>
                      </div>
                    )}
                    {file.kind === 'binary' && !file.omitted && (
                      <div className="text-muted p-3">
                        Binary file ({formatFileSize(file.bytes.length)}) — not
                        editable here, kept as-is when the model is saved.
                      </div>
                    )}
                  </div>
                )
              );
            })}
          </div>
        </div>
      </div>
      <ConfirmModal
        show={fileToClose != null}
        onCancel={() => setFileToClose(null)}
        onConfirm={confirmCloseFile}
        confirmLabel="Remove File"
      >
        Remove <code>{fileToClose}</code> from the project? Any changes made to
        it in this session will be discarded.
      </ConfirmModal>
      <ConfirmModal
        show={groupToClose != null}
        onCancel={() => setGroupToClose(null)}
        onConfirm={confirmCloseGroup}
        confirmLabel="Remove Files"
      >
        Remove all {filesInDir(files, groupToClose).length} files in{' '}
        <code>{groupToClose}</code> from the project? Any changes made to them
        in this session will be discarded.
      </ConfirmModal>
    </div>
  );
};

export default ModelFileEditor;
