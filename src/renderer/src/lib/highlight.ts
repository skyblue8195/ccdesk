/**
 * Tiny, dependency-free code tokenizer for the chat timeline's code blocks.
 *
 * It colourises the handful of languages that actually show up in a coding session
 * (JS/TS, JSON, Python, shell/PowerShell, CSS, HTML) and degrades to a generic
 * strings+comments+numbers pass for anything else. It is deliberately not a real
 * parser: it never executes anything, works on a bounded input, and worst case it
 * paints a token as plain text.
 */

export type CodeTokenType =
  | 'plain'
  | 'comment'
  | 'string'
  | 'number'
  | 'keyword'
  | 'literal'
  | 'type'
  | 'func'
  | 'tag'
  | 'attr'
  | 'punct'

export interface CodeToken {
  type: CodeTokenType
  v: string
}

/** Above this size we skip highlighting entirely (the block still renders). */
const MAX_HIGHLIGHT_CHARS = 24_000
const MAX_TOKENS = 6000

interface Rule {
  type: CodeTokenType
  /** MUST use only non-capturing groups, so the group index maps to the rule. */
  re: string
}

const JS_KEYWORDS =
  'const|let|var|function|return|if|else|for|while|do|switch|case|break|continue|new|class|extends|super|this|typeof|instanceof|in|of|try|catch|finally|throw|await|async|yield|delete|void|static|get|set|import|export|from|default|interface|type|enum|implements|private|public|protected|readonly|as|satisfies|declare|namespace|module|is|keyof|infer|asserts'

const PY_KEYWORDS =
  'def|class|return|if|elif|else|for|while|try|except|finally|raise|with|as|import|from|pass|break|continue|lambda|yield|global|nonlocal|assert|del|in|is|not|and|or|async|await|match|case'

const SH_KEYWORDS =
  'if|then|else|elif|fi|for|while|do|done|case|esac|function|return|export|local|readonly|declare|source|echo|cd|set|unset|exit|trap|shift|eval|exec|ulimit|umask|wait|printf|test|alias|type|command|param|begin|process|end|try|catch|finally|throw|foreach|in|class|using|switch|break|continue|default'

const CSS_AT = '@media|@import|@supports|@keyframes|@font-face|@charset|@layer|@container'

/**
 * String-literal patterns.
 *
 * Built by joining the alternatives instead of writing one long literal, so each
 * quote flavour uses the JS quoting style that needs no extra escaping — that is
 * exactly where a hand-written pattern goes wrong.
 */
const RE_STR_TEMPLATE = '`(?:\\\\.|[^`\\\\])*`'
const RE_STR_DOUBLE = '"(?:\\\\.|[^"\\\\\\n])*"'
const RE_STR_SINGLE = "'(?:\\\\.|[^'\\\\\\n])*'"
const RE_STR_TRIPLE = '(?:[rbuf]{0,2})?\"\"\"[\\s\\S]*?\"\"\"|(?:[rbuf]{0,2})?\'\'\'[\\s\\S]*?\'\'\''
const RE_STR_JSON = '"(?:\\\\.|[^"\\\\])*"'
const RE_STR_SQL = "'(?:''|[^'])*'"

const RE_STRING_JS = [RE_STR_TEMPLATE, RE_STR_DOUBLE, RE_STR_SINGLE].join('|')
const RE_STRING_PY = [RE_STR_TRIPLE, RE_STR_DOUBLE, RE_STR_SINGLE].join('|')

const RULES: Record<string, Rule[]> = {
  js: [
    { type: 'comment', re: '\\/\\*[\\s\\S]*?\\*\\/|\\/\\/[^\\n]*' },
    { type: 'string', re: RE_STRING_JS },
    { type: 'number', re: '\\b0[xX][0-9a-fA-F_]+\\b|\\b\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?\\b' },
    { type: 'keyword', re: `\\b(?:${JS_KEYWORDS})\\b` },
    { type: 'literal', re: '\\b(?:true|false|null|undefined|NaN|Infinity)\\b' },
    { type: 'type', re: '\\b(?:string|number|boolean|any|unknown|never|object|symbol|bigint|void)\\b' },
    { type: 'func', re: '\\b[A-Za-z_$][\\w$]*(?=\\s*\\()' },
    { type: 'func', re: '\\b[A-Z][\\w$]*(?=\\s*[<.]?\\s*[a-zA-Z_$])' },
    { type: 'punct', re: '[{}()\\[\\];,.]|=>|\\?\\?=?|\\.\\.\\.|<|>|[-+*/%&|^!~=]+' }
  ],
  json: [
    { type: 'attr', re: RE_STR_JSON + '(?=\\s*:)' },
    { type: 'string', re: RE_STR_JSON },
    { type: 'number', re: '-?\\b\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?\\b' },
    { type: 'literal', re: '\\b(?:true|false|null)\\b' },
    { type: 'punct', re: '[{}()\\[\\]:,]' }
  ],
  python: [
    { type: 'comment', re: '#[^\\n]*' },
    { type: 'string', re: RE_STRING_PY },
    { type: 'number', re: '\\b\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?\\b' },
    { type: 'keyword', re: `\\b(?:${PY_KEYWORDS})\\b` },
    { type: 'literal', re: '\\b(?:True|False|None|self|cls)\\b' },
    { type: 'func', re: '\\b[a-zA-Z_][\\w]*(?=\\s*\\()' },
    { type: 'punct', re: '[{}()\\[\\];,.:]|[-+*/%&|^~=<>@]+' }
  ],
  bash: [
    { type: 'comment', re: '#[^\\n]*' },
    { type: 'string', re: [RE_STR_DOUBLE, RE_STR_SINGLE].join('|') },
    { type: 'number', re: '\\b\\d+\\b' },
    { type: 'keyword', re: `\\b(?:${SH_KEYWORDS})\\b` },
    { type: 'type', re: '\\$\\{[^}]*\\}|\\$[A-Za-z_][\\w]*|%\\w+%' },
    { type: 'punct', re: '[|&;()<>]+|-{1,2}[A-Za-z][\\w-]*' }
  ],
  css: [
    { type: 'comment', re: '\\/\\*[\\s\\S]*?\\*\\/' },
    { type: 'string', re: [RE_STR_DOUBLE, RE_STR_SINGLE].join('|') },
    { type: 'keyword', re: CSS_AT },
    { type: 'attr', re: '[.#][A-Za-z_][\\w-]*(?=[\\s,{:])' },
    { type: 'type', re: '\\b[a-zA-Z-]+(?=:\\s)' },
    { type: 'number', re: '#[0-9a-fA-F]{3,8}\\b|\\b\\d+(?:\\.\\d+)?(?:px|em|rem|%|vh|vw|s|ms|fr|deg|ch)?\\b' },
    { type: 'literal', re: '!important|\\b(?:inherit|initial|unset|auto|none)\\b' },
    { type: 'punct', re: '[{}();:,]' }
  ],
  html: [
    { type: 'comment', re: '<!--[\\s\\S]*?-->|<!\\[CDATA\\[[\\s\\S]*?\\]\\]>' },
    { type: 'tag', re: '<\\/?[A-Za-z][\\w:-]*|\\/?>|<!DOCTYPE[^>]*>' },
    { type: 'string', re: [RE_STR_DOUBLE, RE_STR_SINGLE].join('|') },
    { type: 'attr', re: '\\b[A-Za-z_:][\\w:.-]*(?==)' },
    { type: 'punct', re: '=' }
  ],
  sql: [
    { type: 'comment', re: '--[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/' },
    { type: 'string', re: RE_STR_SQL },
    { type: 'number', re: '\\b\\d+(?:\\.\\d+)?\\b' },
    {
      type: 'keyword',
      re: '\\b(?:SELECT|FROM|WHERE|INSERT|INTO|VALUES|UPDATE|SET|DELETE|CREATE|TABLE|INDEX|VIEW|DROP|ALTER|ADD|JOIN|LEFT|RIGHT|INNER|OUTER|ON|GROUP|BY|ORDER|HAVING|LIMIT|OFFSET|AS|AND|OR|NOT|NULL|IS|IN|EXISTS|BETWEEN|LIKE|DISTINCT|UNION|CASE|WHEN|THEN|ELSE|END|PRIMARY|KEY|FOREIGN|REFERENCES|DEFAULT|CONSTRAINT|IF|BEGIN|COMMIT|ROLLBACK|RETURNING|WITH)\\b'
    },
    { type: 'punct', re: '[(),;*.]|=|<|>|[-+/%]+' }
  ],
  yaml: [
    { type: 'comment', re: '#[^\\n]*' },
    { type: 'attr', re: '(?:^|(?<=\\n))\\s*[A-Za-z_][\\w.-]*(?=\\s*:)' },
    { type: 'string', re: [RE_STR_DOUBLE, RE_STR_SINGLE].join('|') },
    { type: 'number', re: '\\b\\d+(?:\\.\\d+)?\\b' },
    { type: 'literal', re: '\\b(?:true|false|null|yes|no)\\b' },
    { type: 'punct', re: '[-:>|]' }
  ]
}

/** Generic fallback: comments, strings and numbers only. */
const GENERIC: Rule[] = [
  { type: 'comment', re: '\\/\\*[\\s\\S]*?\\*\\/|\\/\\/[^\\n]*|#[^\\n]*' },
  { type: 'string', re: [RE_STR_DOUBLE, RE_STR_SINGLE].join('|') },
  { type: 'number', re: '\\b\\d+(?:\\.\\d+)?\\b' },
  { type: 'keyword', re: `\\b(?:${JS_KEYWORDS})\\b` },
  { type: 'punct', re: '[{}()\\[\\];,.:=|<>+*/%&^~-]+' }
]

const ALIASES: Record<string, string> = {
  js: 'js',
  javascript: 'js',
  jsx: 'js',
  mjs: 'js',
  cjs: 'js',
  ts: 'js',
  tsx: 'js',
  typescript: 'js',
  json: 'json',
  jsonc: 'json',
  py: 'python',
  python: 'python',
  bash: 'bash',
  sh: 'bash',
  shell: 'bash',
  zsh: 'bash',
  ps1: 'bash',
  powershell: 'bash',
  console: 'bash',
  bat: 'bash',
  cmd: 'bash',
  css: 'css',
  scss: 'css',
  less: 'css',
  html: 'html',
  xml: 'html',
  svg: 'html',
  vue: 'html',
  sql: 'sql',
  yml: 'yaml',
  yaml: 'yaml',
  toml: 'yaml',
  diff: '' // handled by the diff renderer, not here
}

const compiled = new Map<string, RegExp>()

function rulesFor(lang: string): { rules: Rule[]; re: RegExp } {
  const key = ALIASES[lang] ?? ''
  const rules = key ? RULES[key] : GENERIC
  const id = key || 'generic'
  let re = compiled.get(id)
  if (!re) {
    re = new RegExp(rules.map((r) => `(${r.re})`).join('|'), 'g')
    compiled.set(id, re)
  }
  return { rules, re }
}

/** Tokenize source code for display. Never throws. */
export function tokenize(code: string, lang: string): CodeToken[] {
  if (code.length > MAX_HIGHLIGHT_CHARS) return [{ type: 'plain', v: code }]
  const { rules, re } = rulesFor((lang || '').toLowerCase())
  const out: CodeToken[] = []
  let last = 0
  re.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(code)) !== null) {
    if (out.length >= MAX_TOKENS) break
    if (m.index > last) out.push({ type: 'plain', v: code.slice(last, m.index) })
    // The matched rule is the group that is defined (groups are non-capturing inside).
    let type: CodeTokenType = 'plain'
    for (let g = 1; g <= rules.length; g++) {
      if (m[g] !== undefined) {
        type = rules[g - 1].type
        break
      }
    }
    out.push({ type, v: m[0] })
    last = m.index + m[0].length
    // Zero-length matches would spin forever; the rules cannot produce them, but a
    // future edit might, so guard anyway.
    if (m[0].length === 0) re.lastIndex++
  }
  if (last < code.length) out.push({ type: 'plain', v: code.slice(last) })
  return out
}

/** Map a file-ish language token to a label shown on the block header. */
export function langLabel(lang: string): string {
  const l = (lang || '').toLowerCase()
  const map: Record<string, string> = {
    js: 'JavaScript',
    javascript: 'JavaScript',
    jsx: 'JSX',
    ts: 'TypeScript',
    tsx: 'TSX',
    typescript: 'TypeScript',
    json: 'JSON',
    py: 'Python',
    python: 'Python',
    sh: 'Shell',
    bash: 'Shell',
    shell: 'Shell',
    zsh: 'Shell',
    powershell: 'PowerShell',
    ps1: 'PowerShell',
    css: 'CSS',
    scss: 'SCSS',
    html: 'HTML',
    xml: 'XML',
    svg: 'SVG',
    sql: 'SQL',
    yml: 'YAML',
    yaml: 'YAML',
    toml: 'TOML',
    diff: 'Diff',
    patch: 'Diff',
    text: 'Text',
    txt: 'Text',
    md: 'Markdown',
    markdown: 'Markdown'
  }
  return map[l] || (l ? l.slice(0, 14) : 'Code')
}

/**
 * Language token for a file path, so the inspector's read-only preview can highlight
 * the same way a chat code block does. Unrecognised extensions fall back to plain text
 * (the tokenizer then produces a single `plain` run) rather than guessing a grammar.
 */
export function langFromPath(path: string): string {
  const name = (path || '').replace(/\\/g, '/').split('/').pop() || ''
  const dot = name.lastIndexOf('.')
  if (dot === -1 || dot === name.length - 1) {
    // Extension-less files people actually keep in repos: give them a real grammar.
    const known: Record<string, string> = {
      dockerfile: 'sh',
      makefile: 'make',
      '.gitignore': 'text',
      '.npmrc': 'text',
      '.editorconfig': 'text'
    }
    return known[name.toLowerCase()] ?? 'text'
  }
  const ext = name.slice(dot + 1).toLowerCase()
  const alias: Record<string, string> = {
    mjs: 'js',
    cjs: 'js',
    mts: 'ts',
    cts: 'ts',
    ps1: 'powershell'
  }
  return alias[ext] || ext
}
