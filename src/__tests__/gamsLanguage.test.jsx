import {
  GAMS_LANGUAGE_ID,
  registerGamsLanguage,
  gamsFoldingRangeProvider,
  gamsMonarchLanguage,
  createGamsCompletionProvider,
  createGamsHoverProvider,
  createGamsDefinitionProvider,
  createGamsSemanticTokensProvider,
} from '../util/gamsLanguage';

// Monarch's default bracket tokens, for `@brackets`.
const BRACKET_TOKENS = {
  '(': 'delimiter.parenthesis',
  ')': 'delimiter.parenthesis',
  '[': 'delimiter.square',
  ']': 'delimiter.square',
  '{': 'delimiter.curly',
  '}': 'delimiter.curly',
};

// Mirrors Monarch compiling every rule with the `i` flag from `ignoreCase`.
const ci = (re) => new RegExp(re.source, 'i');

// Minimal reimplementation of Monarch's tokenizing loop (monarchLexer.js);
// embedded languages (nextEmbedded) aren't simulated.
const tokenizeGams = (text, lang = gamsMonarchLanguage) => {
  const flag = lang.ignoreCase ? 'i' : '';
  // Rules match only at the current position; `@name` in a regex source
  // refers to a regex property of the language.
  const compileRule = (re) => {
    const expandedSource = re.source.replace(/@(\w+)/g, (whole, key) => {
      const ref = lang[key];
      return ref instanceof RegExp ? ref.source : whole;
    });
    return new RegExp('^(?:' + expandedSource + ')', re.flags + flag);
  };
  const resolveCases = (cases, matched) => {
    const key = Object.keys(cases).find((k) =>
      lang[k.slice(1)]?.some?.(
        (w) => w.toLowerCase() === matched.toLowerCase(),
      ),
    );
    return cases[key ?? '@default'];
  };

  const tokens = [];
  let stack = ['root'];
  let maxDepth = 1;
  text.split('\n').forEach((line, lineIdx) => {
    let pos = 0;
    let forceEvaluation = true;
    let guard = 0;
    while ((forceEvaluation || pos < line.length) && guard < 10000) {
      guard += 1;
      forceEvaluation = false;
      const rest = line.slice(pos);
      let matched = null;
      let action = null;
      let groups = [];
      for (const [re, act] of lang.tokenizer[stack[stack.length - 1]]) {
        // A leading `^` means column 0 of the line, not the current position.
        if (re.source.startsWith('^') && pos !== 0) {
          continue;
        }
        const m = rest.match(compileRule(re));
        if (m) {
          matched = m[0];
          action = act;
          groups = m.slice(1);
          break;
        }
      }
      if (matched === null) {
        matched = pos < line.length ? line.charAt(pos) : '';
        action = lang.defaultToken ?? '';
      }
      // Emits a token and makes its transition; a group action does this per
      // capture group.
      const apply = (act, text) => {
        const resolved = act?.cases ? resolveCases(act.cases, text) : act;
        const rawToken =
          typeof resolved === 'string' ? resolved : resolved.token;
        const token =
          rawToken === '@brackets' ? BRACKET_TOKENS[text] : rawToken;
        const { next, switchTo } = typeof resolved === 'object' ? resolved : {};
        if (text.length > 0) {
          tokens.push({ line: lineIdx + 1, token, text, offset: pos });
        }
        pos += text.length;
        if (switchTo) {
          stack = [...stack.slice(0, -1), switchTo.replace(/^@/, '')];
        } else if (next === '@pop') {
          stack = stack.slice(0, -1);
        } else if (next === '@popall') {
          stack = ['root'];
        } else if (next) {
          stack = [...stack, next.replace(/^@/, '')];
        }
        return Boolean(next || switchTo);
      };
      if (Array.isArray(action)) {
        groups.forEach((group, k) => apply(action[k], group));
        continue;
      }
      if (!apply(action, matched) && matched.length === 0) {
        break;
      }
    }
    maxDepth = Math.max(maxDepth, stack.length);
  });
  return Object.assign(tokens, { maxDepth });
};

// Non-whitespace tokens as [token, text] pairs.
const meaningfulTokens = (text, lang) =>
  tokenizeGams(text, lang)
    .filter((t) => t.text.trim() !== '')
    .map((t) => [t.token, t.text]);

// Stands in for monaco.editor.tokenize, including the token postfix.
const fakeTokenize = (text) => {
  const lines = text.split('\n').map(() => []);
  tokenizeGams(text).forEach((t) => {
    lines[t.line - 1].push({
      offset: t.offset,
      type: t.token && t.token + gamsMonarchLanguage.tokenPostfix,
    });
  });
  return lines;
};

const makeFakeMonaco = () => ({
  languages: {
    getLanguages: vi.fn(() => []),
    register: vi.fn(),
    setMonarchTokensProvider: vi.fn(),
    setLanguageConfiguration: vi.fn(),
    registerFoldingRangeProvider: vi.fn(),
    registerCompletionItemProvider: vi.fn(),
    registerHoverProvider: vi.fn(),
    registerDefinitionProvider: vi.fn(),
    registerDocumentSemanticTokensProvider: vi.fn(),
    CompletionItemKind: { Keyword: 'Keyword', EnumMember: 'EnumMember' },
  },
  editor: {
    defineTheme: vi.fn(),
    tokenize: vi.fn((text) => fakeTokenize(text)),
  },
});

// Minimal ITextModel; like Monaco's default word pattern, `$` is not a word
// character.
const makeModel = (text) => {
  const lines = text.split('\n');
  return {
    uri: 'fake-model-uri',
    getVersionId: () => 1,
    getLineCount: () => lines.length,
    getLineContent: (line) => lines[line - 1],
    getValue: () => text,
    getPositionAt: (offset) => {
      const before = text.slice(0, offset).split('\n');
      return { lineNumber: before.length, column: before.at(-1).length + 1 };
    },
    getWordUntilPosition: (position) => {
      const before = (lines[position.lineNumber - 1] ?? '').slice(
        0,
        position.column - 1,
      );
      const word = before.match(/[A-Za-z0-9_]*$/)[0];
      return {
        word,
        startColumn: position.column - word.length,
        endColumn: position.column,
      };
    },
    getWordAtPosition: (position) => {
      const line = lines[position.lineNumber - 1] ?? '';
      let start = position.column - 1;
      let end = position.column - 1;
      while (start > 0 && /[A-Za-z0-9_]/.test(line[start - 1])) {
        start -= 1;
      }
      while (end < line.length && /[A-Za-z0-9_]/.test(line[end])) {
        end += 1;
      }
      if (start === end) {
        return null;
      }
      return {
        word: line.slice(start, end),
        startColumn: start + 1,
        endColumn: end + 1,
      };
    },
  };
};

// Position of `needle`'s first occurrence on the given 1-based line.
const positionOf = (text, lineNumber, needle) => ({
  lineNumber,
  column: text.split('\n')[lineNumber - 1].indexOf(needle) + 1,
});

describe('registerGamsLanguage', () => {
  // `registered` is module-level state, so registering and ignoring the
  // repeat call must happen in one test.
  it('registers the gams language once, ignoring later calls from later mounts', () => {
    const first = makeFakeMonaco();
    registerGamsLanguage(first);

    expect(first.languages.register).toHaveBeenCalledWith(
      expect.objectContaining({ id: GAMS_LANGUAGE_ID }),
    );
    [
      first.languages.setMonarchTokensProvider,
      first.languages.setLanguageConfiguration,
      first.languages.registerFoldingRangeProvider,
      first.languages.registerCompletionItemProvider,
      first.languages.registerHoverProvider,
      first.languages.registerDefinitionProvider,
      first.languages.registerDocumentSemanticTokensProvider,
    ].forEach((fn) =>
      expect(fn).toHaveBeenCalledWith(GAMS_LANGUAGE_ID, expect.any(Object)),
    );
    expect(first.editor.defineTheme).toHaveBeenCalledTimes(2);

    // Typing a quote in a comment or string doesn't insert a closing one.
    const [, config] = first.languages.setLanguageConfiguration.mock.calls[0];
    expect(
      config.autoClosingPairs.filter((pair) => pair.notIn).map((p) => p.open),
    ).toEqual(['"', "'"]);

    const second = makeFakeMonaco();
    registerGamsLanguage(second);
    expect(second.languages.register).not.toHaveBeenCalled();
  });

  it('does not re-register providers after a fresh module load finds the language already known to monaco (e.g. a Vite HMR reload)', async () => {
    vi.resetModules();
    const fresh = await import('../util/gamsLanguage');
    const monaco = makeFakeMonaco();
    monaco.languages.getLanguages = vi.fn(() => [
      { id: fresh.GAMS_LANGUAGE_ID },
    ]);

    fresh.registerGamsLanguage(monaco);

    expect(monaco.languages.register).not.toHaveBeenCalled();
    expect(monaco.languages.registerHoverProvider).not.toHaveBeenCalled();
  });
});

describe('registerGamsLanguage eol comment setting', () => {
  // The tokenizer registerGamsLanguage actually handed to Monaco.
  const monarchLanguageFor = (eolCommentChars) => {
    const monaco = makeFakeMonaco();
    registerGamsLanguage(monaco, eolCommentChars);
    const [, monarchLanguage] =
      monaco.languages.setMonarchTokensProvider.mock.calls[0];
    return monarchLanguage;
  };

  it('treats the configured marker as a comment wherever it appears on a line - unlike the `*` full-line comment, code is allowed before it', () => {
    expect(
      meaningfulTokens('x = 5; ! trailing comment', monarchLanguageFor('!')),
    ).toEqual([
      ['identifier', 'x'],
      ['operator', '='],
      ['number', '5'],
      ['delimiter', ';'],
      ['comment', '!'],
      ['comment', ' trailing comment'],
    ]);
  });

  it('does not highlight a substitution in the comment', () => {
    expect(
      meaningfulTokens('x = %X%; ! %Y%', monarchLanguageFor('!')).slice(-3),
    ).toEqual([
      ['delimiter', ';'],
      ['comment', '!'],
      ['comment', ' %Y%'],
    ]);
  });

  it('leaves a `*` elsewhere on a line as a plain (multiplication) operator', () => {
    const tokens = tokenizeGams('x = 5 * 2;', monarchLanguageFor('!'));
    expect(tokens.find((t) => t.text === '*').token).toBe('operator');
  });

  it('supports a multi-character marker (e.g. `//`)', () => {
    const tokens = tokenizeGams('x = 5; // comment', monarchLanguageFor('//'));
    expect(tokens.find((t) => t.text === '//').token).toBe('comment');
  });

  it('leaves the marker character as a plain operator when no eol comment setting is configured', () => {
    const tokens = tokenizeGams('x = 5; ! no comment', monarchLanguageFor());
    expect(tokens.find((t) => t.text === '!').token).toBe('operator');
  });

  it('does not leak a marker with nothing after it into the next line', () => {
    const tokens = tokenizeGams('x = 5; !\ny = 6;', monarchLanguageFor('!'));
    expect(tokens.find((t) => t.text === '!').token).toBe('comment');
    expect(tokens.find((t) => t.text === 'y').token).toBe('identifier');
  });
});

describe('gamsFoldingRangeProvider', () => {
  const foldOf = (text) =>
    gamsFoldingRangeProvider.provideFoldingRanges(makeModel(text));

  it.each([
    ['$ontext', '$offtext'],
    ['$   ontext', '$   offtext'],
    ['$onfold', '$offfold'],
    ['$onput', '$offput'],
    ['$onPutS', '$offput'],
    ['$onecho > out.txt', '$offecho'],
    ['$onEchoV > out.txt', '$offecho'],
    ['$ifthen 1==1', '$endif'],
    ['$ifThenE 1==1', '$endif'],
    ['$onembeddedCode Python:', '$offembeddedCode'],
    ['$onEmbeddedCodeV Python:', '$offEmbeddedCode'],
    ['embeddedCode Python:', 'endEmbeddedCode'],
    ['embeddedCode Python:', 'pauseEmbeddedCode'],
    ['continueEmbeddedCode:', 'endEmbeddedCode'],
  ])('folds a %s ... %s block', (start, end) => {
    expect(foldOf([start, 'foo', end].join('\n'))).toEqual([
      { start: 1, end: 3 },
    ]);
  });

  it.each([
    ['$onEmbeddedCode Python:', 'endEmbeddedCode'],
    ['$onEmbeddedCode Python:', 'pauseEmbeddedCode'],
    ['embeddedCode Python:', '$offEmbeddedCode'],
    ['continueEmbeddedCode:', '$offEmbeddedCode'],
  ])('does not close a %s block with %s', (start, end) => {
    expect(foldOf([start, 'foo', end].join('\n'))).toEqual([]);
  });

  it.each([
    ['$ontext', 'Use $ifthen to branch, $endif closes it.', '$offtext'],
    ['$onecho > inc.gms', '$ifthen set x', '$offecho'],
  ])(
    'treats a %s body as opaque, even when it mentions other directives',
    (start, body, end) => {
      expect(foldOf([start, body, end, 'after'].join('\n'))).toEqual([
        { start: 1, end: 3 },
      ]);
    },
  );

  it('still nests a real $ontext block inside another region correctly', () => {
    const text = [
      '$ifthen 1==1',
      '$ontext',
      'docs',
      '$offtext',
      'x = 1;',
      '$endif',
    ].join('\n');
    expect(foldOf(text)).toEqual(
      expect.arrayContaining([
        { start: 1, end: 6 },
        { start: 2, end: 4 },
      ]),
    );
  });

  it('does not bleed state between two separate $ontext blocks', () => {
    const text = [
      '$ontext',
      'first',
      '$offtext',
      'code',
      '$ontext',
      'second',
      '$offtext',
    ].join('\n');
    expect(foldOf(text)).toEqual([
      { start: 1, end: 3 },
      { start: 5, end: 7 },
    ]);
  });

  it.each(['sum(i$cond(i), x(i))', 'if(x.l(i) > 0,'])(
    'does not mistake %s for a marker',
    (text) => {
      expect(foldOf(text)).toEqual([]);
    },
  );

  describe('indentation folding', () => {
    it('folds a manually-indented block with no directives at all', () => {
      const text = [
        'loop(i,',
        '  x(i) = 1;',
        '  y(i) = 2;',
        ');',
        'z = 3;',
      ].join('\n');
      expect(foldOf(text)).toEqual([{ start: 1, end: 3 }]);
    });

    it('nests indentation ranges correctly', () => {
      const text = [
        'loop(i,',
        '  if(x(i) > 0,',
        '    y(i) = 1;',
        '  );',
        '  z(i) = 2;',
        ');',
      ].join('\n');
      expect(foldOf(text)).toEqual(
        expect.arrayContaining([
          { start: 1, end: 5 },
          { start: 2, end: 3 },
        ]),
      );
    });

    it('merges with directive ranges instead of replacing them', () => {
      const text = [
        '$ontext',
        'docs',
        '$offtext',
        'loop(i,',
        '  x(i) = 1;',
        '  y(i) = 2;',
        ');',
      ].join('\n');
      expect(foldOf(text)).toEqual(
        expect.arrayContaining([
          { start: 1, end: 3 },
          { start: 4, end: 6 },
        ]),
      );
    });
  });
});

describe('gamsMonarchLanguage embedded code blocks', () => {
  const embeddingOf = (line) =>
    gamsMonarchLanguage.tokenizer.root.find(
      ([re, act]) => act?.nextEmbedded && ci(re).test(line),
    )?.[1].nextEmbedded;

  it.each([
    ['$onembeddedCode Python:', 'python'],
    ['$onEmbeddedCodeS Python:', 'python'],
    ['$onEmbeddedCodeV Python:', 'python'],
    ['$   onEmbeddedCode Python:', 'python'],
    ['embeddedCode Python:', 'python'],
    ['embeddedCodeS Python:', 'python'],
    ['continueEmbeddedCode:', 'python'],
    ['$onembeddedCode Connect:', 'yaml'],
    ['embeddedCodeV Connect:', 'yaml'],
    ['  embeddedCode Python:', undefined],
  ])('embeds "%s" as %s', (line, language) => {
    expect(embeddingOf(line)).toBe(language);
  });

  const COMPILE_CLOSERS = ['$offEmbeddedCode', '$   offembeddedcode'];
  const EXECUTION_CLOSERS = ['endEmbeddedCode', 'pauseEmbeddedCode'];
  it.each(
    [
      ['$onEmbeddedCode Python:', COMPILE_CLOSERS],
      ['$onEmbeddedCodeV Connect:', COMPILE_CLOSERS],
      ['embeddedCode Python:', EXECUTION_CLOSERS],
      ['embeddedCodeS Connect:', EXECUTION_CLOSERS],
      ['continueEmbeddedCode:', EXECUTION_CLOSERS],
    ].flatMap(([opener, closers]) =>
      [...COMPILE_CLOSERS, ...EXECUTION_CLOSERS].map((closer) => [
        opener,
        closer,
        closers.includes(closer),
      ]),
    ),
  )('after %s, %s ends the embedding: %s', (opener, closer, ends) => {
    expect(meaningfulTokens([opener, closer, 'x'].join('\n')).slice(1)).toEqual(
      ends
        ? [
            ['keyword.directive', closer],
            ['identifier', 'x'],
          ]
        : [
            ['', closer],
            ['', 'x'],
          ],
    );
  });

  it('leaves the embedded body to the embedded language and resumes GAMS afterwards', () => {
    const text = ['$onEmbeddedCodeS Python:', 'set i', '$offEmbeddedCode', 'x'];
    expect(meaningfulTokens(text.join('\n'))).toEqual([
      ['keyword.directive', '$onEmbeddedCodeS Python:'],
      ['', 'set i'],
      ['keyword.directive', '$offEmbeddedCode'],
      ['identifier', 'x'],
    ]);
  });
});

describe('gamsMonarchLanguage dollar directives', () => {
  it('recognizes a general directive with any amount of space after the $', () => {
    const [regex] = gamsMonarchLanguage.tokenizer.root.find(
      ([, act]) => act?.next === '@dollarLine',
    );
    expect(ci(regex).test('$include foo.gms')).toBe(true);
    expect(ci(regex).test('$     include foo.gms')).toBe(true);
    expect(ci(regex).test('  $include foo.gms')).toBe(false);
  });

  it('closes a $ontext block even when the $offtext has spaces after its $', () => {
    const [regex, action] = gamsMonarchLanguage.tokenizer.comment[0];
    expect(ci(regex).test('$offtext')).toBe(true);
    expect(ci(regex).test('$   offtext')).toBe(true);
    expect(action.next).toBe('@pop');
  });

  it('leaves brackets in comments, strings and directive arguments to be skipped by bracket matching', () => {
    // Monaco skips brackets in tokens it classifies by these names.
    const ignoresBrackets = (type) =>
      /\b(?:comment|string|regex|regexp)\b/.test(type);
    const text = [
      '$title A Problem (TRNSPORT,SEQ=1)',
      '* a comment (open',
      "Set i 'plants (a' / a /;",
      '$if exist (a.gdx) $log loaded (partial',
      'x(i) = (1 + 2);',
    ].join('\n');
    const bracketTokens = meaningfulTokens(text).filter(([, value]) =>
      /[()]/.test(value),
    );
    expect(
      bracketTokens.map(([type, value]) => [value, ignoresBrackets(type)]),
    ).toEqual([
      [' A Problem (TRNSPORT,SEQ=1)', true],
      [' a comment (open', true],
      ["'plants (a'", true],
      [' exist (a.gdx) ', true],
      [' loaded (partial', true],
      ['(', false],
      [')', false],
      ['(', false],
      [')', false],
    ]);
  });

  // https://www.gams.com/latest/docs/UG_DollarControlOptions.html
  it('recognizes a directive prefixed with an extra $ anywhere on the line', () => {
    expect(
      meaningfulTokens(['Set i /i1/;', '    $$set test 123'].join('\n')),
    ).toEqual([
      ['keyword', 'Set'],
      ['identifier', 'i'],
      ['delimiter', '/'],
      ['variable.value', 'i1'],
      ['delimiter', '/'],
      ['delimiter', ';'],
      ['keyword.directive', '$$set'],
      ['meta.directive.regex', ' test 123'],
    ]);
  });

  it('does not mistake a bare word matching a declaration keyword inside a dollar condition for an actual declaration', () => {
    expect(meaningfulTokens('$if not set INPUT')).toEqual([
      ['keyword.directive', '$if'],
      ['meta.directive.regex', ' not set INPUT'],
    ]);
  });

  it('recognizes a second dollar directive on the same line', () => {
    expect(
      meaningfulTokens('$if not set INPUT $setglobal INPUT default'),
    ).toEqual([
      ['keyword.directive', '$if'],
      ['meta.directive.regex', ' not set INPUT '],
      ['keyword.directive', '$setglobal'],
      ['meta.directive.regex', ' INPUT default'],
    ]);
  });

  it('colors a %compile-time% substitution symbol within a directive distinctly from the plain text around it', () => {
    expect(meaningfulTokens('$if not exist %INPUT_FILE%')).toEqual([
      ['keyword.directive', '$if'],
      ['meta.directive.regex', ' not exist '],
      ['variable.predefined', '%INPUT_FILE%'],
    ]);
  });

  it("highlights a $macro's own name the same way as a built-in function", () => {
    expect(
      meaningfulTokens("$macro put_slog put_utility logfile 'log' /"),
    ).toEqual([
      ['keyword.directive', '$macro'],
      ['support.function', 'put_slog'],
      ['meta.directive.regex', " put_utility logfile 'log' /"],
    ]);
  });

  it.each([
    '$setglobal INPUT default',
    '$macro',
    '$macro name',
    '$if exist x $include',
    '$onempty',
  ])("does not carry the state of '%s' into the next line", (line) => {
    expect(meaningfulTokens(`${line}\nSet i /a/;`).slice(-6)).toEqual([
      ['keyword', 'Set'],
      ['identifier', 'i'],
      ['delimiter', '/'],
      ['variable.value', 'a'],
      ['delimiter', '/'],
      ['delimiter', ';'],
    ]);
  });

  it.each([
    [
      '$onecho > out.txt',
      [
        ['keyword.directive', '$onecho'],
        ['meta.directive.regex', ' > out.txt'],
      ],
      '$offecho',
      '$offPut',
    ],
    ['$onPut', [['keyword.directive', '$onPut']], '$offPut', '$offEcho'],
  ])(
    'treats the body of %s as text up to its own closer',
    (opener, openerTokens, closer, otherCloser) => {
      const text = [opener, 'Set i %X%', otherCloser, closer, 'x = 1;'].join(
        '\n',
      );
      expect(meaningfulTokens(text)).toEqual([
        ...openerTokens,
        ['string', 'Set i '],
        ['variable.predefined', '%X%'],
        ['string', otherCloser],
        ['keyword.directive', closer],
        ['identifier', 'x'],
        ['operator', '='],
        ['number', '1'],
        ['delimiter', ';'],
      ]);
    },
  );
});

describe('gamsMonarchLanguage strings', () => {
  it.each([
    ["put 'C:\\tmp\\' / ;", "'C:\\tmp\\'"],
    ['put "a\\" / ;', '"a\\"'],
  ])('treats a backslash in %s as a plain character', (text, string) => {
    expect(meaningfulTokens(text)).toEqual([
      ['keyword', 'put'],
      ['string', string],
      ['operator', '/'],
      ['delimiter', ';'],
    ]);
  });

  it('marks a string left open at the end of the line as invalid', () => {
    expect(meaningfulTokens("put 'open")).toEqual([
      ['keyword', 'put'],
      ['string.invalid', "'open"],
    ]);
  });
});

describe('gamsMonarchLanguage symbol declarations', () => {
  it.each([
    'set',
    'sets',
    'parameter',
    'scalar',
    'variable',
    'equation',
    'table',
  ])('includes "%s" as a declaration keyword', (keyword) => {
    expect(gamsMonarchLanguage.declarationKeywords).toContain(keyword);
  });

  it.each(['positive', 'alias', 'singleton'])(
    'does not treat "%s" as a declaration keyword',
    (word) => {
      expect(gamsMonarchLanguage.declarationKeywords).not.toContain(word);
    },
  );

  it('highlights a symbol name as a plain identifier, its explanatory text as a string, and its data list distinctly', () => {
    expect(meaningfulTokens("Set i 'my test set' /i1/;")).toEqual([
      ['keyword', 'Set'],
      ['identifier', 'i'],
      ['string', "'my test set'"],
      ['delimiter', '/'],
      ['variable.value', 'i1'],
      ['delimiter', '/'],
      ['delimiter', ';'],
    ]);
  });

  it('allows explanatory text unquoted too - GAMS permits either', () => {
    expect(meaningfulTokens('set i my test set /i1/;')).toEqual([
      ['keyword', 'set'],
      ['identifier', 'i'],
      ['string', ' my test set '],
      ['delimiter', '/'],
      ['variable.value', 'i1'],
      ['delimiter', '/'],
      ['delimiter', ';'],
    ]);
  });

  it('highlights a bare declaration as just the keyword and the identifier', () => {
    expect(meaningfulTokens('set i;')).toEqual([
      ['keyword', 'set'],
      ['identifier', 'i'],
      ['delimiter', ';'],
    ]);
  });

  it('colors a domain-qualified identifier (e.g. a(i,j)) as one identifier token', () => {
    expect(meaningfulTokens('Parameter a(i,j) /1/;')).toEqual([
      ['keyword', 'Parameter'],
      ['identifier', 'a(i,j)'],
      ['delimiter', '/'],
      ['number', '1'],
      ['delimiter', '/'],
      ['delimiter', ';'],
    ]);
  });

  it.each([
    [
      ['Set kk(kk)', '   ktext(kk)', '   rd(rd);'],
      ['kk(kk)', 'ktext(kk)', 'rd(rd)'],
    ],
    [
      ['set i', 'j;'],
      ['i', 'j'],
    ],
  ])(
    'reads each line of %j as its own symbol, not explanatory text for the one before',
    (lines, identifiers) => {
      const [keyword] = lines[0].split(' ');
      expect(meaningfulTokens(lines.join('\n'))).toEqual([
        ['keyword', keyword],
        ...identifiers.map((id) => ['identifier', id]),
        ['delimiter', ';'],
      ]);
    },
  );

  it('treats a comma as separating symbols with no explanatory text/data of their own', () => {
    expect(meaningfulTokens('Set i, j, k;')).toEqual([
      ['keyword', 'Set'],
      ['identifier', 'i'],
      ['delimiter', ','],
      ['identifier', 'j'],
      ['delimiter', ','],
      ['identifier', 'k'],
      ['delimiter', ';'],
    ]);
  });

  it('supports multiple symbols under one keyword, each with its own explanatory text and data, one per line', () => {
    const text = [
      'Sets',
      "   i 'canning plants' / seattle, san-diego /",
      "   j 'markets' / new-york, chicago, topeka /;",
    ].join('\n');
    expect(meaningfulTokens(text)).toEqual([
      ['keyword', 'Sets'],
      ['identifier', 'i'],
      ['string', "'canning plants'"],
      ['delimiter', '/'],
      ['variable.value', 'seattle'],
      ['delimiter', ','],
      ['variable.value', 'san-diego'],
      ['delimiter', '/'],
      ['identifier', 'j'],
      ['string', "'markets'"],
      ['delimiter', '/'],
      ['variable.value', 'new-york'],
      ['delimiter', ','],
      ['variable.value', 'chicago'],
      ['delimiter', ','],
      ['variable.value', 'topeka'],
      ['delimiter', '/'],
      ['delimiter', ';'],
    ]);
  });

  it.each([
    [
      ['Set i', '', 'Parameter p /5/;'],
      [
        ['keyword', 'Parameter'],
        ['identifier', 'p'],
        ['delimiter', '/'],
        ['number', '5'],
        ['delimiter', '/'],
        ['delimiter', ';'],
      ],
    ],
    [
      ['Set i', 'Singleton Set j;'],
      [
        ['keyword', 'Singleton'],
        ['keyword', 'Set'],
        ['identifier', 'j'],
        ['delimiter', ';'],
      ],
    ],
  ])(
    'never lets a declaration left open swallow the next statement in %j',
    (lines, expected) => {
      expect(meaningfulTokens(lines.join('\n'))).toEqual([
        ['keyword', 'Set'],
        ['identifier', 'i'],
        ...expected,
      ]);
    },
  );

  it('gives up on a declaration whose header is not identifier-shaped', () => {
    expect(meaningfulTokens('Table 123\nx = 1;').slice(-4)).toEqual([
      ['identifier', 'x'],
      ['operator', '='],
      ['number', '1'],
      ['delimiter', ';'],
    ]);
  });

  it('recognizes a full-line comment following an open declaration', () => {
    const text = ['set i       bla', '* new parameters'].join('\n');
    expect(meaningfulTokens(text)).toEqual([
      ['keyword', 'set'],
      ['identifier', 'i'],
      ['string', '       bla'],
      ['comment', '*'],
      ['comment', ' new parameters'],
    ]);
  });

  it.each([
    [
      '* a comment about i',
      [
        ['comment', '*'],
        ['comment', ' a comment about i'],
      ],
    ],
    ['*', [['comment', '*']]],
  ])(
    'lets a "%s" line interrupt a declaration and resumes it afterwards',
    (line, commentTokens) => {
      const text = ['Set', line, "   i 'canning plants' /seattle/;"];
      expect(meaningfulTokens(text.join('\n'))).toEqual([
        ['keyword', 'Set'],
        ...commentTokens,
        ['identifier', 'i'],
        ['string', "'canning plants'"],
        ['delimiter', '/'],
        ['variable.value', 'seattle'],
        ['delimiter', '/'],
        ['delimiter', ';'],
      ]);
    },
  );

  it("colors a $if/$include pair interrupting a Set's data list as directives, not as set elements", () => {
    const text = [
      'Set rel(Ua,Ub,Uc) /',
      '$if exist %DATA_FILE% $include %DATA_FILE%',
      '/;',
    ].join('\n');
    expect(meaningfulTokens(text)).toEqual([
      ['keyword', 'Set'],
      ['identifier', 'rel(Ua,Ub,Uc)'],
      ['delimiter', '/'],
      ['keyword.directive', '$if'],
      ['meta.directive.regex', ' exist '],
      ['variable.predefined', '%DATA_FILE%'],
      ['keyword.directive', '$include'],
      ['variable.predefined', '%DATA_FILE%'],
      ['delimiter', '/'],
      ['delimiter', ';'],
    ]);
  });

  it('colors a bare directive alone on its line mid-declaration without leaking into the next line', () => {
    const text = ['Set i /', '$onempty', 'a', '/;'].join('\n');
    expect(meaningfulTokens(text)).toEqual([
      ['keyword', 'Set'],
      ['identifier', 'i'],
      ['delimiter', '/'],
      ['keyword.directive', '$onempty'],
      ['variable.value', 'a'],
      ['delimiter', '/'],
      ['delimiter', ';'],
    ]);
  });

  it('does not treat a `/` inside a quoted data element as the closing delimiter', () => {
    expect(meaningfulTokens("set i /'a/d'/;")).toEqual([
      ['keyword', 'set'],
      ['identifier', 'i'],
      ['delimiter', '/'],
      ['variable.value', "'a/d'"],
      ['delimiter', '/'],
      ['delimiter', ';'],
    ]);
  });

  it('allows a data list to span multiple lines, one element per line', () => {
    const text = [
      'Set i',
      '  / seattle',
      '    san-diego',
      '    topeka /;',
    ].join('\n');
    expect(meaningfulTokens(text)).toEqual([
      ['keyword', 'Set'],
      ['identifier', 'i'],
      ['delimiter', '/'],
      ['variable.value', 'seattle'],
      ['variable.value', 'san-diego'],
      ['variable.value', 'topeka'],
      ['delimiter', '/'],
      ['delimiter', ';'],
    ]);
  });

  it.each([
    ['Singleton Set i /a/;', ['variable.value', 'a']],
    ['Positive Variable x /0/;', ['number', '0']],
  ])(
    'treats the modifier in "%s" as a keyword before the real declaration',
    (text, value) => {
      const [modifier, keyword, name] = text.split(' ');
      expect(meaningfulTokens(text)).toEqual([
        ['keyword', modifier],
        ['keyword', keyword],
        ['identifier', name],
        ['delimiter', '/'],
        value,
        ['delimiter', '/'],
        ['delimiter', ';'],
      ]);
    },
  );

  it.each([
    ...['sum', 'prod', 'smax', 'smin', 'sand', 'sor', 'ord', 'card'].map(
      (word) => [word, 'keyword'],
    ),
    ...['log', 'max', 'round', 'sqrt', 'abs'].map((word) => [
      word,
      'support.function',
    ]),
    ...['sameas', 'break', 'puthd', 'putheader', 'semicont', 'system'].map(
      (word) => [word, 'keyword'],
    ),
    ...['using', 'minimizing', 'to', 'downto', 'by'].map((word) => [
      word,
      'keyword',
    ]),
    ...['arccos', 'rPower', 'jdate', 'bool_and'].map((word) => [
      word,
      'support.function',
    ]),
    ...['and', 'or', 'not', 'xor', 'imp', 'eqv', 'eq'].map((word) => [
      word,
      'operator.word',
    ]),
    ...['rmiqcp', 'emp'].map((word) => [word, 'type']),
    ['all', 'constant'],
    // Not a GAMS function.
    ['entier', 'identifier'],
  ])('highlights "%s" as %s', (word, token) => {
    expect(meaningfulTokens(`${word} x`)).toEqual([
      [token, word],
      ['identifier', 'x'],
    ]);
  });

  it.each([
    ['.5', 'number.float'],
    ['5.', 'number.float'],
    ['5.e2', 'number.float'],
    ['2.5e-3', 'number.float'],
  ])('highlights %s as one number', (number, token) => {
    expect(meaningfulTokens(`x = ${number};`)).toEqual([
      ['identifier', 'x'],
      ['operator', '='],
      [token, number],
      ['delimiter', ';'],
    ]);
  });

  it('keeps an equation definition operator after a number', () => {
    expect(meaningfulTokens('e1..')).toEqual([
      ['identifier', 'e1'],
      ['operator', '..'],
    ]);
  });

  it('highlights variable attribute suffixes', () => {
    expect(meaningfulTokens('x.LO = y.l + z.scale;')).toEqual([
      ['identifier', 'x'],
      ['operator', '.'],
      ['attribute', 'LO'],
      ['operator', '='],
      ['identifier', 'y'],
      ['operator', '.'],
      ['attribute', 'l'],
      ['operator', '+'],
      ['identifier', 'z'],
      ['operator', '.'],
      ['attribute', 'scale'],
      ['delimiter', ';'],
    ]);
  });

  it('keeps quoted table labels with spaces whole', () => {
    const text = [
      'Table d(i,j)',
      "         'new york'  chicago",
      "'san diego'   2.5    1.8;",
    ].join('\n');
    expect(meaningfulTokens(text)).toEqual([
      ['keyword', 'Table'],
      ['identifier', 'd(i,j)'],
      ['variable.value', "'new york'"],
      ['variable.value', 'chicago'],
      ['variable.value', "'san diego'"],
      ['number.float', '2.5'],
      ['number.float', '1.8'],
      ['delimiter', ';'],
    ]);
  });

  it("starts new column headers at a table's + continuation line", () => {
    const text = [
      'Table t(i,j)',
      '    a  b',
      'r1  1  2',
      '+   c  d',
      'r1  3  4;',
    ].join('\n');
    expect(meaningfulTokens(text)).toEqual([
      ['keyword', 'Table'],
      ['identifier', 't(i,j)'],
      ['variable.value', 'a'],
      ['variable.value', 'b'],
      ['variable.value', 'r1'],
      ['number', '1'],
      ['number', '2'],
      ['operator', '+'],
      ['variable.value', 'c'],
      ['variable.value', 'd'],
      ['variable.value', 'r1'],
      ['number', '3'],
      ['number', '4'],
      ['delimiter', ';'],
    ]);
  });

  it("highlights a Table's own column headers and each row's label/values distinctly, then resumes ordinary code", () => {
    const text = [
      "Table d(i,j) 'distance in thousands of miles'",
      '              new-york  chicago  topeka',
      '   seattle         2.5      1.7     1.8',
      '   san-diego       2.5      1.8     1.4;',
      'x = 1;',
    ].join('\n');
    expect(meaningfulTokens(text)).toEqual([
      ['keyword', 'Table'],
      ['identifier', 'd(i,j)'],
      ['string', "'distance in thousands of miles'"],
      ['variable.value', 'new-york'],
      ['variable.value', 'chicago'],
      ['variable.value', 'topeka'],
      ['variable.value', 'seattle'],
      ['number.float', '2.5'],
      ['number.float', '1.7'],
      ['number.float', '1.8'],
      ['variable.value', 'san-diego'],
      ['number.float', '2.5'],
      ['number.float', '1.8'],
      ['number.float', '1.4'],
      ['delimiter', ';'],
      ['identifier', 'x'],
      ['operator', '='],
      ['number', '1'],
      ['delimiter', ';'],
    ]);
  });

  it('supports a Table declared with no explanatory text at all', () => {
    const text = ['Table d(i,j)', '   c1  c2', '   r1  1  2;'].join('\n');
    expect(meaningfulTokens(text)).toEqual([
      ['keyword', 'Table'],
      ['identifier', 'd(i,j)'],
      ['variable.value', 'c1'],
      ['variable.value', 'c2'],
      ['variable.value', 'r1'],
      ['number', '1'],
      ['number', '2'],
      ['delimiter', ';'],
    ]);
  });

  it('highlights a Parameter data list whose keys are separated by newlines alone', () => {
    const text = [
      'Parameter',
      "   a(i) 'capacity of plant i in cases'",
      '        / seattle    350',
      '          san-diego  600 /;',
    ].join('\n');
    expect(meaningfulTokens(text)).toEqual([
      ['keyword', 'Parameter'],
      ['identifier', 'a(i)'],
      ['string', "'capacity of plant i in cases'"],
      ['delimiter', '/'],
      ['variable.value', 'seattle'],
      ['number', '350'],
      ['variable.value', 'san-diego'],
      ['number', '600'],
      ['delimiter', '/'],
      ['delimiter', ';'],
    ]);
  });
});

describe('gamsMonarchLanguage %substitutions%', () => {
  const sub = (text) => ['variable.predefined', text];
  const id = (text) => ['identifier', text];
  const val = (text) => ['variable.value', text];
  const str = (text) => ['string', text];
  const num = (text) => ['number', text];
  const delim = (text) => ['delimiter', text];
  const op = (text) => ['operator', text];
  const kw = (text) => ['keyword', text];

  // Each part is its own token; the surrounding token's state carries on.
  it.each([
    [
      'x%SUF%(i) = %PRE%y + a%M%b;',
      [
        id('x'),
        sub('%SUF%'),
        ['delimiter.parenthesis', '('],
        id('i'),
        ['delimiter.parenthesis', ')'],
        op('='),
        sub('%PRE%'),
        id('y'),
        op('+'),
        id('a'),
        sub('%M%'),
        id('b'),
        delim(';'),
      ],
    ],
    ['x=%X%;', [id('x'), op('='), sub('%X%'), delim(';')]],
    [
      'y = %P%set + table%S%;',
      [
        id('y'),
        op('='),
        sub('%P%'),
        id('set'),
        op('+'),
        id('table'),
        sub('%S%'),
        delim(';'),
      ],
    ],
    [
      'solve m%X% using %TYPE% minimizing z;',
      [
        kw('solve'),
        id('m'),
        sub('%X%'),
        kw('using'),
        sub('%TYPE%'),
        kw('minimizing'),
        id('z'),
        delim(';'),
      ],
    ],
    [
      "display 'abc %X% def', \"%Y%\", '%A%%B%x', '50% %1%';",
      [
        kw('display'),
        str("'abc "),
        sub('%X%'),
        str(" def'"),
        delim(','),
        str('"'),
        sub('%Y%'),
        str('"'),
        delim(','),
        str("'"),
        sub('%A%%B%'),
        str("x'"),
        delim(','),
        str("'50% "),
        sub('%1'),
        str("%'"),
        delim(';'),
      ],
    ],
    [
      "Set a%P% 'text' / x%S%, y /;",
      [
        kw('Set'),
        id('a'),
        sub('%P%'),
        str("'text'"),
        delim('/'),
        val('x'),
        sub('%S%'),
        delim(','),
        val('y'),
        delim('/'),
        delim(';'),
      ],
    ],
    [
      'Set %P%a(i) my %T% text / %K%b \'a %X%\', "%Y%" /;',
      [
        kw('Set'),
        sub('%P%'),
        id('a(i)'),
        str(' my '),
        sub('%T%'),
        str(' text '),
        delim('/'),
        sub('%K%'),
        val('b'),
        str("'a "),
        sub('%X%'),
        str("'"),
        delim(','),
        val('"'),
        sub('%Y%'),
        val('"'),
        delim('/'),
        delim(';'),
      ],
    ],
    [
      "Parameter p(i,%D%) 'cap %U%' / k%A% 1%E%, %K% 5 /;",
      [
        kw('Parameter'),
        id('p'),
        id('(i,'),
        sub('%D%'),
        id(')'),
        str("'cap "),
        sub('%U%'),
        str("'"),
        delim('/'),
        val('k'),
        sub('%A%'),
        num('1'),
        sub('%E%'),
        delim(','),
        sub('%K%'),
        num('5'),
        delim('/'),
        delim(';'),
      ],
    ],
    [
      [
        'Table t%S%(i,j) "%DESC%"',
        '        c%C1%   %C2%',
        '%R%     1       2%V%',
        '+       d',
        'r%R%    3;',
      ].join('\n'),
      [
        kw('Table'),
        id('t'),
        sub('%S%'),
        id('(i,j)'),
        str('"'),
        sub('%DESC%'),
        str('"'),
        val('c'),
        sub('%C1%'),
        sub('%C2%'),
        sub('%R%'),
        num('1'),
        num('2'),
        sub('%V%'),
        op('+'),
        val('d'),
        val('r'),
        sub('%R%'),
        num('3'),
        delim(';'),
      ],
    ],
  ])('highlights the substitutions in %j', (text, expected) => {
    expect(meaningfulTokens(text)).toEqual(expected);
  });

  // $batInclude arguments, the file name and the dollar symbol.
  it.each([
    [
      '%1 = sqr(%2) - %10;',
      [
        sub('%1'),
        op('='),
        ['support.function', 'sqr'],
        ['delimiter.parenthesis', '('],
        sub('%2'),
        ['delimiter.parenthesis', ')'],
        op('-'),
        sub('%10'),
        delim(';'),
      ],
    ],
    [
      "x%1(i) = 1%$(y) + '%0';",
      [
        id('x'),
        sub('%1'),
        ['delimiter.parenthesis', '('],
        id('i'),
        ['delimiter.parenthesis', ')'],
        op('='),
        num('1'),
        sub('%$'),
        ['delimiter.parenthesis', '('],
        id('y'),
        ['delimiter.parenthesis', ')'],
        op('+'),
        str("'"),
        sub('%0'),
        str("'"),
        delim(';'),
      ],
    ],
    [
      "Set s%1 / a%2 'x %3' /;",
      [
        kw('Set'),
        id('s'),
        sub('%1'),
        delim('/'),
        val('a'),
        sub('%2'),
        str("'x "),
        sub('%3'),
        str("'"),
        delim('/'),
        delim(';'),
      ],
    ],
    [
      '%$if set x $set y %1',
      [
        sub('%$'),
        ['keyword.directive', 'if'],
        ['meta.directive.regex', ' set x '],
        ['keyword.directive', '$set'],
        ['meta.directive.regex', ' y '],
        sub('%1'),
      ],
    ],
    [
      '$if exist x.inc %$include x.inc',
      [
        ['keyword.directive', '$if'],
        ['meta.directive.regex', ' exist x.inc '],
        sub('%$'),
        ['keyword.directive', 'include'],
        ['meta.directive.regex', ' x.inc'],
      ],
    ],
    ["display '% %x %';", [kw('display'), str("'% %x %'"), delim(';')]],
  ])('highlights the batInclude substitutions in %j', (text, expected) => {
    expect(meaningfulTokens(text)).toEqual(expected);
  });

  // The next line shows the end-of-line transition was made.
  it.each([
    ['a symbol alone on its line', 'Set\n   a%P%\n   b;', [id('b')]],
    ['a batInclude argument', 'Set\n   a%1\n   b;', [id('b')]],
    ['explanatory text', 'Set a text %T%\n   b;', [id('b')]],
    ['quoted explanatory text', "Set a 'x %T%'\n   b;", [id('b')]],
    [
      'a data key alone on its line',
      'Set k / x%S%\n   y /;',
      [val('y'), delim('/')],
    ],
    [
      'a data value',
      'Parameter v / a %V%\n   b 2 /;',
      [val('b'), num('2'), delim('/')],
    ],
    ['table headers', 'Table t\n   c%A% %B%\n   r 1;', [val('r'), num('1')]],
    [
      'a table row label alone on its line',
      'Table t\n   c\n   r%R%\n   s 1;',
      [val('s'), num('1')],
    ],
    ['a table row', 'Table t\n   c\n   r 1%V%\n   s 2;', [val('s'), num('2')]],
    ['a directive', '$set X %Y%\nSet i;', [kw('Set'), id('i')]],
  ])('ends %s with a substitution like any other token', (_, text, next) => {
    const tokens = meaningfulTokens(text);
    expect(tokens.slice(-next.length - 1)).toEqual([...next, delim(';')]);
  });

  it.each([
    '* comment %X% %1 %$',
    '$ontext\ntext %X%\n$offtext',
    '$onEchoV > f.txt\ntext %X%\n$offEcho',
    '$onPutV\ntext %X%\n$offPut',
  ])('does not highlight a substitution in %j', (text) => {
    expect(meaningfulTokens(text).map(([token]) => token)).not.toContain(
      'variable.predefined',
    );
  });

  it.each(['$onEcho', '$onEchoS', '$onPut', '$onPutS'])(
    'highlights a substitution in a %s body',
    (opener) => {
      const closer = opener.startsWith('$onEcho') ? '$offEcho' : '$offPut';
      expect(meaningfulTokens(`${opener}\na %X% b\n${closer}`)).toEqual([
        ['keyword.directive', opener],
        str('a '),
        sub('%X%'),
        str(' b'),
        ['keyword.directive', closer],
      ]);
    },
  );

  it('keeps the state stack shallow however many lines a declaration spans', () => {
    const lines = (count, line) =>
      Array.from({ length: count }, (_, k) => line(k));
    const text = [
      'Table t(i,j)',
      "   c1  'c 2'",
      ...lines(200, (k) => `r${k}%R%  1  ${k}`),
      ';',
      'Set s /',
      ...lines(200, (k) => (k % 2 ? `   e${k} 'text %T%'` : `* comment ${k}`)),
      '/;',
      'Parameter p /',
      ...lines(200, (k) => `   k${k}  ${k}`),
      '/;',
      'Sets',
      ...lines(200, (k) => `   s${k} 'desc ${k}'`),
      ';',
    ].join('\n');
    expect(tokenizeGams(text).maxDepth).toBeLessThanOrEqual(3);
  });
});

describe('gamsMonarchLanguage comments', () => {
  it.each([
    [
      '* TODO: fix this later',
      [
        ['comment', '*'],
        ['comment.todo', 'TODO'],
        ['comment', ': fix this later'],
      ],
    ],
    [
      '* TODO',
      [
        ['comment', '*'],
        ['comment.todo', 'TODO'],
      ],
    ],
    [
      '* mastodon',
      [
        ['comment', '*'],
        ['comment', ' mastodon'],
      ],
    ],
    [
      '$ontext\nTODO: document this\n$offtext',
      [
        ['comment', '$ontext'],
        ['comment.todo', 'TODO'],
        ['comment', ': document this'],
        ['comment', '$offtext'],
      ],
    ],
    [
      '$ontext\nmastodons\n$offtext',
      [
        ['comment', '$ontext'],
        ['comment', 'mastodons'],
        ['comment', '$offtext'],
      ],
    ],
  ])('highlights TODO markers in %j only as whole words', (text, expected) => {
    expect(meaningfulTokens(text)).toEqual(expected);
  });

  it.each(['* TODO: revisit', '*', '*   '])(
    'resumes ordinary code after a "%s" comment line',
    (line) => {
      expect(meaningfulTokens(`${line}\nSet kk(kk);`).slice(-3)).toEqual([
        ['keyword', 'Set'],
        ['identifier', 'kk(kk)'],
        ['delimiter', ';'],
      ]);
    },
  );
});

describe('createGamsCompletionProvider', () => {
  const provider = createGamsCompletionProvider(makeFakeMonaco());
  const suggest = (text, lineNumber, column) =>
    provider.provideCompletionItems(
      makeModel(text),
      { lineNumber, column },
      {},
      {},
    );
  const labelsAt = (...args) =>
    suggest(...args).suggestions.map((s) => s.label);

  it.each([
    ['$ontext\ndocs\n\n$offtext\n', ['$offtext']],
    ['$onecho > out.txt\ntext\n\n$offecho\n', ['$offecho']],
    [
      '$onembeddedCode Python:\nimport sys\n\n$offembeddedCode\n',
      ['$offEmbeddedCode'],
    ],
    [
      'embeddedCode Python:\nimport sys\n\nendEmbeddedCode\n',
      ['endEmbeddedCode', 'pauseEmbeddedCode'],
    ],
  ])('only suggests the closers inside %j', (text, expected) => {
    expect(labelsAt(text, 3, 1)).toEqual(expected);
  });

  it('offers directives and keywords again once $ontext is closed', () => {
    const labels = labelsAt('$ontext\ndocs\n$offtext\n\n', 4, 1);
    expect(labels).toContain('$ontext');
    expect(labels).toContain('set'); // a keyword
  });

  it('prioritizes $elseif/$else/$endif inside an open $ifthen block without duplicating them', () => {
    const labels = labelsAt('$ifthen 1==1\nx = 1;\n\n$endif\n', 3, 1);
    expect(labels.slice(0, 3)).toEqual(['$elseif', '$else', '$endif']);
    expect(labels).toContain('$ontext');
    expect(new Set(labels).size).toBe(labels.length);
  });

  it('offers solve types right after "using"', () => {
    expect(labelsAt('solve m using \n', 1, 15)).toEqual(
      expect.arrayContaining(['lp', 'nlp', 'mip']),
    );
  });

  it('does not offer dollar directives mid-line, away from column 1', () => {
    const labels = labelsAt('x = 1 + \n', 1, 9);
    expect(labels).not.toContain('$ontext');
    expect(labels).toContain('set');
  });

  it.each([
    ['$\n', 2],
    ['$if\n', 4],
  ])(
    "extends the replacement range in %j to cover an already-typed '$'",
    (text, column) => {
      expect(suggest(text, 1, column).suggestions[0].range).toEqual({
        startLineNumber: 1,
        endLineNumber: 1,
        startColumn: 1,
        endColumn: column,
      });
    },
  );
});

describe('createGamsHoverProvider', () => {
  const provider = createGamsHoverProvider(makeFakeMonaco());
  const hoverAt = (text, lineNumber, needle) =>
    provider.provideHover(
      makeModel(text),
      positionOf(text, lineNumber, needle),
    );
  // The displayed text; contents are Markdown with GAMS text escaped.
  const hoverTextAt = (...args) =>
    hoverAt(...args)?.contents[0].value.replace(/\\(.)/g, '$1');

  it.each([
    ["Set idx 'canning *plants* a_b' /a/;\nx(idx) = 1;", 2, 'idx'],
    ['$stars ####', 1, 'stars'],
  ])('escapes Markdown in the hover for %j', (text, line, needle) => {
    const { value } = hoverAt(text, line, needle).contents[0];
    expect(value).not.toMatch(/(^|[^\\])[*_#]/);
  });

  it.each([
    [
      'a quoted description at a later reference',
      "Set idx 'canning plants' /seattle, san-diego/;\nx(idx) = 1;",
      2,
      'canning plants',
    ],
    [
      'an unquoted description',
      'Scalar idx freight in dollars per case /90/;\ny = idx;',
      2,
      'freight in dollars per case',
    ],
    [
      'a domain-qualified symbol by its bare name',
      "Parameter idx(i) 'capacity of plant i' /1/;\nx(idx) = 1;",
      2,
      'capacity of plant i',
    ],
    [
      'a symbol regardless of case',
      "Set IDX 'the index' /a,b/;\nx(idx) = 1;",
      2,
      'the index',
    ],
    [
      'a description followed by a comment line',
      'set idx       bla\n* new parameters\nx(idx) = 1;',
      3,
      'bla',
    ],
    [
      'a description followed by a directive line',
      'set idx       bla\n$if not set FOO $setglobal FOO default\nx(idx) = 1;',
      3,
      'bla',
    ],
    [
      'a later symbol after a directive interrupts the block',
      "Sets\n   x 'canning plants' / seattle /\n$if 1 1 $goto skip\n   idx 'markets' / new-york /;",
      4,
      'markets',
    ],
    [
      'a symbol right after an inline $ condition',
      "Set idx 'the condition set' /a,b/;\ny = sum(i$idx(i), x(i));",
      2,
      'the condition set',
    ],
  ])('shows %s', (_label, text, line, expected) => {
    expect(hoverTextAt(text, line, 'idx')).toBe(expected);
  });

  it('resolves symbols in a file with CRLF line endings', () => {
    const text = ['Set', "   idx 'canning plants' / a /;", 'x(idx) = 1;'].join(
      '\r\n',
    );
    const position = positionOf(text, 3, 'idx');
    expect(hoverTextAt(text, 3, 'idx')).toBe('canning plants');
    expect(
      createGamsDefinitionProvider(makeFakeMonaco()).provideDefinition(
        makeModel(text),
        position,
      ).range,
    ).toEqual({
      startLineNumber: 2,
      startColumn: 4,
      endLineNumber: 2,
      endColumn: 7,
    });
  });

  it('gives each symbol in a multi-symbol block its own description', () => {
    const text = [
      'Sets',
      "   idx1 'canning plants' / seattle, san-diego /",
      "   idx2 'markets' / new-york, chicago, topeka /;",
    ].join('\n');
    expect(hoverTextAt(text, 2, 'idx1')).toBe('canning plants');
    expect(hoverTextAt(text, 3, 'idx2')).toBe('markets');
  });

  it.each([
    ['a symbol without a description', 'Set idx /a,b,c/;', 1, 'idx'],
    ['a bare declaration', 'Set idx;', 1, 'idx'],
    ['a symbol on the next line', 'Set idx\nother;\nx(idx) = 1;', 3, 'idx'],
    ['an undeclared word', 'x = 1;', 1, 'x'],
    ['a word in a `*` comment', '* this tests if its correct', 1, 'if'],
    ['a word in $ontext', '$ontext\ntests if correct\n$offtext', 2, 'if'],
    ['a word in a string', "display 'check if valid';", 1, 'if'],
    ['a word in explanatory text', 'Set i check if valid;', 1, 'if'],
    [
      "a word in a directive's argument",
      '$if not exist %INPUT_FILE% $echo Input file required',
      1,
      'file',
    ],
    ['a macro with no body', '$macro empty\nempty;', 2, 'empty'],
    ['a bare Alias(z)', 'Alias(z);', 1, 'z'],
  ])('shows nothing for %s', (_label, text, line, needle) => {
    expect(hoverAt(text, line, needle)).toBeNull();
  });

  it.each([
    '$set x 1',
    '* the set x of whatever',
    '$ontext\nset x my docs\n$offtext',
    '$onecho > f.txt\nset x my docs\n$offecho',
    "display 'set x quoted';",
    "Set i 'plants' /a/;\n* alias (i,x)",
  ])('ignores declarations outside code in %j', (prefix) => {
    const text = `${prefix}\nx = 1;`;
    expect(hoverAt(text, text.split('\n').length, 'x')).toBeNull();
  });

  it.each([2, 3])(
    'shows nothing for a substitution symbol naming a macro on line %i',
    (line) => {
      const text = "$macro X 1\ny = %X%;\ndisplay 'a %X% b';";
      const model = makeModel(text);
      const position = positionOf(text, line, 'X');
      expect(provider.provideHover(model, position)).toBeNull();
      expect(
        createGamsDefinitionProvider(makeFakeMonaco()).provideDefinition(
          model,
          position,
        ),
      ).toBeNull();
    },
  );

  it.each(["set a%P% 'd';\nx(a) = 1;", "set a%P%b 'd';\nx(a) = 1;"])(
    'registers no symbol for a name with a substitution in %j',
    (text) => {
      const position = positionOf(text, 2, 'a');
      expect(provider.provideHover(makeModel(text), position)).toBeNull();
      expect(
        createGamsDefinitionProvider(makeFakeMonaco()).provideDefinition(
          makeModel(text),
          position,
        ),
      ).toBeNull();
    },
  );

  it.each([
    "set %P%a 'd', b 'e';\nx(b) = 1;",
    "set %P%a 'd',\n b 'e';\nx(b) = 1;",
    "set %1a 'd', b 'e';\nx(b) = 1;",
  ])('still describes the symbols after a substituted name in %j', (text) => {
    const lines = text.split('\n');
    const position = positionOf(text, lines.length, 'b');
    expect(provider.provideHover(makeModel(text), position).contents).toEqual([
      { value: 'e' },
    ]);
    const declLine = lines.findIndex((l) => l.includes("b 'e'"));
    expect(
      createGamsDefinitionProvider(makeFakeMonaco()).provideDefinition(
        makeModel(text),
        position,
      ).range,
    ).toMatchObject({
      startLineNumber: declLine + 1,
      startColumn: lines[declLine].indexOf('b') + 1,
    });
  });

  it('shows the documentation text for a keyword', () => {
    expect(hoverTextAt('Set idx /a,b/;', 1, 'Set')).toBe(
      'Declares a set - a collection of elements used to index other symbols.',
    );
  });

  it.each([
    ['a and b;', 'and'],
    ['if(x, y = 1);', 'if'],
    ['y = sum(i, x(i));', 'sum'],
    ['y = round(x);', 'round'],
    ['$include foo.gms', 'include'],
    ['$  include foo.gms', 'include'],
    ['$echo hello >> out.txt', 'echo'],
    ['$log hello world', 'log'],
    ['$onEmpty', 'onEmpty'],
    ['$loadDCM v', 'loadDCM'],
    ['$loadFilteredR v', 'loadFilteredR'],
    ['$onEchoV out.txt', 'onEchoV'],
    ['$abort', 'abort'],
    ['$offSymList', 'offSymList'],
    ['$offSymXRef', 'offSymXRef'],
  ])('documents "%s" on hover', (text, needle) => {
    expect(hoverTextAt(text, 1, needle)).toEqual(expect.any(String));
  });

  it("shows the second directive's own doc, not the 'set' keyword's, later on the same line", () => {
    const text = '$if not set GDX_INPUT $set GDX_INPUT all.gdx';
    expect(hoverTextAt(text, 1, 'set GDX_INPUT all')).toBe(
      'Defines a compile-time text substitution symbol (%name%).',
    );
  });

  it.each([
    ['$include foo.gms', '$include', 'include'],
    ['$  include foo.gms', '$  include', 'include'],
    ['$if not set X $set X all.gdx', '$set', 'set X all'],
  ])(
    'extends the hover range in "%s" back to its own $',
    (text, directive, needle) => {
      const start = text.indexOf(directive) + 1;
      expect(hoverAt(text, 1, needle).range).toEqual({
        startLineNumber: 1,
        endLineNumber: 1,
        startColumn: start,
        endColumn: start + directive.length,
      });
    },
  );

  it("shows a macro's own definition at its declaration and a later reference, never a declaration's text", () => {
    const text = [
      "$macro put_slog put_utility logfile 'log' /",
      "put_slog 'Checking inputs' /;",
    ].join('\n');
    expect(hoverTextAt(text, 1, 'put_slog')).toBe(
      "Macro: put_utility logfile 'log' /",
    );
    expect(hoverTextAt(text, 2, 'put_slog')).toBe(
      "Macro: put_utility logfile 'log' /",
    );
  });

  it.each([
    ["Set i 'canning plants' /a/;\nAlias(i,j);\nx(j) = 1;", 3, 'j'],
    ["Set i 'canning plants' /a/;\nAlias(i,j);", 2, 'j'],
    ["Set i 'canning plants' /a/;\nAlias(i,j,k);", 2, 'k'],
    ["Set i 'canning plants' /a/;\nALIAS(I, J);", 2, 'J'],
    ["Set i 'canning plants' /a/;\nalias (i,ip), (c,cp);", 2, 'ip'],
    ["Set i 'canning plants' /a/;\nalias (c,cp)\n      (i,ip);", 3, 'ip'],
  ])(
    "labels alias hovers with the main symbol's description in %j",
    (text, line, needle) => {
      expect(hoverTextAt(text, line, needle)).toBe('alias for: canning plants');
    },
  );

  it("falls back to the main symbol's own name when it has no description", () => {
    const text = 'Set i /seattle/;\nalias (i,j), (c,cp);';
    expect(hoverTextAt(text, 2, 'j')).toBe('alias for: i');
    expect(hoverTextAt(text, 2, 'cp')).toBe('alias for: c');
  });

  it("shows a Table's own description, skipping a directive before its name, but none for its row and column labels", () => {
    const text = [
      'Table',
      '$if 1 1 $goto skipTable',
      "d(i,j) 'distance in thousands of miles'",
      '              new-york  chicago  topeka',
      '   seattle         2.5      1.7     1.8;',
      'x(d) = 1;',
    ].join('\n');
    expect(hoverTextAt(text, 3, 'd')).toBe('distance in thousands of miles');
    expect(hoverTextAt(text, 6, 'd')).toBe('distance in thousands of miles');
    expect(hoverAt(text, 4, 'new-york')).toBeNull();
    expect(hoverAt(text, 5, 'seattle')).toBeNull();
  });

  it('shows no hover for Parameter data-list keys separated by newlines alone', () => {
    const text = [
      'Parameter',
      "   capacity(i) 'capacity of plant i in cases'",
      '        / seattle    350',
      '          san-diego  600 /;',
    ].join('\n');
    expect(hoverTextAt(text, 2, 'capacity')).toBe(
      'capacity of plant i in cases',
    );
    expect(hoverAt(text, 3, 'seattle')).toBeNull();
    expect(hoverAt(text, 4, 'san-diego')).toBeNull();
  });

  it('tokenizes a model version only once across hover and definition requests', () => {
    const monaco = makeFakeMonaco();
    const text = "Set idx 'plants' /a/;\nx(idx) = 1;";
    const model = makeModel(text);
    const hover = createGamsHoverProvider(monaco);
    hover.provideHover(model, positionOf(text, 1, 'idx'));
    hover.provideHover(model, positionOf(text, 2, 'idx'));
    createGamsDefinitionProvider(monaco).provideDefinition(
      model,
      positionOf(text, 2, 'idx'),
    );
    expect(monaco.editor.tokenize).toHaveBeenCalledTimes(1);
  });
});

describe('createGamsDefinitionProvider', () => {
  const provider = createGamsDefinitionProvider(makeFakeMonaco());
  const definitionAt = (text, lineNumber, needle) =>
    provider.provideDefinition(
      makeModel(text),
      positionOf(text, lineNumber, needle),
    );

  it.each([
    ["Set idx 'canning plants' /seattle/;\nx(idx) = 1;", 'idx', 5],
    ["Parameter idx(i) 'capacity' /1/;\nx(idx) = 1;", 'idx', 11],
    ['Set idx;\nx(idx) = 1;', 'idx', 5],
    [
      "$macro put_slog put_utility logfile 'log' /\nput_slog 'x' /;",
      'put_slog',
      8,
    ],
    ['Alias (i, ip);\nx(ip) = 1;', 'ip', 11],
  ])(
    'jumps from a reference in %j to its declaration',
    (text, needle, column) => {
      expect(definitionAt(text, 2, needle)).toEqual({
        uri: 'fake-model-uri',
        range: {
          startLineNumber: 1,
          startColumn: column,
          endLineNumber: 1,
          endColumn: column + needle.length,
        },
      });
    },
  );

  it.each([
    ["Set idx 'canning plants' /a/;\n* idx in a comment", 'idx'],
    ["Set idx 'canning plants' /a/;\ny = 'idx in a string';", 'idx'],
    ['$set x 1\nx = 1;', 'x'],
    ['* the set x of whatever\nx = 1;', 'x'],
  ])('returns nothing for %j', (text, needle) => {
    expect(definitionAt(text, 2, needle)).toBeNull();
  });

  it.each([
    ['$onecho > x.gms', '$offecho'],
    ['$ontext', '$offtext'],
  ])('ignores a $macro inside %s', (open, close) => {
    const text = `${open}\n$macro foo(x) x*2\n${close}\ny = foo(1);`;
    expect(definitionAt(text, 4, 'foo')).toBeNull();
    expect(
      createGamsSemanticTokensProvider(
        makeFakeMonaco(),
      ).provideDocumentSemanticTokens(makeModel(text)).data,
    ).toHaveLength(0);
  });
});

describe('createGamsSemanticTokensProvider', () => {
  const provider = createGamsSemanticTokensProvider(makeFakeMonaco());

  // Decodes Monaco's delta-encoded data (5 integers per token) into ranges.
  const rangesOf = (text) => {
    const { data } = provider.provideDocumentSemanticTokens(makeModel(text));
    const ranges = [];
    let line = 0;
    let start = 0;
    for (let i = 0; i < data.length; i += 5) {
      const [deltaLine, deltaStart, length] = data.slice(i, i + 3);
      line += deltaLine;
      start = deltaLine === 0 ? start + deltaStart : deltaStart;
      ranges.push({
        line: line + 1,
        startColumn: start + 1,
        endColumn: start + 1 + length,
      });
    }
    return ranges;
  };

  it('reports no tokens at all when the document defines no macros', () => {
    expect(rangesOf('x = 1;')).toEqual([]);
  });

  it.each([
    "$macro put_slog put_utility logfile 'log' /\nput_slog 'Check:' /;",
    '$macro PUT_SLOG foo\nPut_Slog x;',
  ])('highlights the declaration and every later reference in %j', (text) => {
    expect(rangesOf(text)).toEqual([
      { line: 1, startColumn: 8, endColumn: 16 },
      { line: 2, startColumn: 1, endColumn: 9 },
    ]);
  });

  it('does not highlight a substitution symbol named like a macro', () => {
    expect(rangesOf("$macro X 1\ny = %X% + 'a %X%';")).toEqual([
      { line: 1, startColumn: 8, endColumn: 9 },
    ]);
  });

  it('does not highlight an occurrence of the macro name inside a comment or string', () => {
    const text = [
      '$macro put_slog put_utility logfile "log" /',
      '* put_slog mentioned only in a comment here',
      "y = 'put_slog is not a real call here';",
    ].join('\n');
    expect(rangesOf(text)).toEqual([
      { line: 1, startColumn: 8, endColumn: 16 },
    ]);
  });
});
