// Monaco support for GAMS: a Monarch tokenizer plus folding, completion,
// hover, go-to-definition and macro highlighting providers.

export const GAMS_LANGUAGE_ID = 'gams';
export const GAMS_EXTENSIONS = ['.gms', '.inc'];

// Own themes, so comment.todo can be bold and a few GAMS-specific tokens get
// distinct colors; everything else is inherited from the base theme.
export const GAMS_LIGHT_THEME_ID = 'gams-light';
export const GAMS_DARK_THEME_ID = 'gams-dark';

const TOKEN_POSTFIX = '.gams';

const PAIRS = [
  { open: '(', close: ')' },
  { open: '[', close: ']' },
  { open: '{', close: '}' },
  { open: '"', close: '"' },
  { open: "'", close: "'" },
];

// No `folding.markers`: plain marker matching can't keep a $ontext body
// opaque, so folding comes from gamsFoldingRangeProvider instead.
const gamsLanguageConfiguration = {
  comments: {
    // GAMS needs the `*` in column 1, so toggling an indented line won't
    // produce a real comment.
    lineComment: '*',
    blockComment: ['$ontext', '$offtext'],
  },
  brackets: [
    ['(', ')'],
    ['[', ']'],
    ['{', '}'],
  ],
  autoClosingPairs: PAIRS.map((pair) =>
    pair.open === '"' || pair.open === "'"
      ? { ...pair, notIn: ['string', 'comment'] }
      : pair,
  ),
  surroundingPairs: PAIRS,
};

// Directives must start in column 1, but `$` and the name may be separated by
// whitespace (`$  ontext`). A compile-time block is closed only by
// $offEmbeddedCode, an execution-time one only by endEmbeddedCode or
// pauseEmbeddedCode; pause/continue only exist for Python.
const EMBEDDED_BLOCKS = [
  {
    kind: 'compileEmbedded',
    open: '\\$\\s*onembeddedcode[sv]?',
    close: '\\$\\s*offembeddedcode\\b',
  },
  {
    kind: 'executionEmbedded',
    open: 'embeddedcode[sv]?',
    resume: 'continueembeddedcode[sv]?\\b',
    close: '(?:end|pause)embeddedcode\\b',
  },
];

// An opaque block's body is text or another language, closed only by its own
// end marker.
const FOLD_OPENERS = [
  {
    kind: 'ontext',
    start: /^\$\s*ontext\b/i,
    end: /^\$\s*offtext\b/i,
    opaque: true,
  },
  {
    kind: 'onecho',
    start: /^\$\s*onecho[sv]?\b/i,
    end: /^\$\s*offecho\b/i,
    opaque: true,
  },
  {
    kind: 'onput',
    start: /^\$\s*onput[sv]?\b/i,
    end: /^\$\s*offput\b/i,
    opaque: true,
  },
  ...EMBEDDED_BLOCKS.map(({ kind, open, resume, close }) => ({
    kind,
    start: new RegExp(
      `^(?:${[`${open}\\b`, resume].filter(Boolean).join('|')})`,
      'i',
    ),
    end: new RegExp(`^${close}`, 'i'),
    opaque: true,
  })),
  { kind: 'onfold', start: /^\$\s*onfold\b/i, end: /^\$\s*offfold\b/i },
  { kind: 'ifthen', start: /^\$\s*ifthen[ei]?\b/i, end: /^\$\s*endif\b/i },
];

// Replays block directives up to `lastLine`, returning the closed ranges and
// the blocks still open after it.
const walkDirectiveBlocks = (model, lastLine) => {
  const open = [];
  const ranges = [];
  for (let line = 1; line <= lastLine; line += 1) {
    const text = model.getLineContent(line);
    const top = open[open.length - 1];
    if (top?.end.test(text)) {
      ranges.push({ start: top.startLine, end: line });
      open.pop();
    } else if (!top?.opaque) {
      const opener = FOLD_OPENERS.find((o) => o.start.test(text));
      if (opener) {
        open.push({ ...opener, startLine: line });
      }
    }
  }
  return { ranges, open };
};

const computeIndentLevel = (text, tabSize) => {
  let indent = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === ' ') {
      indent += 1;
    } else if (ch === '\t') {
      indent += tabSize - (indent % tabSize);
    } else {
      return indent;
    }
  }
  return -1; // blank/whitespace-only line, ignored
};

// A custom FoldingRangeProvider replaces Monaco's indentation folding rather
// than adding to it, so this reimplements that.
const computeIndentRanges = (model, tabSize = 4) => {
  const lineCount = model.getLineCount();
  const ranges = [];
  // Bottom-up; `endAbove` is one past where a region at that indent ends.
  const stack = [{ indent: -1, endAbove: lineCount + 1 }];

  for (let line = lineCount; line >= 1; line -= 1) {
    const indent = computeIndentLevel(model.getLineContent(line), tabSize);
    if (indent === -1) {
      continue;
    }
    let previous = stack[stack.length - 1];
    if (previous.indent > indent) {
      do {
        stack.pop();
        previous = stack[stack.length - 1];
      } while (previous.indent > indent);

      const endLineNumber = previous.endAbove - 1;
      if (endLineNumber - line >= 1) {
        ranges.push({ start: line, end: endLineNumber });
      }
    }
    if (previous.indent === indent) {
      previous.endAbove = line;
    } else {
      stack.push({ indent, endAbove: line });
    }
  }
  return ranges;
};

// Indentation ranges starting on a directive range's line are dropped to
// avoid duplicate fold icons.
export const gamsFoldingRangeProvider = {
  provideFoldingRanges(model) {
    const { ranges } = walkDirectiveBlocks(model, model.getLineCount());
    const claimedStarts = new Set(ranges.map((r) => r.start));
    const indentRanges = computeIndentRanges(model).filter(
      (r) => !claimedStarts.has(r.start),
    );
    return [...ranges, ...indentRanges];
  },
};

const DOLLAR_DIRECTIVES = [
  ['$ontext', 'Starts a free-form documentation block, closed by $offtext.'],
  ['$offtext', 'Ends an open $ontext documentation block.'],
  ['$onfold', 'Starts a folding region, closed by $offfold.'],
  ['$offfold', 'Ends an open $onfold region.'],
  [
    '$onput',
    'Starts an inline PUT block, closed by $offput - supports %name% substitution, making it a synonym for $onputS.',
  ],
  ['$offput', 'Ends an open $onput/$onputS/$onputV block.'],
  ['$ifthen', 'Starts a compile-time conditional block, closed by $endif.'],
  ['$elseif', 'An additional branch of an open $ifthen block.'],
  ['$else', 'The final branch of an open $ifthen block.'],
  ['$endif', 'Ends an open $ifthen block.'],
  ['$if', 'A single-line compile-time conditional.'],
  ['$include', 'Inlines another file at compile time.'],
  ['$batinclude', 'Inlines another file, passing positional arguments.'],
  ['$set', 'Defines a compile-time text substitution symbol (%name%).'],
  [
    '$setglobal',
    'Defines a compile-time text substitution symbol visible to included files.',
  ],
  ['$eval', 'Evaluates an expression into a compile-time symbol.'],
  ['$macro', 'Defines a compile-time macro.'],
  [
    '$onecho',
    'Starts an inline multi-file echo block, closed by $offecho - supports %name% substitution, making it a synonym for $onechoS.',
  ],
  ['$offecho', 'Ends an open $onecho/$onechoS/$onechoV block.'],
  [
    '$onechoS',
    'Starts an inline multi-file echo block with %name% substitution - the default $onecho behavior, closed by $offecho.',
  ],
  [
    '$onechoV',
    'Starts an inline multi-file echo block verbatim, without %name% substitution, closed by $offecho.',
  ],
  ['$echo', 'Writes a line of text to a file, creating or appending to it.'],
  ['$log', 'Sends a line of text to the log file.'],
  ['$gdxin', 'Opens a GDX file for a following $load.'],
  ['$load', 'Loads symbols from the currently open GDX file.'],
  [
    '$gdxLoad',
    'Opens a GDX file and loads symbols from it in one step (combines $gdxin and $load).',
  ],
  [
    '$loadDC',
    'Loads symbols from the currently open GDX file, with domain checking (errors on data outside a declared domain).',
  ],
  [
    '$loadDCM',
    '$loadDC that merges into an already-assigned symbol (the M suffix) instead of requiring a fresh one.',
  ],
  [
    '$loadDCR',
    "$loadDC that replaces an already-assigned symbol's data entirely (the R suffix) instead of requiring a fresh one.",
  ],
  [
    '$loadFiltered',
    "Loads symbols from the currently open GDX file, silently dropping records outside the target's declared domain instead of erroring.",
  ],
  [
    '$loadFilteredM',
    '$loadFiltered that merges into an already-assigned symbol (the M suffix) instead of requiring a fresh one.',
  ],
  [
    '$loadFilteredR',
    "$loadFiltered that replaces an already-assigned symbol's data entirely (the R suffix) instead of requiring a fresh one.",
  ],
  [
    '$onEmpty',
    'Allows a Set/Parameter declaration to have an empty data list, closed by $offEmpty.',
  ],
  [
    '$offEmpty',
    'Ends an open $onEmpty (an empty data list is an error again).',
  ],
  [
    '$onDelim',
    'Treats a comma (or another configured character) as a data-list delimiter, for reading delimited/CSV-like data, closed by $offDelim.',
  ],
  ['$offDelim', 'Ends an open $onDelim.'],
  [
    '$onEps',
    'Interprets an explicit 0 in a data list as EPS instead of a literal zero, closed by $offEps.',
  ],
  ['$offEps', 'Ends an open $onEps (0 is a literal zero again).'],
  [
    '$onListing',
    'Resumes echoing input lines (e.g. from a following $include) to the listing file.',
  ],
  [
    '$offListing',
    'Stops echoing input lines (e.g. from a following $include) to the listing file.',
  ],
  [
    '$onembeddedCode',
    'Starts an embedded Python/Connect code block, closed by $offembeddedCode - supports %name% substitution, making it a synonym for $onembeddedCodeS.',
  ],
  [
    '$offembeddedCode',
    'Ends an open $onembeddedCode/$onembeddedCodeS/$onembeddedCodeV block.',
  ],
  ['$exit', 'Stops compilation immediately.'],
  ['$stop', 'Stops compilation immediately.'],
  ['$title', 'Sets the page title used in the listing file.'],
  [
    '$abort',
    'Issues an error message and stops compilation immediately (or just warns, with the .noError modifier).',
  ],
  ['$call', 'Runs another program during compilation.'],
  ['$callTool', 'Runs a GAMS tool during compilation.'],
  ['$clear', "Resets an identifier's data to its default value."],
  ['$clearError', 'Clears any compilation errors recorded so far.'],
  ['$clearErrors', 'Clears any compilation errors recorded so far.'],
  [
    '$comment',
    'Sets the character used to start a full-line comment (the default is *).',
  ],
  ['$compress', 'Creates a compressed GAMS system (save) file.'],
  [
    '$declareAndLoad',
    'Declares and loads every symbol from a GDX file in one step.',
  ],
  ['$decompress', 'Decompresses a compressed GAMS system file.'],
  [
    '$dollar',
    'Sets the character used to mark a dollar control option (the default is $).',
  ],
  ['$double', 'Switches the listing file to double-spaced output.'],
  ['$drop', 'Removes a scoped compile-time variable.'],
  ['$dropEnv', 'Removes an OS environment variable.'],
  ['$dropGlobal', 'Removes a global compile-time variable.'],
  ['$dropLocal', 'Removes a local compile-time variable.'],
  ['$echoN', 'Writes text to a file without ending the line, unlike $echo.'],
  ['$eject', 'Advances the listing file to the next page.'],
  [
    '$elseIfE',
    'An additional $ifThenE branch, comparing an evaluated expression.',
  ],
  ['$elseIfI', 'An additional $ifThenI branch, comparing case-insensitively.'],
  ['$encrypt', 'Creates an encrypted GAMS system file.'],
  ['$eolCom', 'Sets the end-of-line comment character(s).'],
  ['$error', 'Issues a compile-time error message.'],
  ['$escape', 'Sets the character used to escape a literal % sign.'],
  [
    '$evalGlobal',
    'Evaluates an expression into a global compile-time variable.',
  ],
  ['$evalLocal', 'Evaluates an expression into a local compile-time variable.'],
  ['$expose', 'Removes all access-control restrictions from a protected file.'],
  ['$funcLibIn', 'Loads an extrinsic function library.'],
  ['$gdxLoadAll', 'Loads every symbol GAMS recognizes from a GDX file.'],
  ['$gdxOut', 'Opens a GDX file for output.'],
  ['$gdxUnload', 'Writes symbols to a GDX file.'],
  ['$goto', 'Jumps to the line marked by the matching $label.'],
  ['$hidden', "Ignores the following text - it's neither compiled nor listed."],
  [
    '$hiddenCall',
    'Runs another program during compilation, without echoing it to the listing file.',
  ],
  [
    '$hiddenCallTool',
    'Runs a GAMS tool during compilation, without echoing it to the listing file.',
  ],
  ['$hide', 'Hides one or more objects from the user.'],
  [
    '$ifE',
    'A single-line compile-time conditional comparing an evaluated expression.',
  ],
  [
    '$ifI',
    'A single-line compile-time conditional, comparing case-insensitively.',
  ],
  [
    '$ifThenE',
    'Starts a compile-time conditional block comparing an evaluated expression, closed by $endif.',
  ],
  [
    '$ifThenI',
    'Starts a compile-time conditional block, comparing case-insensitively, closed by $endif.',
  ],
  ['$inlineCom', 'Sets the in-line comment character pair.'],
  ['$kill', 'Removes all data associated with an identifier.'],
  ['$label', 'Marks a line as a $goto jump target.'],
  ['$libInclude', "Inlines a file from GAMS's own library directory."],
  [
    '$lines',
    'Reserves the next given number of lines on the current listing page.',
  ],
  [
    '$loadIdx',
    'Loads symbols from a GDX file that was written using an indexed write.',
  ],
  [
    '$loadM',
    'Loads symbols from the currently open GDX file, merging into an already-assigned symbol.',
  ],
  [
    '$loadR',
    "Loads symbols from the currently open GDX file, replacing an already-assigned symbol's data.",
  ],
  ['$maxCol', "Sets the input file's right-hand margin."],
  [
    '$maxGoTo',
    'Sets the maximum number of $goto jumps allowed to the same $label.',
  ],
  ['$minCol', "Sets the input file's left-hand margin."],
  ['$offCheckErrorLevel', 'Ends an open $onCheckErrorLevel.'],
  ['$offDigit', 'Turns off the numeric-precision check on data values.'],
  [
    '$offDollar',
    'Stops echoing dollar control option lines to the listing file.',
  ],
  ['$offDotL', 'Stops assuming .l for a variable used in an assignment.'],
  ['$offDotScale', 'Ends an open $onDotScale.'],
  [
    '$offECImplicitLoad',
    'Disallows implicit loading from an embedded code section.',
  ],
  [
    '$offEmbedded',
    'Disallows embedded text or data in Set/Parameter statements.',
  ],
  [
    '$offEnd',
    'Disallows the alternate ($use205-style) program control syntax.',
  ],
  ['$offEolCom', 'Ends an open $onEolCom.'],
  ['$offEpsToZero', 'Stops interpreting EPS as zero when writing to GDX.'],
  ['$offExternalInput', 'Ends an open $onExternalInput section.'],
  ['$offExternalOutput', 'Ends an open $onExternalOutput section.'],
  ['$offExpand', 'Stops expanding macros when processing macro arguments.'],
  [
    '$offFiltered',
    'Switches $load/$gdxLoad back to domain-checked (unfiltered) reads.',
  ],
  ['$offGlobal', "Disallows inheriting the parent file's own settings."],
  [
    '$offIDCProtect',
    'Allows an external input symbol to be changed at execution time.',
  ],
  [
    '$offImplicitAssign',
    'Raises compilation error 141 for a symbol that was never assigned.',
  ],
  ['$offInclude', 'Stops echoing $include file names to the listing file.'],
  ['$offInline', 'Ends an open $onInline.'],
  ['$offLocal', 'Limits .local nesting back to one level.'],
  ['$offLog', 'Turns off line logging.'],
  ['$offMacro', 'Stops recognizing macros for expansion.'],
  ['$offMargin', 'Turns margin marking off.'],
  [
    '$offMulti',
    'Ends an open $onMulti/$onMultiR (redefining an already-assigned symbol is an error again).',
  ],
  [
    '$offNestCom',
    'Ends an open $onNestCom (a nested comment is an error again).',
  ],
  ['$offOrder', 'Allows lag/lead operations on dynamic or unordered sets too.'],
  [
    '$offRecurse',
    'Disables a $include file including itself, directly or indirectly.',
  ],
  [
    '$offStrictSingleton',
    "Takes only the first element when a singleton set's own data statement lists more than one.",
  ],
  [
    '$offSuffixAlgebraVars',
    'Disallows a suffixed variable (e.g. x.l) in model algebra.',
  ],
  [
    '$offSuffixDLVars',
    'Disallows a domain-limited variable with a suffix in a model.',
  ],
  ['$offSymList', 'Turns the symbol listing off.'],
  ['$offSymXRef', 'Turns the symbol cross-reference listing off.'],
  [
    '$offTroll',
    "Stops recognizing Troll-style periodicity in a set's own sequence definitions.",
  ],
  ['$offUElList', 'Turns off the unique-element listing.'],
  ['$offUElXRef', 'Turns off the unique-element cross-reference listing.'],
  ['$offUni', 'Disallows a domain violation in an assignment.'],
  ['$offUNDF', 'Disallows UNDF as input data.'],
  ['$offUpper', 'Switches listing output back to mixed case.'],
  ['$offVerbatim', 'Ends an open $onVerbatim copy.'],
  ['$offWarning', 'Stops converting certain domain errors into warnings.'],
  [
    '$onCheckErrorLevel',
    "Raises a compilation error if errorLevel isn't 0 after a $call/$hiddenCall, closed by $offCheckErrorLevel.",
  ],
  [
    '$onDigit',
    'Turns on the numeric-precision check on data values, closed by $offDigit.',
  ],
  [
    '$onDollar',
    'Echoes dollar control option lines to the listing file, closed by $offDollar.',
  ],
  [
    '$onDotL',
    'Assumes .l for a variable used in an assignment or put statement, closed by $offDotL.',
  ],
  [
    '$onDotScale',
    'Assumes .scale for a variable/equation used in an assignment or put statement, closed by $offDotScale.',
  ],
  [
    '$onECImplicitLoad',
    'Allows implicit loading from an embedded code section, closed by $offECImplicitLoad.',
  ],
  [
    '$onEmbedded',
    'Allows embedded text or data in Set/Parameter statements, closed by $offEmbedded.',
  ],
  [
    '$onEnd',
    'Allows the alternate ($use205-style) program control syntax, closed by $offEnd.',
  ],
  [
    '$onEolCom',
    'Starts recognizing the $eolCom end-of-line comment character(s), closed by $offEolCom.',
  ],
  [
    '$onEpsToZero',
    'Interprets EPS as zero when writing to GDX, closed by $offEpsToZero.',
  ],
  [
    '$onExternalInput',
    'Starts an external-input section, closed by $offExternalInput.',
  ],
  [
    '$onExternalOutput',
    'Starts an external-output section, closed by $offExternalOutput.',
  ],
  [
    '$onExpand',
    'Expands macros when processing macro arguments, closed by $offExpand.',
  ],
  [
    '$onFiltered',
    'Switches $load/$gdxLoad to filtered reads (see $loadFiltered), closed by $offFiltered.',
  ],
  [
    '$onGlobal',
    "Forces inheriting the parent file's own settings, closed by $offGlobal.",
  ],
  [
    '$onIDCProtect',
    'Protects an external input symbol from being changed at execution time, closed by $offIDCProtect.',
  ],
  [
    '$onImplicitAssign',
    'Suppresses compilation error 141, implicitly assigning a symbol that was never assigned, closed by $offImplicitAssign.',
  ],
  [
    '$onInclude',
    'Echoes $include file names to the listing file, closed by $offInclude.',
  ],
  [
    '$onInline',
    'Starts recognizing the $inlineCom in-line comment characters, closed by $offInline.',
  ],
  [
    '$onLocal',
    'Removes the limit on .local nesting depth, closed by $offLocal.',
  ],
  ['$onLog', 'Resets line logging, closed by $offLog.'],
  [
    '$onMacro',
    'Resumes recognizing macros for expansion, closed by $offMacro.',
  ],
  ['$onMargin', 'Turns margin marking on, closed by $offMargin.'],
  [
    '$onMulti',
    'Allows redefining an already-assigned symbol by merging in new data, closed by $offMulti.',
  ],
  [
    '$onMultiR',
    'Allows redefining an already-assigned symbol by replacing its data outright, closed by $offMulti.',
  ],
  [
    '$onNestCom',
    'Allows a comment nested inside another, closed by $offNestCom.',
  ],
  [
    '$onOrder',
    'Restricts lag/lead operations to constant, ordered sets only, closed by $offOrder.',
  ],
  [
    '$onEmbeddedCodeS',
    'Starts an embedded Python/Connect code block with %name% substitution - the default $onembeddedCode behavior, closed by $offembeddedCode.',
  ],
  [
    '$onEmbeddedCodeV',
    'Starts an embedded Python/Connect code block verbatim, without %name% substitution, closed by $offembeddedCode.',
  ],
  [
    '$onPutS',
    'Starts an inline PUT block with %name% substitution - the default $onput behavior, closed by $offput.',
  ],
  [
    '$onPutV',
    'Starts an inline PUT block verbatim, without %name% substitution, closed by $offput.',
  ],
  [
    '$onRecurse',
    'Allows a $include file to include itself, directly or indirectly, closed by $offRecurse.',
  ],
  [
    '$onStrictSingleton',
    "Raises an error when a singleton set's own data statement lists more than one element, closed by $offStrictSingleton.",
  ],
  [
    '$onSuffixAlgebraVars',
    'Allows a suffixed variable (e.g. x.l) in model algebra, closed by $offSuffixAlgebraVars.',
  ],
  [
    '$onSuffixDLVars',
    'Allows a domain-limited variable with a suffix in a model, closed by $offSuffixDLVars.',
  ],
  ['$onSymList', 'Turns the symbol listing on.'],
  ['$onSymXRef', 'Turns the symbol cross-reference listing on.'],
  [
    '$onTroll',
    "Recognizes Troll-style periodicity in a set's own sequence definitions, closed by $offTroll.",
  ],
  ['$onUElList', 'Turns the unique-element listing on, closed by $offUElList.'],
  [
    '$onUElXRef',
    'Turns the unique-element cross-reference listing on, closed by $offUElXRef.',
  ],
  ['$onUni', 'Allows a domain violation in an assignment, closed by $offUni.'],
  ['$onUNDF', 'Allows UNDF as input data, closed by $offUNDF.'],
  [
    '$onUpper',
    'Switches listing output to all upper case, closed by $offUpper.',
  ],
  [
    '$onVerbatim',
    'Copies the following lines verbatim (requires dumpopt >= 10), closed by $offVerbatim.',
  ],
  [
    '$onWarning',
    'Converts certain domain errors into warnings instead of errors, closed by $offWarning.',
  ],
  ['$phantom', 'Defines a phantom (placeholder) set element.'],
  ['$prefixPath', 'Prefixes the OS PATH environment variable.'],
  ['$protect', 'Protects one or more objects from being modified by the user.'],
  ['$purge', 'Removes an object and all data associated with it.'],
  [
    '$remark',
    'A comment line whose own line number is suppressed from messages.',
  ],
  ['$save', 'Creates a GAMS save (.g00) file during compilation.'],
  ['$xsave', 'Creates a compressed GAMS save (.g00) file during compilation.'],
  [
    '$scratchFileName',
    'Sets the name for a temporary file in the scratch directory.',
  ],
  [
    '$setArgs',
    'Defines local compile-time variables from a positional argument list.',
  ],
  ['$setComps', 'Unpacks a dotted name into separate compile-time variables.'],
  ['$setDDList', 'Checks a list of double-dash GAMS command-line parameters.'],
  ['$setEnv', 'Defines an OS environment variable.'],
  [
    '$setNames',
    'Unpacks a filename into separate local compile-time variables.',
  ],
  ['$shift', 'Shifts a bat/lib/sysInclude file argument list left by one.'],
  [
    '$show',
    'Shows the current compile-time variables, macros, and active files.',
  ],
  ['$showFiles', 'Shows the active input and $include files.'],
  ['$showMacros', 'Shows the currently defined macros.'],
  ['$showVariables', 'Shows the current compile-time variables.'],
  ['$single', 'Switches the listing file back to single-spaced output.'],
  ['$slice', "Resets a slice of a symbol's own data to its default value."],
  [
    '$splitOption',
    'Unpacks a key/value pair into scoped compile-time variables.',
  ],
  ['$stars', 'Sets the "****" marker characters used in the listing file.'],
  ['$sTitle', 'Sets the subtitle and starts a new listing page.'],
  ['$sysInclude', "Inlines a file from GAMS's own system directory."],
  ['$terminate', 'Stops compilation and execution immediately.'],
  ['$unLoad', 'Writes symbols to a previously opened GDX file.'],
  ['$use205', 'Switches to the GAMS release 2.05 language syntax.'],
  ['$use225', 'Switches to the GAMS release 2.25 language syntax.'],
  ['$use999', 'Switches to the latest GAMS language syntax.'],
  ['$version', 'Checks the GAMS compiler version number.'],
  ['$warning', 'Issues a compile-time warning message.'],
];

// Keyed without the `$`, which isn't part of Monaco's hover word.
const DOLLAR_DIRECTIVE_DOCS = new Map(
  DOLLAR_DIRECTIVES.map(([label, documentation]) => [
    label.slice(1).toLowerCase(),
    documentation,
  ]),
);

const GENERAL_KEYWORD_DOCS = [
  [
    'set',
    'Declares a set - a collection of elements used to index other symbols.',
  ],
  [
    'sets',
    'Declares one or more sets - a collection of elements used to index other symbols.',
  ],
  ['parameter', 'Declares a parameter - a symbol holding fixed numeric data.'],
  [
    'parameters',
    'Declares one or more parameters - symbols holding fixed numeric data.',
  ],
  ['scalar', 'Declares a scalar - a single fixed numeric value.'],
  ['scalars', 'Declares one or more scalars - single fixed numeric values.'],
  [
    'variable',
    'Declares a variable - a symbol whose value is determined by solving the model.',
  ],
  [
    'variables',
    'Declares one or more variables - symbols whose values are determined by solving the model.',
  ],
  ['equation', 'Declares an equation - a named relationship used in a model.'],
  [
    'equations',
    'Declares one or more equations - named relationships used in a model.',
  ],
  ['table', 'Declares a table - a parameter entered in tabular layout.'],
  ['alias', 'Declares an alternate name for an existing set.'],
  ['singleton', 'Modifier: declares a set restricted to exactly one element.'],
  ['acronym', 'Declares an acronym - a named symbolic (non-numeric) value.'],
  [
    'acronyms',
    'Declares one or more acronyms - named symbolic (non-numeric) values.',
  ],
  ['file', 'Declares a file handle used with put/putclose statements.'],
  [
    'files',
    'Declares one or more file handles used with put/putclose statements.',
  ],
  ['model', 'Declares a model - a named collection of equations to solve.'],
  [
    'models',
    'Declares one or more models - named collections of equations to solve.',
  ],
  ['positive', 'Modifier: restricts a variable to non-negative values.'],
  ['negative', 'Modifier: restricts a variable to non-positive values.'],
  ['binary', 'Modifier: restricts a variable to the values 0 or 1.'],
  ['integer', 'Modifier: restricts a variable to integer values.'],
  ['free', 'Modifier: leaves a variable unbounded (the default).'],
  ['sos1', 'Modifier: declares a special-ordered set of type 1.'],
  ['sos2', 'Modifier: declares a special-ordered set of type 2.'],
  ['solve', 'Solves a model using the specified solve type.'],
  ['display', 'Writes the value of one or more symbols to the listing file.'],
  ['option', 'Sets a GAMS option/control parameter.'],
  ['options', 'Sets one or more GAMS options/control parameters.'],
  ['loop', 'Repeats a block of statements once per element of a set.'],
  ['if', 'Conditionally executes a block of statements at run time.'],
  ['else', 'The alternate branch of an if statement.'],
  ['elseif', 'An additional branch of an if statement.'],
  ['while', 'Repeats a block of statements while a condition holds.'],
  ['for', 'Repeats a block of statements over a numeric range.'],
  ['repeat', 'Repeats a block of statements until a condition holds.'],
  ['until', 'The exit condition of a repeat statement.'],
  ['abort', 'Stops execution immediately, optionally printing a message.'],
  ['execute', 'Runs an external command at run time.'],
  ['execute_unload', 'Writes symbols to a GDX file at run time.'],
  ['execute_load', 'Loads symbols from a GDX file at run time.'],
  [
    'execute_loaddc',
    'Loads symbols from a GDX file at run time, with domain checking.',
  ],
  ['put', 'Writes formatted output to a file.'],
  ['putclose', 'Writes formatted output to a file and closes it.'],
  ['putpage', 'Starts a new page in a put output file.'],
  [
    'puttl',
    'Starts a new page in a put output file, repeating its top-of-page text.',
  ],
  ['putfmcl', 'Closes a put output file used for a submodel (frame) call.'],
  ['putheader', 'Writes the header text for a put output file.'],
  ['sum', 'Sums an indexed expression over a set.'],
  ['prod', 'Multiplies an indexed expression over a set.'],
  ['smax', 'The largest value of an indexed expression over a set.'],
  ['smin', 'The smallest value of an indexed expression over a set.'],
  ['sand', 'True if an indexed expression holds for every element of a set.'],
  ['sor', 'True if an indexed expression holds for any element of a set.'],
  ['ord', "An element's position within its (ordered) set."],
  ['card', 'The number of elements in a set.'],
  ['sameas', 'True if two set elements are the same label.'],
  ['diag', '1 if two set elements are the same label, else 0.'],
  [
    'tables',
    'Declares one or more tables - parameters entered in tabular layout.',
  ],
  [
    'nonnegative',
    'Modifier: restricts a variable to non-negative values (same as positive).',
  ],
  [
    'semicont',
    'Modifier: declares semi-continuous variables (0 or between their bounds).',
  ],
  [
    'semiint',
    'Modifier: declares semi-integer variables (0 or an integer between their bounds).',
  ],
  ['logic', 'Modifier: declares logic equations.'],
  ['function', 'Declares an extrinsic function from a function library.'],
  [
    'functions',
    'Declares one or more extrinsic functions from function libraries.',
  ],
  ['procedure'],
  ['procedures'],
  ['break', 'Leaves the innermost loop, while, for or repeat statement.'],
  [
    'continue',
    'Continues with the next iteration of the innermost loop statement.',
  ],
  ['puthd', 'Writes to the header block of a put output file.'],
  ['puttitle', 'Writes to the title block of a put output file.'],
  ['putclear'],
  [
    'put_utility',
    'Runs a put utility command, e.g. to show a message or run a shell command.',
  ],
  [
    'put_utilities',
    'Runs a put utility command, e.g. to show a message or run a shell command.',
  ],
  [
    'execute_loadpoint',
    'Loads levels and marginals from a GDX point file at run time.',
  ],
  ['execute_loadhandle'],
  [
    'execute_unloaddi',
    'Writes symbols to a GDX file at run time, with the elements of their domains.',
  ],
  ['execute_unloadidx', 'Writes indexed parameters to a GDX file at run time.'],
  ['gdxload'],
  [
    'system',
    'Predefined symbol whose attributes describe the GAMS system, e.g. system.date.',
  ],
  // Reserved only with $onEnd, which enables this block syntax.
  ['do'],
  ['then'],
  ['endfor'],
  ['endif'],
  ['endloop'],
  ['endwhile'],
];

const BUILTIN_FUNCTION_DOCS = [
  ['abs', 'The absolute value of a number.'],
  ['ceil', 'The smallest integer greater than or equal to a number.'],
  ['cos', 'The cosine of an angle in radians.'],
  ['div', 'Integer division, truncated toward zero.'],
  ['div0', 'Integer division, truncated toward zero; 0 if dividing by 0.'],
  ['exp', 'The exponential function (e raised to a power).'],
  ['floor', 'The largest integer less than or equal to a number.'],
  ['frac', 'The fractional part of a number.'],
  ['log', 'The natural (base e) logarithm of a number.'],
  ['log10', 'The base-10 logarithm of a number.'],
  ['log2', 'The base-2 logarithm of a number.'],
  ['max', 'The largest of two or more values.'],
  ['min', 'The smallest of two or more values.'],
  ['mod', 'The remainder of dividing one number by another.'],
  ['power', 'Raises a number to a (possibly non-integer) power.'],
  ['round', 'Rounds a number to the nearest integer (or decimal place).'],
  ['sign', 'The sign of a number: -1, 0, or 1.'],
  ['sin', 'The sine of an angle in radians.'],
  ['sqr', 'The square of a number.'],
  ['sqrt', 'The square root of a number.'],
  ['tan', 'The tangent of an angle in radians.'],
  ['trunc', 'The integer part of a number, truncated toward zero.'],
  ['uniform', 'A uniformly distributed random number between two bounds.'],
  ['uniformint', 'A uniformly distributed random integer between two bounds.'],
  ['normal', 'A normally distributed random number with a mean and std dev.'],
  ['arctan', 'The arctangent of a number, in radians.'],
  ['errorf', 'The cumulative standard normal distribution function.'],
  ['gamma', 'The gamma function.'],
  ['mapval', 'The numeric value GAMS uses to represent a special value.'],
  ['ifthen', 'Returns one of two values depending on a condition.'],
];

// GAMS's other intrinsic functions, without hover docs.
const OTHER_BUILTIN_FUNCTIONS = [
  'arccos',
  'arcsin',
  'arctan2',
  'beta',
  'betaReg',
  'binomial',
  'centropy',
  'cosh',
  'cvPower',
  'eDist',
  'entropy',
  'execSeed',
  'fact',
  'gammaReg',
  'logBeta',
  'logGamma',
  'logit',
  'lseMax',
  'lseMaxSc',
  'lseMin',
  'lseMinSc',
  'ncpCM',
  'ncpF',
  'ncpVUpow',
  'ncpVUsin',
  'pi',
  'poly',
  'randBinomial',
  'randLinear',
  'randTriangle',
  'rPower',
  'sigmoid',
  'signPower',
  'sinh',
  'slexp',
  'sllog10',
  'slrec',
  'sqexp',
  'sqlog10',
  'sqrec',
  'tanh',
  'vcPower',
  'bool_and',
  'bool_eqv',
  'bool_imp',
  'bool_not',
  'bool_or',
  'bool_xor',
  'rel_eq',
  'rel_ge',
  'rel_gt',
  'rel_le',
  'rel_lt',
  'rel_ne',
  'gday',
  'gdow',
  'ghour',
  'gleap',
  'gmillisec',
  'gminute',
  'gmonth',
  'gsecond',
  'gyear',
  'jdate',
  'jnow',
  'jstart',
  'jtime',
  'embeddedHandle',
  'errorLevel',
  'execError',
  'gamsRelease',
  'gamsVersion',
  'handleCollect',
  'handleDelete',
  'handleStatus',
  'handleSubmit',
  'heapFree',
  'heapLimit',
  'heapSize',
  'jobHandle',
  'jobKill',
  'jobStatus',
  'jobTerminate',
  'licenseLevel',
  'licenseStatus',
  'maxExecError',
  'numCores',
  'platformCode',
  'readyCollect',
  'sleep',
  'timeClose',
  'timeComp',
  'timeElapsed',
  'timeExec',
  'timeStart',
];

const OPERATOR_WORD_DOCS = [
  ['and', 'Logical AND (true unless either side is zero/false).'],
  ['or', 'Logical OR (true unless both sides are zero/false).'],
  ['xor', 'Logical exclusive OR.'],
  ['not', 'Logical negation.'],
  ['imp', 'Logical implication.'],
  ['eqv', 'Logical equivalence.'],
];

// Statement syntax that isn't reserved.
const STATEMENT_KEYWORD_DOCS = [
  ['to', 'Counts up to the end value in a for statement.'],
  ['downto', 'Counts down to the end value in a for statement.'],
  ['by', 'Sets the step size in a for statement.'],
  ['using', 'Specifies the model type for a solve statement.'],
  [
    'minimizing',
    'Specifies the objective variable to minimize in a solve statement.',
  ],
  [
    'maximizing',
    'Specifies the objective variable to maximize in a solve statement.',
  ],
];

const KEYWORD_DOCS = new Map(
  [
    ...GENERAL_KEYWORD_DOCS,
    ...BUILTIN_FUNCTION_DOCS,
    ...OPERATOR_WORD_DOCS,
    ...STATEMENT_KEYWORD_DOCS,
  ].filter(([, doc]) => doc),
);

// GAMS's reserved words, so one appearing always starts a new statement
// rather than naming a symbol. Built-in functions aren't reserved.
const GENERAL_KEYWORDS = GENERAL_KEYWORD_DOCS.map(([name]) => name);
const STATEMENT_KEYWORDS = STATEMENT_KEYWORD_DOCS.map(([name]) => name);
const BUILTIN_FUNCTIONS = [
  ...BUILTIN_FUNCTION_DOCS.map(([name]) => name),
  ...OTHER_BUILTIN_FUNCTIONS,
];

const SOLVE_TYPES = [
  'lp',
  'nlp',
  'mip',
  'minlp',
  'mcp',
  'mpec',
  'rmpec',
  'cns',
  'dnlp',
  'rminlp',
  'rmip',
  'qcp',
  'miqcp',
  'rmiqcp',
  'emp',
];

// Statement keywords that aren't $ directives.
const EXTRA_KEYWORDS = [
  'embeddedCode',
  'endEmbeddedCode',
  'pauseEmbeddedCode',
  'continueEmbeddedCode',
];

const directiveItem = (monaco, range, [label, documentation], sortText) => ({
  label,
  kind: monaco.languages.CompletionItemKind.Keyword,
  insertText: label,
  documentation,
  range,
  sortText,
});

// Closers/branches of the enclosing block, sorted ahead of the general list.
const CONTEXT_DIRECTIVES = {
  ontext: [['$offtext', 'Ends this $ontext documentation block.']],
  onecho: [['$offecho', 'Ends this $onecho block.']],
  onput: [['$offput', 'Ends this $onput block.']],
  ifthen: [
    ['$elseif', 'An additional branch of this $ifthen block.'],
    ['$else', 'The final branch of this $ifthen block.'],
    ['$endif', 'Ends this $ifthen block.'],
  ],
  compileEmbedded: [['$offEmbeddedCode', 'Ends this $onEmbeddedCode block.']],
  executionEmbedded: [
    ['endEmbeddedCode', 'Ends this embeddedCode block.'],
    [
      'pauseEmbeddedCode',
      'Pauses this embeddedCode block, to be resumed by continueEmbeddedCode.',
    ],
  ],
};

export const createGamsCompletionProvider = (monaco) => ({
  triggerCharacters: ['$'],
  provideCompletionItems(model, position) {
    const word = model.getWordUntilPosition(position);
    const range = {
      startLineNumber: position.lineNumber,
      endLineNumber: position.lineNumber,
      startColumn: word.startColumn,
      endColumn: word.endColumn,
    };
    const lineContent = model.getLineContent(position.lineNumber);
    // `$` isn't a word character but is part of every directive label, so an
    // already-typed `$` must be replaced too.
    const hasLeadingDollar = lineContent.charAt(word.startColumn - 2) === '$';
    const directiveRange = hasLeadingDollar
      ? { ...range, startColumn: word.startColumn - 1 }
      : range;
    const textBeforeCursor = lineContent.slice(0, position.column - 1);
    const block = walkDirectiveBlocks(model, position.lineNumber - 1).open.at(
      -1,
    );
    const contextDirectives = CONTEXT_DIRECTIVES[block?.kind] ?? [];

    if (block?.opaque) {
      return {
        suggestions: contextDirectives.map((d) =>
          directiveItem(monaco, directiveRange, d),
        ),
      };
    }

    const suggestions = [];

    // Directives only start in column 1.
    if (/^\$?\w*$/.test(textBeforeCursor)) {
      const contextLabels = new Set(contextDirectives.map(([label]) => label));
      contextDirectives.forEach((d) =>
        suggestions.push(directiveItem(monaco, directiveRange, d, `0${d[0]}`)),
      );
      DOLLAR_DIRECTIVES.filter(([label]) => !contextLabels.has(label)).forEach(
        (d) =>
          suggestions.push(
            directiveItem(monaco, directiveRange, d, `1${d[0]}`),
          ),
      );
    }

    if (/\busing\s+\w*$/i.test(textBeforeCursor)) {
      SOLVE_TYPES.forEach((type) =>
        suggestions.push({
          label: type,
          kind: monaco.languages.CompletionItemKind.EnumMember,
          insertText: type,
          detail: 'solve type',
          range,
          sortText: `0${type}`,
        }),
      );
    }

    [...GENERAL_KEYWORDS, ...STATEMENT_KEYWORDS, ...EXTRA_KEYWORDS].forEach(
      (kw) =>
        suggestions.push({
          label: kw,
          kind: monaco.languages.CompletionItemKind.Keyword,
          insertText: kw,
          range,
        }),
    );

    return { suggestions };
  },
});

// Data list: one label per element, each with optional explanatory text.
const SET_LIKE_KEYWORDS = ['set', 'sets'];

// Data list: label/number pairs.
const VALUE_LIKE_KEYWORDS = [
  'parameter',
  'parameters',
  'scalar',
  'scalars',
  'variable',
  'variables',
];

// Data list highlighted as one opaque block.
const OTHER_DECLARATION_KEYWORDS = [
  'equation',
  'equations',
  'model',
  'models',
  'file',
  'files',
  'acronym',
  'acronyms',
];

// One symbol, no `/data/` list: a column-header row and data rows up to `;`.
const TABLE_KEYWORDS = ['table', 'tables'];

const DECLARATION_KEYWORDS = [
  ...SET_LIKE_KEYWORDS,
  ...VALUE_LIKE_KEYWORDS,
  ...OTHER_DECLARATION_KEYWORDS,
  ...TABLE_KEYWORDS,
];

const GENERAL_KEYWORD_ALTERNATION = GENERAL_KEYWORDS.join('|');

const NAME = '[a-zA-Z_]\\w*';
const DOMAIN = '(?:\\([^)]*\\))?';
const QUOTES = ["'", '"'];
const TODO = '\\bTODO\\b';
const AT_EOL = '(?=[ \\t]*$)';

// GAMS replaces %name% textually before parsing, as well as a $batInclude
// file's arguments %1, %2, ..., its name %0 and the dollar symbol %$, so they
// may be part of any token. Each part becomes its own token, and only a
// token's last part makes the token's transition.
// `(?!\d)` keeps a number whole, so a split never backtracks into it.
const SUBSTITUTION_BODY = '(?:[a-zA-Z_][\\w.]*%|\\d+(?!\\d)|\\$)';
const SUBSTITUTION = `%${SUBSTITUTION_BODY}`;
const SUBSTITUTIONS = `(?:${SUBSTITUTION})+`;
const SUBSTITUTED = 'variable.predefined';

// A character not in `excluded` that doesn't start a substitution.
const charExcept = (excluded) =>
  `(?:[^${excluded}%]|%(?!${SUBSTITUTION_BODY}))`;

// A domain without substitutions, which then stays part of its name's token.
const PLAIN_DOMAIN = '(?:\\([^)%]*\\))?';

// `next` is a state name, or extra action fields such as `switchTo`; for a
// group action it applies to the last group.
const action = (token, next) => {
  if (Array.isArray(token)) {
    return [...token.slice(0, -1), action(token.at(-1), next)];
  }
  if (!next) {
    return token;
  }
  return typeof next === 'string' ? { token, next } : { token, ...next };
};

// Sibling states switch rather than push, so the stack stays shallow however
// many lines a declaration spans.
const to = (state) => ({ switchTo: `@${state}` });

// Monarch applies no rule to an empty remainder, so a state pushed by the
// last match on a line leaks into the next line. Matches that can end a line
// therefore get an end-of-line variant with its own transition.
const eolSplit = (source, token, eolNext, midNext) =>
  eolNext === midNext
    ? [[new RegExp(source), action(token, midNext)]]
    : [
        [new RegExp(source + AT_EOL), action(token, eolNext)],
        [new RegExp(source), action(token, midNext)],
      ];

// A token matching `head`, which substitutions may prefix, suffix or split;
// `tail` is what may follow a substitution, and `more` what may follow a part
// that doesn't end the token.
const substitutableRules = ({
  head,
  token,
  eolNext,
  midNext,
  tail = head,
  more = '%',
}) => [
  [new RegExp(`(?:${head})(?=${more})`), token],
  [new RegExp(`(${SUBSTITUTIONS})(${tail})(?=${more})`), [SUBSTITUTED, token]],
  [new RegExp(`${SUBSTITUTIONS}(?=${more})`), SUBSTITUTED],
  ...eolSplit(
    `(${SUBSTITUTIONS})(${tail})`,
    [SUBSTITUTED, token],
    eolNext,
    midNext,
  ),
  ...eolSplit(SUBSTITUTIONS, SUBSTITUTED, eolNext, midNext),
  ...eolSplit(head, token, eolNext, midNext),
];

// A run of characters not in `excluded`.
const runRules = (excluded, token, eolNext, midNext) =>
  substitutableRules({
    head: `${charExcept(excluded)}+`,
    token,
    eolNext,
    midNext,
  });

// A delimited token with substitutions is split in a state of its own, one
// per context and transition, since its closer must make the token's
// transition: back to `self` (the context's state) unless told otherwise.
const delimitedStates = {};

const delimitedRules = (open, close, token, self, eolNext, midNext) => {
  const body = charExcept(close);
  const state = ['delimited', close, token, self, eolNext, midNext]
    .map((part) => part?.switchTo ?? part)
    .join('_')
    .replace(/\W/g, (c) => c.charCodeAt(0));
  const stay = to(self);
  delimitedStates[state] = [
    [new RegExp(SUBSTITUTIONS), SUBSTITUTED],
    [new RegExp(`${body}+(?=%)`), token],
    ...eolSplit(
      `${body}*${close}`,
      token,
      eolNext ?? stay,
      eolNext === midNext ? (eolNext ?? stay) : (midNext ?? stay),
    ),
  ];
  return [
    ...eolSplit(`${open}${body}*${close}`, token, eolNext, midNext),
    // Only reached with a substitution before the closer.
    [
      new RegExp(`${open}(?=[^${close}]*${close})${body}*`),
      action(token, to(state)),
    ],
  ];
};

// Quoted values; GAMS strings have no escape sequences.
const quotedRules = (token, self, eolNext, midNext) =>
  QUOTES.flatMap((q) => delimitedRules(q, q, token, self, eolNext, midNext));

// A symbol name, with an optional domain that may hold substitutions too.
const symbolRules = (self, eolNext, midNext) => [
  ...substitutableRules({
    head: NAME + PLAIN_DOMAIN,
    tail: `\\w+${PLAIN_DOMAIN}|\\([^)%]*\\)`,
    more: '%|\\((?![^)%]*\\))',
    token: 'identifier',
    eolNext,
    midNext,
  }),
  ...delimitedRules('\\(', '\\)', 'identifier', self, eolNext, midNext),
];

// Explanatory text, quoted or bare, ending at an unquoted stop character or
// at the end of the line.
const freeTextRules = (stops, self, eolNext) => [
  ...quotedRules('string', self, eolNext),
  ...runRules(`${stops}'"`, 'string', eolNext),
];

const numberRules = (eolNext) =>
  [
    // Not `5..`, the equation definition operator after a number.
    ['\\d+\\.(?!\\.)\\d*(?:[eE][+-]?\\d+)?', 'number.float'],
    ['\\.\\d+(?:[eE][+-]?\\d+)?', 'number.float'],
    ['\\d+[eE][+-]?\\d+', 'number.float'],
    ['\\d+', 'number'],
  ].flatMap(([source, token]) => eolSplit(source, token, eolNext));

const commentRules = (eolNext) => [
  ...eolSplit(TODO, 'comment.todo', eolNext),
  [new RegExp(`.+?(?=${TODO})`), 'comment'],
  [/.*$/, action('comment', eolNext)],
];

// The rest of a directive line: its own syntax, never a GAMS statement. The
// `regex` segment only makes Monaco skip brackets (`string` would also stop
// suggestions and quote auto-closing).
const directiveArgumentRules = (eolNext) => [
  ...eolSplit('\\$\\s*\\w+', 'keyword.directive', eolNext),
  ...eolSplit('(%\\$)(\\s*\\w+)', [SUBSTITUTED, 'keyword.directive'], eolNext),
  ...runRules('$', 'meta.directive.regex', eolNext),
];

const embeddedOpener = (source, language, state) => [
  new RegExp(`^(?:${source}).*`),
  { token: 'keyword.directive', next: `@${state}`, nextEmbedded: language },
];

// $onEcho/$onPut bodies are text, closed only by their own $off...; only the
// V variants are verbatim, without substitution.
const TEXT_BLOCKS = ['Echo', 'Put'].flatMap((kind) => [
  { kind, variants: 's?', state: `textBlock${kind}`, verbatim: false },
  { kind, variants: 'v', state: `textBlockV${kind}`, verbatim: true },
]);

// Comments and directives may appear between any two tokens, so these are
// shared by root and every declaration state. A directive can also start
// anywhere on a line when written `$$`.
const LINE_RULES = [
  [/^\$\s*ontext\b.*/, { token: 'comment', next: '@comment' }],
  ...eolSplit('^\\*', 'comment', undefined, '@lineComment'),
  ...TEXT_BLOCKS.flatMap(({ kind, variants, state }) =>
    eolSplit(
      `^\\$\\s*on${kind}${variants}\\b`,
      'keyword.directive',
      `@${state}`,
      `@${state}Header`,
    ),
  ),
  ...EMBEDDED_BLOCKS.flatMap(({ kind, open, resume }) => [
    embeddedOpener(
      [`${open}\\s+python\\s*:`, resume].filter(Boolean).join('|'),
      'python',
      kind,
    ),
    embeddedOpener(`${open}\\s+connect\\s*:`, 'yaml', kind),
  ]),
  // `%$` is the dollar symbol, so it may start a directive too.
  ...eolSplit(
    '^(%\\$)(\\s*\\w+)',
    [SUBSTITUTED, 'keyword.directive'],
    undefined,
    '@dollarLine',
  ),
  ...eolSplit('^\\$\\s*macro\\b', 'keyword.directive', undefined, '@macroName'),
  ...eolSplit('^\\$\\s*\\w+', 'keyword.directive', undefined, '@dollarLine'),
  ...eolSplit('\\$\\$\\s*\\w+', 'keyword.directive', undefined, '@dollarLine'),
];

// An unterminated declaration (ordinary mid-edit) gives way to the next
// statement instead of swallowing it.
const DECLARATION_STATE_RULES = [
  ...LINE_RULES,
  [
    new RegExp(`(?=\\b(?:${GENERAL_KEYWORD_ALTERNATION})\\b)`),
    { token: '', next: '@popall' },
  ],
];

const END_STATEMENT = [/;/, { token: 'delimiter', next: '@popall' }];
const GIVE_UP = [/[^\s]+$/, { token: '', next: '@popall' }];
const WHITESPACE = [/[ \t]+/, ''];

// `suffix` keeps each declaration kind cycling within its own states; only
// the data list state differs between kinds. A symbol alone on its line has
// no explanatory text, so the next line starts a new symbol.
const makeDeclHeaderRules = (suffix, definitionState) => [
  ...DECLARATION_STATE_RULES,
  END_STATEMENT,
  [/,/, 'delimiter'],
  // The previous symbol's data list, starting on a line of its own.
  [/\//, { token: 'delimiter', switchTo: `@${definitionState}` }],
  ...symbolRules(
    `declHeader${suffix}`,
    to(`declHeader${suffix}`),
    to(`declExplanation${suffix}`),
  ),
  WHITESPACE,
  GIVE_UP,
];

const makeDeclExplanationRules = (suffix, definitionState) => [
  ...DECLARATION_STATE_RULES,
  [/,/, { token: 'delimiter', switchTo: `@declHeader${suffix}` }],
  END_STATEMENT,
  [/\//, { token: 'delimiter', switchTo: `@${definitionState}` }],
  ...freeTextRules(
    ',;/',
    `declExplanation${suffix}`,
    to(`declHeader${suffix}`),
  ),
];

const DATA_KEY_STOPS = '\\s,/\'"';

// A data-list key; one alone on its line has no value/text, so the next line
// starts a new key.
const makeDataKeyRules = (suffix, valueState, extraRules = []) => {
  const self = `declDefinitionKey${suffix}`;
  return [
    ...DECLARATION_STATE_RULES,
    [/\//, { token: 'delimiter', switchTo: `@declHeader${suffix}` }],
    [/,/, 'delimiter'],
    WHITESPACE,
    ...extraRules,
    ...quotedRules('variable.value', self, to(self), valueState),
    ...runRules(DATA_KEY_STOPS, 'variable.value', to(self), valueState),
  ];
};

const TABLE_STATE_RULES = [...DECLARATION_STATE_RULES, END_STATEMENT];

export const gamsMonarchLanguage = {
  ignoreCase: true,
  defaultToken: '',
  tokenPostfix: TOKEN_POSTFIX,

  declarationKeywords: DECLARATION_KEYWORDS,
  setLikeKeywords: SET_LIKE_KEYWORDS,
  valueLikeKeywords: VALUE_LIKE_KEYWORDS,
  tableKeywords: TABLE_KEYWORDS,
  keywords: GENERAL_KEYWORDS,
  builtinFunctions: BUILTIN_FUNCTIONS,
  solveTypes: SOLVE_TYPES,
  statementKeywords: STATEMENT_KEYWORDS,
  operatorWords: [
    ...OPERATOR_WORD_DOCS.map(([name]) => name),
    ...['eq', 'ne', 'lt', 'le', 'gt', 'ge'],
  ],
  constants: ['inf', 'eps', 'na', 'undf', 'yes', 'no', 'all'],
  // No `%`, which would swallow a substitution's start, e.g. in `x=%X%`.
  symbols: /[=><!~?:&|+\-*/^.]+/,

  tokenizer: {
    root: [
      ...LINE_RULES,
      // Not in column 1: a conditional operator, e.g. `sum(i$cond(i), ...)`.
      [/\$/, 'operator'],
      [/[ \t\r\n]+/, ''],
      // A word joined to a substitution is part of a name, never a keyword.
      [new RegExp(`(${SUBSTITUTIONS})(${NAME})`), [SUBSTITUTED, 'identifier']],
      [new RegExp(SUBSTITUTIONS), SUBSTITUTED],
      [/[a-zA-Z]\w*(?=%)/, 'identifier'],
      ...QUOTES.map((q) => [new RegExp(`${q}[^${q}]*$`), 'string.invalid']),
      ...quotedRules('string', 'root'),
      [/=[eglnxcb]=/, 'operator'],
      ...numberRules(),
      // Cases are tried in order, so `@declarationKeywords` only catches the
      // kinds without a more specific state.
      [
        /[a-zA-Z]\w*/,
        {
          cases: {
            '@setLikeKeywords': { token: 'keyword', next: '@declHeaderSet' },
            '@valueLikeKeywords': {
              token: 'keyword',
              next: '@declHeaderValue',
            },
            '@tableKeywords': { token: 'keyword', next: '@declHeaderTable' },
            '@declarationKeywords': { token: 'keyword', next: '@declHeader' },
            '@keywords': 'keyword',
            '@statementKeywords': 'keyword',
            '@builtinFunctions': 'support.function',
            '@solveTypes': 'type',
            '@operatorWords': 'operator.word',
            '@constants': 'constant',
            '@default': 'identifier',
          },
        },
      ],
      [/[{}()[\]]/, '@brackets'],
      [/\.\./, 'operator'],
      [/(\.)(lo|l|up|fx|m|scale|prior)\b/, ['operator', 'attribute']],
      [/[,;]/, 'delimiter'],
      [/@symbols/, 'operator'],
    ],

    comment: [
      [/^\$\s*offtext\b.*/, { token: 'comment', next: '@pop' }],
      ...commentRules(),
    ],

    lineComment: commentRules('@pop'),

    // switchTo, because dollarLine pops only one level.
    macroName: [
      WHITESPACE,
      ...eolSplit(NAME, 'support.function', '@pop', {
        switchTo: '@dollarLine',
      }),
      [/.*$/, { token: '', next: '@pop' }],
    ],

    dollarLine: directiveArgumentRules('@pop'),

    ...Object.fromEntries(
      TEXT_BLOCKS.flatMap(({ kind, state, verbatim }) => [
        [`${state}Header`, directiveArgumentRules({ switchTo: `@${state}` })],
        [
          state,
          [
            [
              new RegExp(`^\\$\\s*off${kind}\\b`),
              { token: 'keyword.directive', next: '@pop' },
            ],
            ...(verbatim ? [[/.+/, 'string']] : runRules('', 'string')),
          ],
        ],
      ]),
    ),

    // While embedded, only the block's own closer is matched here; every
    // other line, including another kind's closer, is the embedded language's.
    ...Object.fromEntries(
      EMBEDDED_BLOCKS.map(({ kind, close }) => [
        kind,
        [
          [
            new RegExp(`^${close}.*`),
            { token: 'keyword.directive', next: '@pop', nextEmbedded: '@pop' },
          ],
          [/.*/, ''],
        ],
      ]),
    ),

    declHeader: makeDeclHeaderRules('', 'declDefinition'),
    declExplanation: makeDeclExplanationRules('', 'declDefinition'),

    // A data list may span lines, so end of line doesn't end it.
    declDefinition: [
      ...DECLARATION_STATE_RULES,
      [/\//, { token: 'delimiter', switchTo: '@declHeader' }],
      ...quotedRules('variable.value', 'declDefinition'),
      ...runRules('/\'"', 'variable.value'),
    ],

    declHeaderSet: makeDeclHeaderRules('Set', 'declDefinitionKeySet'),
    declExplanationSet: makeDeclExplanationRules('Set', 'declDefinitionKeySet'),
    declDefinitionKeySet: makeDataKeyRules('Set', to('declDefinitionTextSet')),
    declDefinitionTextSet: [
      ...DECLARATION_STATE_RULES,
      [/\//, { token: 'delimiter', switchTo: '@declHeaderSet' }],
      [/,/, { token: 'delimiter', switchTo: '@declDefinitionKeySet' }],
      ...freeTextRules(
        ',/',
        'declDefinitionTextSet',
        to('declDefinitionKeySet'),
      ),
    ],

    declHeaderValue: makeDeclHeaderRules('Value', 'declDefinitionKeyValue'),
    declExplanationValue: makeDeclExplanationRules(
      'Value',
      'declDefinitionKeyValue',
    ),
    declDefinitionKeyValue: makeDataKeyRules(
      'Value',
      to('declDefinitionNumberValue'),
      // A domain-less symbol's bare value, e.g. `Parameter p /5/;`.
      [[new RegExp(`${charExcept(DATA_KEY_STOPS)}+(?=[ \\t]*[,/])`), 'number']],
    ),
    // Elements may be separated by newlines alone, so a value ending a line
    // is followed by a key.
    declDefinitionNumberValue: [
      ...DECLARATION_STATE_RULES,
      [/\//, { token: 'delimiter', switchTo: '@declHeaderValue' }],
      [/,/, { token: 'delimiter', switchTo: '@declDefinitionKeyValue' }],
      WHITESPACE,
      ...numberRules(to('declDefinitionKeyValue')),
      ...runRules(',/', 'number', to('declDefinitionKeyValue')),
    ],

    declHeaderTable: [
      ...TABLE_STATE_RULES,
      ...symbolRules(
        'declHeaderTable',
        to('tableColumnHeaders'),
        to('declExplanationTable'),
      ),
      WHITESPACE,
      GIVE_UP,
    ],
    declExplanationTable: [
      ...TABLE_STATE_RULES,
      ...freeTextRules(';', 'declExplanationTable', to('tableColumnHeaders')),
    ],
    tableColumnHeaders: [
      ...TABLE_STATE_RULES,
      WHITESPACE,
      ...quotedRules(
        'variable.value',
        'tableColumnHeaders',
        to('tableDataRow'),
      ),
      ...runRules('\\s;', 'variable.value', to('tableDataRow')),
    ],
    tableDataRow: [
      ...TABLE_STATE_RULES,
      // A continuation block: new column headers follow the `+`.
      [/^\+/, { token: 'operator', switchTo: '@tableColumnHeaders' }],
      WHITESPACE,
      ...quotedRules(
        'variable.value',
        'tableDataRow',
        to('tableDataRow'),
        to('tableDataRowValues'),
      ),
      ...runRules(
        '\\s;',
        'variable.value',
        to('tableDataRow'),
        to('tableDataRowValues'),
      ),
    ],
    tableDataRowValues: [
      ...TABLE_STATE_RULES,
      WHITESPACE,
      ...numberRules(to('tableDataRow')),
      ...runRules('\\s;', 'number', to('tableDataRow')),
    ],

    // Last, so every rule above has registered its states.
    ...delimitedStates,
  },
};

const DECLARATION_KEYWORD_RE = new RegExp(
  `\\b(?:${DECLARATION_KEYWORDS.join('|')})\\b`,
  'gi',
);
const STATEMENT_BOUNDARY_AT_START_RE = new RegExp(
  `^(?:${GENERAL_KEYWORD_ALTERNATION})\\b`,
  'i',
);
const DOLLAR_DIRECTIVE_AT_START_RE = /^\$\s*\w+/;
// A name may contain substitutions, which leave its real name unknown.
const SYMBOL_NAME_RE = new RegExp(
  `^((?:[a-zA-Z_]|${SUBSTITUTION})(?:\\w|${SUBSTITUTION})*)${DOMAIN}`,
);

const stripQuotes = (text) => {
  const trimmed = text.trim();
  const isQuoted =
    trimmed.length >= 2 &&
    ((trimmed.startsWith("'") && trimmed.endsWith("'")) ||
      (trimmed.startsWith('"') && trimmed.endsWith('"')));
  return isQuoted ? trimmed.slice(1, -1).trim() : trimmed;
};

// Index of the first of `stops` in text[start, end) outside quotes, or -1.
const findUnquoted = (text, start, end, stops) => {
  for (let i = start; i < end; i += 1) {
    const ch = text[i];
    if (stops.includes(ch)) {
      return i;
    }
    if (ch === "'" || ch === '"') {
      i = text.indexOf(ch, i + 1);
      if (i === -1 || i >= end) {
        return -1;
      }
    }
  }
  return -1;
};

const lineEndAt = (text, pos) => {
  const index = text.indexOf('\n', pos);
  return index === -1 ? text.length : index;
};

// Plain-text mirror of the declaration tokenizer states: records each
// symbol's explanatory text and name span, and returns where the outer scan
// should resume.
const parseDeclaration = (text, startPos, symbols, isTable) => {
  const describe = (name, description) => {
    if (name && description && !symbols.descriptions.has(name)) {
      symbols.descriptions.set(name, description);
    }
  };
  let pos = startPos;
  let phase = 'header';
  let name = null;
  while (pos < text.length) {
    const lineEnd = lineEndAt(text, pos);
    const nextLine = lineEnd + 1;
    const rest = text.slice(pos, lineEnd);
    if (STATEMENT_BOUNDARY_AT_START_RE.test(rest)) {
      return pos;
    }
    const atLineStart = pos === 0 || text[pos - 1] === '\n';
    if (
      atLineStart &&
      (rest.startsWith('*') || DOLLAR_DIRECTIVE_AT_START_RE.test(rest))
    ) {
      pos = nextLine;
      continue;
    }

    if (phase === 'header') {
      const afterWs = pos + rest.match(/^[ \t\r]*/)[0].length;
      const ch = text[afterWs];
      if (afterWs >= lineEnd) {
        pos = nextLine;
        continue;
      }
      if (ch === ';') {
        return afterWs + 1;
      }
      if (ch === ',' || ch === '/') {
        pos = afterWs + 1;
        phase = ch === '/' ? 'definition' : 'header';
        continue;
      }
      const idMatch = SYMBOL_NAME_RE.exec(text.slice(afterWs, lineEnd));
      if (!idMatch) {
        return Math.min(nextLine, text.length);
      }
      name = idMatch[1].includes('%') ? null : idMatch[1].toLowerCase();
      if (name && !symbols.locations.has(name)) {
        symbols.locations.set(name, {
          start: afterWs,
          end: afterWs + idMatch[1].length,
        });
      }
      const afterId = afterWs + idMatch[0].length;
      if (isTable) {
        describe(name, stripQuotes(text.slice(afterId, lineEnd)));
        const end = findUnquoted(text, nextLine, text.length, ';');
        return end === -1 ? text.length : end + 1;
      }
      if (text.slice(afterId, lineEnd).trim()) {
        pos = afterId;
        phase = 'explanation';
      } else {
        pos = nextLine;
      }
      continue;
    }

    if (phase === 'explanation') {
      const closer = findUnquoted(text, pos, lineEnd, ',;/');
      describe(
        name,
        stripQuotes(text.slice(pos, closer === -1 ? lineEnd : closer)),
      );
      if (closer === -1) {
        pos = nextLine;
        phase = 'header';
      } else if (text[closer] === ';') {
        return closer + 1;
      } else {
        pos = closer + 1;
        phase = text[closer] === '/' ? 'definition' : 'header';
      }
      continue;
    }

    const closingSlash = findUnquoted(text, pos, text.length, '/');
    if (closingSlash === -1) {
      return text.length;
    }
    pos = closingSlash + 1;
    phase = 'header';
  }
  return text.length;
};

// Only keywords the tokenizer colors as code count, so comments, directive
// arguments and opaque blocks never declare anything.
const computeSymbolInfo = (text, isKeywordAt) => {
  const symbols = { descriptions: new Map(), locations: new Map() };
  let match;
  while ((match = DECLARATION_KEYWORD_RE.exec(text))) {
    if (isKeywordAt(match.index)) {
      const keyword = match[0].toLowerCase();
      DECLARATION_KEYWORD_RE.lastIndex = parseDeclaration(
        text,
        match.index + match[0].length,
        symbols,
        TABLE_KEYWORDS.includes(keyword),
      );
    }
  }
  return symbols;
};

const MACRO_RE = /\$\s*macro\s+([A-Za-z_]\w*)([^\n]*)/dgi;

const computeMacroInfo = (text, isDirectiveAt) => {
  const names = new Set();
  const docs = new Map();
  const locations = new Map();
  let match;
  while ((match = MACRO_RE.exec(text))) {
    if (!isDirectiveAt(match.index)) {
      continue;
    }
    const name = match[1].toLowerCase();
    names.add(name);
    const body = match[2].trim();
    if (body && !docs.has(name)) {
      docs.set(name, `Macro: ${body}`);
    }
    if (!locations.has(name)) {
      const [start, end] = match.indices[1];
      locations.set(name, { start, end });
    }
  }
  return { names, docs, locations };
};

// One `alias` keyword may introduce several `(main, alias...)` groups,
// separated by commas or just newlines.
const ALIAS_KEYWORD_RE = /\balias\b/gi;
const ALIAS_GROUP_RE = /\s*,?\s*\(([^)]*)\)/y;

const computeAliases = (text, isKeywordAt) => {
  const mainOf = new Map();
  const locations = new Map();
  let keywordMatch;
  while ((keywordMatch = ALIAS_KEYWORD_RE.exec(text))) {
    if (!isKeywordAt(keywordMatch.index)) {
      continue;
    }
    ALIAS_GROUP_RE.lastIndex = keywordMatch.index + keywordMatch[0].length;
    let groupMatch;
    while ((groupMatch = ALIAS_GROUP_RE.exec(text))) {
      const listStart = groupMatch.index + groupMatch[0].indexOf('(') + 1;
      const names = [...groupMatch[1].matchAll(/[^\s,]+/g)].map((m) => ({
        name: m[0].toLowerCase(),
        start: listStart + m.index,
        end: listStart + m.index + m[0].length,
      }));
      const [main, ...aliases] = names;
      aliases.forEach(({ name, start, end }) => {
        if (!mainOf.has(name)) {
          mainOf.set(name, main.name);
          locations.set(name, { start, end });
        }
      });
    }
  }
  return { mainOf, locations };
};

const KEYWORD_TOKEN = `keyword${TOKEN_POSTFIX}`;
const DIRECTIVE_TOKEN = `keyword.directive${TOKEN_POSTFIX}`;

const tokenAt = (lineTokens = [], offset) => {
  let current = { type: '', offset: 0 };
  for (const token of lineTokens) {
    if (token.offset > offset) {
      break;
    }
    current = token;
  }
  return current;
};

// A substitution's name is compile-time text, never a GAMS symbol.
const isTextToken = (type) =>
  ['comment', 'string', SUBSTITUTED].some((prefix) => type.startsWith(prefix));

// Directive arguments are prose for hover purposes, but macro bodies there
// still reference other macros, so semantic highlighting only skips text.
const isNonCodeToken = (type) =>
  isTextToken(type) || type.startsWith('meta.directive');

const memo = (compute) => {
  let value;
  return () => (value ??= compute());
};

// Whole-document scans, cached per model version: hover and definition
// requests fire far more often than edits.
const analyses = new WeakMap();

const analyzeModel = (monaco, model) => {
  const version = model.getVersionId();
  const cached = analyses.get(model);
  if (cached?.version === version) {
    return cached;
  }
  const text = model.getValue();
  const lineTokens = memo(() => monaco.editor.tokenize(text, GAMS_LANGUAGE_ID));
  const tokenAtPosition = ({ lineNumber, column }) =>
    tokenAt(lineTokens()[lineNumber - 1], column - 1);
  const tokenTypeAt = (offset) =>
    tokenAtPosition(model.getPositionAt(offset)).type;
  const isKeywordAt = (offset) => tokenTypeAt(offset) === KEYWORD_TOKEN;
  const isDirectiveAt = (offset) => tokenTypeAt(offset) === DIRECTIVE_TOKEN;
  const analysis = {
    version,
    text,
    lineTokens,
    tokenAtPosition,
    macros: memo(() => computeMacroInfo(text, isDirectiveAt)),
    aliases: memo(() => computeAliases(text, isKeywordAt)),
    symbols: memo(() => computeSymbolInfo(text, isKeywordAt)),
  };
  analyses.set(model, analysis);
  return analysis;
};

// Macro and alias names are checked before declared symbols, which the
// declaration scan could otherwise misattribute to them.
const resolveHoverDescription = (analysis, lowerWord, isDirective) => {
  if (isDirective) {
    return DOLLAR_DIRECTIVE_DOCS.get(lowerWord);
  }
  const keywordDoc = KEYWORD_DOCS.get(lowerWord);
  if (keywordDoc) {
    return keywordDoc;
  }
  const macros = analysis.macros();
  if (macros.names.has(lowerWord)) {
    return macros.docs.get(lowerWord);
  }
  const { descriptions } = analysis.symbols();
  const mainSymbol = analysis.aliases().mainOf.get(lowerWord);
  if (mainSymbol) {
    return `alias for: ${descriptions.get(mainSymbol) ?? mainSymbol}`;
  }
  return descriptions.get(lowerWord);
};

// Hover contents are Markdown; GAMS text (e.g. `a_b`, `****`) is shown as is.
const escapeMarkdown = (text) =>
  text.replace(/[\\`*_{}[\]()#+\-.!|<>~]/g, '\\$&');

export const createGamsHoverProvider = (monaco) => ({
  provideHover(model, position) {
    const word = model.getWordAtPosition(position);
    if (!word) {
      return null;
    }
    const analysis = analyzeModel(monaco, model);
    const token = analysis.tokenAtPosition(position);
    if (isNonCodeToken(token.type)) {
      return null;
    }
    // The tokenizer also recognizes a second directive on a line and
    // whitespace after the `$`.
    const isDirective = token.type.startsWith('keyword.directive');
    const description = resolveHoverDescription(
      analysis,
      word.word.toLowerCase(),
      isDirective,
    );
    if (!description) {
      return null;
    }
    return {
      range: {
        startLineNumber: position.lineNumber,
        endLineNumber: position.lineNumber,
        startColumn: isDirective ? token.offset + 1 : word.startColumn,
        endColumn: word.endColumn,
      },
      contents: [{ value: escapeMarkdown(description) }],
    };
  },
});

// Same-file only: the editor holds a single model at a time.
export const createGamsDefinitionProvider = (monaco) => ({
  provideDefinition(model, position) {
    const word = model.getWordAtPosition(position);
    if (!word) {
      return null;
    }
    const analysis = analyzeModel(monaco, model);
    if (isNonCodeToken(analysis.tokenAtPosition(position).type)) {
      return null;
    }
    const lowerWord = word.word.toLowerCase();
    const location =
      analysis.macros().locations.get(lowerWord) ??
      analysis.symbols().locations.get(lowerWord) ??
      analysis.aliases().locations.get(lowerWord);
    if (!location) {
      return null;
    }
    const start = model.getPositionAt(location.start);
    const end = model.getPositionAt(location.end);
    return {
      uri: model.uri,
      range: {
        startLineNumber: start.lineNumber,
        startColumn: start.column,
        endLineNumber: end.lineNumber,
        endColumn: end.column,
      },
    };
  },
});

// Semantic token types are colored by the same theme rules as Monarch tokens,
// so reusing 'support.function' colors macros like built-in functions.
const MACRO_SEMANTIC_LEGEND = {
  tokenTypes: ['support.function'],
  tokenModifiers: [],
};

// Monarch can't know which identifiers this file defines as macros.
export const createGamsSemanticTokensProvider = (monaco) => ({
  getLegend: () => MACRO_SEMANTIC_LEGEND,
  provideDocumentSemanticTokens(model) {
    const analysis = analyzeModel(monaco, model);
    const macroNames = analysis.macros().names;
    if (macroNames.size === 0) {
      return { data: new Uint32Array(0) };
    }
    const linesTokens = analysis.lineTokens();
    const data = [];
    let prevLine = 0;
    let prevStart = 0;
    analysis.text.split('\n').forEach((line, lineIdx) => {
      const wordRe = /[A-Za-z_]\w*/g;
      let wordMatch;
      while ((wordMatch = wordRe.exec(line))) {
        const offset = wordMatch.index;
        if (
          !macroNames.has(wordMatch[0].toLowerCase()) ||
          isTextToken(tokenAt(linesTokens[lineIdx], offset).type)
        ) {
          continue;
        }
        const deltaLine = lineIdx - prevLine;
        data.push(
          deltaLine,
          deltaLine === 0 ? offset - prevStart : offset,
          wordMatch[0].length,
          0,
          0,
        );
        prevLine = lineIdx;
        prevStart = offset;
      }
    });
    return { data: new Uint32Array(data) };
  },
  releaseDocumentSemanticTokens() {},
});

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// GAMS has no end-of-line comment by default. Monarch can't turn a $eolCom
// argument into a rule, so the marker is a per-model setting instead; it is
// only recognized outside declarations.
const monarchLanguageForSettings = (eolCommentChars) => {
  if (!eolCommentChars) {
    return gamsMonarchLanguage;
  }
  return {
    ...gamsMonarchLanguage,
    tokenizer: {
      ...gamsMonarchLanguage.tokenizer,
      // First, so e.g. `!` isn't taken by `@symbols`.
      root: [
        ...eolSplit(
          escapeRegExp(eolCommentChars),
          'comment',
          undefined,
          '@lineComment',
        ),
        ...gamsMonarchLanguage.tokenizer.root,
      ],
    },
  };
};

// VS Code light+/dark+ token colors for the closest equivalents (`constant`
// is set because vs-dark gives it the keyword color); surfaces match
// Bootstrap's light/dark body colors.
const THEMES = [
  [
    GAMS_LIGHT_THEME_ID,
    'vs',
    {
      'support.function': '795E26',
      'keyword.directive': 'AF00DB',
      'variable.predefined': '0070C1',
      constant: 'CD6100',
      attribute: '001080',
    },
    {
      'editor.background': '#ffffff',
      'editor.lineHighlightBackground': '#f3f4f6',
      'editor.lineHighlightBorder': '#00000000',
      'editorLineNumber.foreground': '#adb5bd',
      'editorLineNumber.activeForeground': '#495057',
    },
  ],
  [
    GAMS_DARK_THEME_ID,
    'vs-dark',
    {
      'support.function': 'DCDCAA',
      'keyword.directive': 'C586C0',
      'variable.predefined': '4FC1FF',
      constant: 'D19A66',
      attribute: '9CDCFE',
    },
    {
      'editor.background': '#212529',
      'editor.lineHighlightBackground': '#2b3035',
      'editor.lineHighlightBorder': '#00000000',
      'editorLineNumber.foreground': '#6c757d',
      'editorLineNumber.activeForeground': '#ced4da',
      'editorGutter.background': '#212529',
      'editorWidget.background': '#2b3035',
    },
  ],
];

let registered = false;

// Called on every editor mount. Providers accumulate rather than replace, so
// they're registered once; the getLanguages() check also covers a Vite HMR
// reload, which resets `registered` but not Monaco's registry.
export const registerGamsLanguage = (monaco, eolCommentChars) => {
  const monarchLanguage = monarchLanguageForSettings(eolCommentChars);
  if (
    registered ||
    monaco.languages
      .getLanguages()
      .some((language) => language.id === GAMS_LANGUAGE_ID)
  ) {
    registered = true;
    // The tokens provider is replaced, so a changed setting applies.
    monaco.languages.setMonarchTokensProvider(
      GAMS_LANGUAGE_ID,
      monarchLanguage,
    );
    return;
  }
  registered = true;
  THEMES.forEach(([id, base, tokenColors, colors]) =>
    monaco.editor.defineTheme(id, {
      base,
      inherit: true,
      rules: [
        { token: 'comment.todo', fontStyle: 'bold' },
        ...Object.entries(tokenColors).map(([token, foreground]) => ({
          token,
          foreground,
        })),
      ],
      colors,
    }),
  );
  monaco.languages.register({
    id: GAMS_LANGUAGE_ID,
    extensions: GAMS_EXTENSIONS,
  });
  monaco.languages.setMonarchTokensProvider(GAMS_LANGUAGE_ID, monarchLanguage);
  monaco.languages.setLanguageConfiguration(
    GAMS_LANGUAGE_ID,
    gamsLanguageConfiguration,
  );
  monaco.languages.registerFoldingRangeProvider(
    GAMS_LANGUAGE_ID,
    gamsFoldingRangeProvider,
  );
  monaco.languages.registerCompletionItemProvider(
    GAMS_LANGUAGE_ID,
    createGamsCompletionProvider(monaco),
  );
  monaco.languages.registerHoverProvider(
    GAMS_LANGUAGE_ID,
    createGamsHoverProvider(monaco),
  );
  monaco.languages.registerDefinitionProvider(
    GAMS_LANGUAGE_ID,
    createGamsDefinitionProvider(monaco),
  );
  monaco.languages.registerDocumentSemanticTokensProvider(
    GAMS_LANGUAGE_ID,
    createGamsSemanticTokensProvider(monaco),
  );
};
