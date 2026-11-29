import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { cp, lstat, realpath } from 'node:fs/promises'
import { platform } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)
const installedBundle = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app'
const executablePath = 'Contents/MacOS/codex'
// Apple Developer ID Application, OpenAI's team, and the bundled Codex signing identifier.
const signingRequirement = [
  'anchor apple generic',
  'identifier "codex"',
  'certificate 1[field.1.2.840.113635.100.6.2.6] exists',
  'certificate leaf[field.1.2.840.113635.100.6.1.13] exists',
  'certificate leaf[subject.OU] = "2DC432GLL2"',
].join(' and ')

export const managedCodexExecArgs = [
  'exec',
  '--ignore-rules',
  '--ephemeral',
  '--skip-git-repo-check',
  '--json',
  '--color',
  'never',
  '--sandbox',
  'read-only',
] as const
const requiredOptions = [...managedCodexExecArgs.filter(arg => arg.startsWith('--')), '--output-schema']

/** Stage the complete signed bundle before introducing a prompt or credential. */
export async function stageManagedCodexExecutable(root: string): Promise<string> {
  if (platform() !== 'darwin' || (await realpath(installedBundle)) !== installedBundle) {
    throw new Error('The bundled macOS Codex CLI is unavailable.')
  }
  const source = path.join(installedBundle, executablePath)
  const metadata = await lstat(source)
  if (!metadata.isFile() || !(metadata.mode & 0o100) || (metadata.mode & 0o022) !== 0) {
    throw new Error('The installed Codex executable is unusable.')
  }

  const bundle = path.join(root, 'CodexCLI.app')
  await cp(installedBundle, bundle, {
    recursive: true,
    force: false,
    errorOnExist: true,
    mode: constants.COPYFILE_FICLONE,
  })
  const executable = path.join(bundle, executablePath)
  if ((await realpath(executable)) !== executable) throw new Error('The staged Codex executable is not canonical.')

  const options = {
    cwd: root,
    env: { HOME: root, CODEX_HOME: root, TMPDIR: root, LANG: 'C.UTF-8', NODE_ENV: 'production' as const },
    encoding: 'utf8' as const,
    timeout: 10_000,
    killSignal: 'SIGKILL' as const,
    maxBuffer: 64 * 1024,
  }
  await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle], options)
  await run('/usr/bin/codesign', ['--verify', '--strict', `-R=${signingRequirement}`, bundle, executable], options)
  const { stdout } = await run(executable, ['exec', '--help'], options)
  const advertisedOptions = new Set(
    stdout.split('\n').flatMap(line => /^\s+(?:-\w,\s+)?(--[\w-]+)\b/.exec(line)?.[1] ?? []),
  )
  if (requiredOptions.some(option => !advertisedOptions.has(option))) {
    throw new Error('The verified Codex CLI does not support the required exec options.')
  }
  return executable
}
