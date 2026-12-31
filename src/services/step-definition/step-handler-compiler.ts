import path from 'node:path'
import ts from 'typescript'

const options: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ES2022,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  strict: true,
  // Existing handlers can omit parameter annotations. Check their declared types when present.
  noImplicitAny: false,
  isolatedModules: true,
  skipLibCheck: true,
  types: [],
}

// Resolve only the installed platform declarations before introducing the draft.
// The per-draft compiler below sees an in-memory workspace, never the project.
// Reuse parsed declarations between checks. Never cache a draft or its generated contract.
const libraries = new Map<boolean | 'selenium', Map<string, ts.SourceFile>>()
function fileKey(name: string) {
  const absolute = path.resolve(name)
  return ts.sys.useCaseSensitiveFileNames ? absolute : absolute.toLowerCase()
}
function declarations(browser: boolean | 'selenium') {
  const existing = libraries.get(browser)
  if (existing) return existing
  const platform = ts.createProgram([ts.getDefaultLibFilePath(options)], {
    ...options,
    types: browser === 'selenium' ? ['node', 'selenium-webdriver'] : browser ? ['node', '@playwright/test'] : ['node'],
  })
  const files = new Map<string, ts.SourceFile>()
  for (const file of platform.getSourceFiles()) {
    if (file.isDeclarationFile) files.set(fileKey(file.fileName), file)
  }
  libraries.set(browser, files)
  return files
}

export function checkHandlerTypes(source: string, contract: string, browser: boolean | 'selenium') {
  const files = new Map(declarations(browser))
  const handler = ts.createSourceFile(path.resolve('handler.ts'), source, ts.ScriptTarget.ES2022)
  const generated = ts.createSourceFile(path.resolve('contract.ts'), contract, ts.ScriptTarget.ES2022)
  files.set(fileKey(handler.fileName), handler)
  files.set(fileKey(generated.fileName), generated)
  const host: ts.CompilerHost = {
    getCurrentDirectory: () => process.cwd(),
    getCanonicalFileName: fileKey,
    useCaseSensitiveFileNames: () => ts.sys.useCaseSensitiveFileNames,
    getNewLine: () => '\n',
    getDefaultLibFileName: () => ts.getDefaultLibFilePath(options),
    fileExists: name => files.has(fileKey(name)),
    readFile: name => files.get(fileKey(name))?.text,
    getSourceFile: name => files.get(fileKey(name)),
    writeFile: () => {},
  }
  const program = ts.createProgram(
    Array.from(files.values(), file => file.fileName),
    { ...options, noEmit: true, noLib: true },
    host,
  )
  return [
    ...program.getSyntacticDiagnostics(generated),
    ...program.getSemanticDiagnostics(generated),
    ...program.getSemanticDiagnostics(handler),
  ]
    .filter(d => d.category === ts.DiagnosticCategory.Error)
    .map(d => {
      const line = d.file && d.start !== undefined ? d.file.getLineAndCharacterOfPosition(d.start).line + 1 : null
      const message = ts.flattenDiagnosticMessageText(d.messageText, '\n')
      if (d.file === generated) return `Generated contract: ${message}`
      return line ? `Line ${line}: ${message}` : message
    })
}
