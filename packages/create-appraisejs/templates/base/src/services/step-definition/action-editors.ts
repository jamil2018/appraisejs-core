import { spawn } from 'node:child_process'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import type { ActionEditor } from '@/types/action-editor'

type InstalledEditor = ActionEditor & { command: string }
/** `root` is where the shared folders start, so tests can look somewhere other than this computer. */
type System = { platform: NodeJS.Platform; env: NodeJS.ProcessEnv; home: string; root: string }
type EditorSpec = {
  id: ActionEditor['id']
  /** The command the editor installs, which is also its name on Linux. */
  bin: string
  /** App folders on macOS, the current name first. */
  apps: string[]
  /** Folder and program names on Windows. */
  windows: { folder: string; program: string }
}

const currentSystem = (): System => ({ platform: process.platform, env: process.env, home: os.homedir(), root: '/' })

// Cursor was renamed Grok Build in November 2026. An updated copy keeps its old app folder on macOS, and the command
// and the Windows program are still called cursor.
const specs: EditorSpec[] = [
  {
    id: 'vscode',
    bin: 'code',
    apps: ['Visual Studio Code.app'],
    windows: { folder: 'Microsoft VS Code', program: 'Code.exe' },
  },
  {
    id: 'cursor',
    bin: 'cursor',
    apps: ['Grok Build.app', 'Cursor.app'],
    windows: { folder: 'cursor', program: 'Cursor.exe' },
  },
]

function searchPath({ env, platform }: System) {
  const value = env.PATH ?? env.Path ?? ''
  return value.split(platform === 'win32' ? ';' : ':').filter(folder => path.isAbsolute(folder))
}

function macCandidates(spec: EditorSpec, { home, root }: System) {
  return spec.apps.flatMap(app =>
    [root, home].map(folder => path.join(folder, 'Applications', app, 'Contents', 'Resources', 'app', 'bin', spec.bin)),
  )
}

function windowsCandidates(spec: EditorSpec, system: System) {
  const { env } = system
  const programs = [env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs'), env.ProgramFiles]
  return [
    ...programs.flatMap(root => (root ? [path.join(root, spec.windows.folder, spec.windows.program)] : [])),
    // A copy installed somewhere else puts its bin folder on the PATH, with the program next to or above it.
    ...searchPath(system)
      .filter(folder => existsSync(path.join(folder, `${spec.bin}.cmd`)))
      .flatMap(folder => ['..', '../../..'].map(up => path.join(folder, up, spec.windows.program))),
  ]
}

/** An AppImage has no fixed place, but it is usually added to the app menu through a desktop entry. */
function desktopEntryCommand(spec: EditorSpec, { env, home, root }: System) {
  const shared = ['usr/local/share', 'usr/share'].map(folder => path.join(root, folder))
  return [env.XDG_DATA_HOME ?? path.join(home, '.local', 'share'), ...shared].flatMap(folder => {
    const file = path.join(folder, 'applications', `${spec.bin}.desktop`)
    if (!existsSync(file)) return []
    const command = /^Exec=(?:"([^"]+)"|(\S+))/m.exec(readFileSync(file, 'utf8'))
    const program = command?.[1] ?? command?.[2]
    return program && path.isAbsolute(program) ? [program] : []
  })
}

function linuxCandidates(spec: EditorSpec, system: System) {
  const { root } = system
  const installed = [`usr/share/${spec.bin}/bin/${spec.bin}`, `snap/bin/${spec.bin}`]
  return [...installed.map(file => path.join(root, file)), ...desktopEntryCommand(spec, system)]
}

/** Cursor also installs a command called code, so a command found by name has to be checked. */
function belongsTo(spec: EditorSpec, command: string) {
  if (spec.id !== 'vscode') return true
  return !/cursor|grok build/i.test(realpathSync(command))
}

function candidates(spec: EditorSpec, system: System) {
  if (system.platform === 'win32') return windowsCandidates(spec, system)
  const named = searchPath(system).map(folder => path.join(folder, spec.bin))
  return [...named, ...(system.platform === 'darwin' ? macCandidates(spec, system) : linuxCandidates(spec, system))]
}

/** The name people see on the app they have. */
function editorName(spec: EditorSpec, command: string) {
  if (spec.id === 'vscode') return 'VS Code'
  const real = realpathSync(command)
  if (real.includes('Cursor.app')) return 'Cursor'
  const folder = path.dirname(real)
  return ['grok-build', 'resources/app/bin/grok-build', 'bin/grok-build'].some(name =>
    existsSync(path.join(folder, name)),
  )
    ? 'Grok Build'
    : 'Cursor'
}

/** Finds VS Code and Cursor on the computer AppraiseJS runs on. */
export function findActionEditors(system = currentSystem()): InstalledEditor[] {
  return specs.flatMap(spec => {
    const command = candidates(spec, system).find(item => existsSync(item) && belongsTo(spec, item))
    return command ? [{ id: spec.id, name: editorName(spec, command), command }] : []
  })
}

// The editor passes its environment on to its terminals and extensions, so AppraiseJS keeps its own settings out of it.
const sharedVariables =
  /^(PATH|HOME|USER|LOGNAME|SHELL|LANG|LC_.*|TMPDIR|TEMP|TMP|DISPLAY|WAYLAND_DISPLAY|XAUTHORITY|XDG_.*|DBUS_SESSION_BUS_ADDRESS|DESKTOP_SESSION|SYSTEMROOT|SYSTEMDRIVE|WINDIR|COMSPEC|PATHEXT|APPDATA|LOCALAPPDATA|USERPROFILE|USERNAME|USERDOMAIN|HOMEDRIVE|HOMEPATH|PROGRAMFILES.*|PROGRAMDATA|PROGRAMW6432|COMMONPROGRAMFILES.*|ALLUSERSPROFILE|PUBLIC)$/i

function editorEnvironment() {
  const shared = Object.entries(process.env).filter(([name]) => sharedVariables.test(name))
  return Object.fromEntries(shared) as NodeJS.ProcessEnv
}

/** Opens a folder with one of its files showing. The editor's own command ends quickly once the window is open. */
export function openInEditor(editor: InstalledEditor, folder: string, file: string, waitMs = 5_000): Promise<boolean> {
  return new Promise(resolve => {
    const child = spawn(editor.command, [folder, '--goto', file], {
      cwd: folder,
      detached: true,
      env: editorEnvironment(),
      stdio: 'ignore',
    })
    // On Windows this is the editor itself, which keeps running.
    const timer = setTimeout(() => finish(true), waitMs)
    const finish = (opened: boolean) => {
      clearTimeout(timer)
      resolve(opened)
    }
    child.once('error', () => finish(false))
    child.once('exit', code => finish(code === 0))
    child.unref()
  })
}
