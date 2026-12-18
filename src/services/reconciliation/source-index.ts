import { posix } from 'node:path'
import { parse } from '@babel/parser'

type AstNode = {
  type: string
  loc?: { start: { line: number }; end: { line: number } }
  [key: string]: unknown
}

export type SourceIndex = {
  imports: string[]
  anchors: string[]
  symbols: { name: string; start: number; end: number }[]
  partial: boolean
}

const sourceExtension = /\.[cm]?[jt]sx?$/i
const routeKeys = new Set(['href', 'path', 'pathname', 'route', 'url', 'to'])
const testIdKeys = new Set(['data-testid', 'testId', 'testID'])

function node(value: unknown): AstNode | undefined {
  if (value && typeof value === 'object' && typeof (value as AstNode).type === 'string') return value as AstNode
}

function nameOf(value: unknown): string | undefined {
  let current = node(value)
  while (current) {
    if (current.type === 'Identifier' || current.type === 'JSXIdentifier') return current.name as string
    if (current.type === 'StringLiteral') return current.value as string
    current = current.type === 'JSXMemberExpression' ? node(current.property) : undefined
  }
}

function literal(value: unknown): string | undefined {
  const current = node(value)
  if (!current) return
  if (current.type === 'StringLiteral') return current.value as string
  if (current.type === 'JSXExpressionContainer') return literal(current.expression)
  if (current.type === 'TemplateLiteral' && (current.expressions as unknown[]).length === 0)
    return ((current.quasis as AstNode[])[0]?.value as { cooked?: string } | undefined)?.cooked
}

function collectChildren(current: AstNode) {
  return Object.entries(current)
    .filter(([key]) => !['loc', 'start', 'end', 'errors', 'extra'].includes(key))
    .flatMap(([, value]) => (Array.isArray(value) ? value : [value]))
    .map(node)
    .filter((child): child is AstNode => !!child)
}

const staticImports = new Set(['ImportDeclaration', 'ExportNamedDeclaration', 'ExportAllDeclaration'])
function importsModule(callee: AstNode | undefined) {
  return callee?.type === 'Import' || (callee?.type === 'Identifier' && callee.name === 'require')
}
function visitImport(current: AstNode, addImport: (value: unknown, dynamic?: boolean) => void) {
  if (staticImports.has(current.type) && current.source) addImport(current.source)
  if (current.type === 'ImportExpression') addImport(current.source, true)
  if (current.type === 'TSImportType') addImport(current.argument)
  if (current.type !== 'CallExpression') return
  const callee = node(current.callee)
  if (importsModule(callee)) addImport((current.arguments as unknown[])[0], true)
}

function visitSymbol(current: AstNode, addSymbol: (value: unknown, declaration: AstNode) => void) {
  switch (current.type) {
    case 'FunctionDeclaration':
    case 'ClassDeclaration':
    case 'TSDeclareFunction':
    case 'VariableDeclarator':
      addSymbol(current.id, current)
      break
    case 'ObjectMethod':
    case 'ClassMethod':
    case 'ClassPrivateMethod':
      addSymbol(current.key, current)
  }
}

const anchorKeys = new Set([...routeKeys, ...testIdKeys])
function propertyAnchor(current: AstNode) {
  const key = nameOf(current.type === 'JSXAttribute' ? current.name : current.key)
  if (key && anchorKeys.has(key)) return literal(current.value)
}

function visitAnchor(current: AstNode, addAnchor: (value: string | undefined) => void) {
  if (current.type === 'CallExpression') {
    const callee = node(current.callee)
    if (callee?.type === 'Identifier' && /^(?:getByTestId|queryByTestId|findByTestId)$/.test(callee.name as string))
      addAnchor(literal((current.arguments as unknown[])[0]))
  }
  if (current.type === 'JSXAttribute' || current.type === 'ObjectProperty') addAnchor(propertyAnchor(current))
  if (current.type === 'JSXIdentifier') addAnchor(current.name as string)
  if (current.type === 'ExportSpecifier') addAnchor(nameOf(current.exported))
}

/** Analyze supplied text only; parsing never loads or executes imports. */
export function indexSource(path: string, text: string): SourceIndex {
  const imports = new Set<string>()
  const anchors = new Set<string>()
  const symbols: SourceIndex['symbols'] = []
  const result = (): SourceIndex => ({
    imports: [...imports],
    anchors: [...anchors],
    symbols,
    partial,
  })
  let partial = !sourceExtension.test(path)
  if (partial) return result()
  if (text.length > 1_000_000) return { imports: [], anchors: [], symbols: [], partial: true }

  let ast: AstNode
  try {
    ast = parse(text, {
      sourceType: 'unambiguous',
      errorRecovery: true,
      plugins: [
        ...(/\.[cm]?tsx?$/i.test(path) ? (['typescript'] as const) : []),
        ...(/(?:x|[cm]?js)$/i.test(path) ? (['jsx'] as const) : []),
      ],
    }) as unknown as AstNode
    if ((ast.errors as unknown[]).length) partial = true
  } catch {
    return { imports: [], anchors: [], symbols: [], partial: true }
  }

  const addAnchor = (value: string | undefined) => {
    if (value && value.length <= 160 && /^[\p{L}\p{N}_$./:@#-]+$/u.test(value)) anchors.add(value)
  }
  const addImport = (value: unknown, dynamic = false) => {
    const specifier = literal(value)
    if (specifier) imports.add(specifier)
    else if (dynamic) partial = true
  }
  const addSymbol = (value: unknown, declaration: AstNode) => {
    const name = nameOf(value)
    if (!name || !declaration.loc) return
    symbols.push({ name, start: declaration.loc.start.line, end: declaration.loc.end.line })
    addAnchor(name)
  }

  const pending: AstNode[] = [ast]
  let visited = 0
  while (pending.length) {
    if (++visited > 100_000) {
      partial = true
      break
    }
    const current = pending.pop()!
    visitImport(current, addImport)
    visitSymbol(current, addSymbol)
    visitAnchor(current, addAnchor)
    const children = collectChildren(current)
    for (let index = children.length - 1; index >= 0; index--) pending.push(children[index])
  }
  return result()
}

type SourceConfig = { baseUrl?: string; paths?: Record<string, string[]> }
const configCache = new WeakMap<Set<string>, Map<string, SourceConfig>>()

function compilerPaths(compiler: SourceConfig | undefined): SourceConfig {
  const options: SourceConfig = {}
  if (!compiler || typeof compiler !== 'object') return options
  if (typeof compiler.baseUrl === 'string' && !compiler.baseUrl.includes('\0')) options.baseUrl = compiler.baseUrl
  if (compiler.paths && typeof compiler.paths === 'object' && !Array.isArray(compiler.paths))
    options.paths = compiler.paths
  return options
}

function readConfigOptions(config: string): SourceConfig {
  try {
    // A small JSONC pass supports comments and trailing commas in tsconfig files.
    const uncommented = config.replace(/("(?:\\.|[^"\\])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\/)/g, token =>
      token.startsWith('"') ? token : '',
    )
    const parsed = JSON.parse(uncommented.replace(/,\s*([}\]])/g, '$1')) as {
      compilerOptions?: { baseUrl?: string; paths?: Record<string, string[]> }
    }
    return compilerPaths(parsed?.compilerOptions)
  } catch {
    /* Invalid configuration means no aliases. */
  }
  return {}
}

function parseConfig(config: string | undefined, files: Set<string>): SourceConfig {
  if (!config || typeof config !== 'string' || config.length > 1_000_000) return {}
  let byText = configCache.get(files)
  if (!byText) {
    byText = new Map()
    configCache.set(files, byText)
  }
  const cached = byText.get(config)
  if (cached) return cached
  const options = readConfigOptions(config)
  byText.set(config, options)
  return options
}

const extensions = ['', '.ts', '.tsx', '.js', '.jsx', '.mts', '.cts', '.mjs', '.cjs', '.json']

function aliasMatches(specifier: string, alias: string) {
  const wildcard = alias.indexOf('*')
  if (wildcard < 0) return specifier === alias ? '' : undefined
  if (!specifier.startsWith(alias.slice(0, wildcard)) || !specifier.endsWith(alias.slice(wildcard + 1))) return
  return specifier.slice(wildcard, specifier.length - (alias.length - wildcard - 1))
}

function aliasPaths(specifier: string, options: SourceConfig, configDir: string) {
  const candidates: string[] = []
  for (const [alias, targets] of Object.entries(options.paths ?? {})) {
    const matches = aliasMatches(specifier, alias)
    if (matches === undefined || !Array.isArray(targets)) continue
    for (const target of targets) {
      if (typeof target !== 'string' || target.includes('\0')) continue
      candidates.push(posix.join(configDir, options.baseUrl ?? '.', target.replace('*', matches)))
    }
  }
  return candidates
}

function candidatePaths(from: string, specifier: string, options: SourceConfig, configDir: string) {
  if (specifier.startsWith('.')) return [posix.join(posix.dirname(from), specifier)]
  const candidates = aliasPaths(specifier, options, configDir)
  if (specifier.startsWith('@/')) candidates.push(posix.join(configDir, 'src', specifier.slice(2)))
  if (options.baseUrl) candidates.push(posix.join(configDir, options.baseUrl, specifier))
  return candidates
}

function resolveCandidate(candidate: string, files: Set<string>) {
  const normalized = posix.normalize(candidate)
  if (normalized === '..' || normalized.startsWith('../')) return
  const variants = sourceExtension.test(normalized)
    ? [normalized, normalized.replace(/\.[cm]?jsx?$/i, extension => (extension.endsWith('x') ? '.tsx' : '.ts'))]
    : [normalized]
  for (const base of variants)
    for (const extension of extensions) {
      const direct = `${base}${extension}`
      if (files.has(direct)) return direct
      const index = `${base}/index${extension}`
      if (files.has(index)) return index
    }
}

/** Resolve against an explicit file inventory, without filesystem access. */
export function resolveSource(
  from: string,
  specifier: string,
  files: Set<string>,
  config?: string,
  configDir = '.',
): string | undefined {
  if (
    !specifier ||
    specifier.length > 512 ||
    from.length > 512 ||
    specifier.includes('\0') ||
    specifier.startsWith('/') ||
    specifier.startsWith('#')
  )
    return
  for (const candidate of candidatePaths(from, specifier, parseConfig(config, files), configDir)) {
    const found = resolveCandidate(candidate, files)
    if (found) return found
  }
}
