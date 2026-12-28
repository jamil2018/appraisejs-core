import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import path from 'node:path'

const marker = '.appraisejs/launcher.id'
const recovery =
  'Check the original folder and Node installation. Run npm run launcher -- install in the original project to repair the shortcut.'
const shell = value => "'" + value.replaceAll("'", "'\\''") + "'"
// PowerShell also recognizes typographic quotes as string delimiters.
const ps = value => "'" + value.replace(/['\u2018-\u201b]/gu, quote => quote + quote) + "'"

// Check the installation marker outside the project before running any of its code.
export function macScript(root, node, id, workspace) {
  const command = `cd ${shell(root)} && [ "$(cat ${marker})" = ${shell(id)} ] && exec ${shell(node)} scripts/launcher.mjs open ${workspace}`
  return `try
  do shell script ${JSON.stringify(command)}
on error reason
  display alert "AppraiseJS could not open" message (reason & return & "${recovery}") as critical
end try`
}

export function windowsCommand(root, node, id, workspace) {
  return `$ErrorActionPreference='Stop'; try {
    Set-Location -LiteralPath ${ps(root)}
    if ([IO.File]::ReadAllText((Join-Path $PWD '${marker}')) -cne ${ps(id)}) { throw 'Project moved or replaced.' }
    & ${ps(node)} scripts/launcher.mjs open ${workspace} 2>&1
    if ($LASTEXITCODE) { throw 'Startup failed.' }
  } catch {
    (New-Object -ComObject WScript.Shell).Popup(($_.Exception.Message + ' ${recovery}'),0,'AppraiseJS',16)
  }`
}

export function powershell(source) {
  const exe = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe')
  return execFileSync(exe, ['-NoProfile', '-NonInteractive', '-Command', source], {
    encoding: 'utf8',
    windowsHide: true,
  })
}

export function shortcut(action, root, workspace) {
  const mac = process.platform === 'darwin'
  if (!mac && process.platform !== 'win32')
    throw new Error('Shortcuts support macOS and Windows. Use npm run launcher -- open here.')
  if (!existsSync(marker) && action === 'install') writeFileSync(marker, randomUUID(), { flag: 'wx' })
  const id = readFileSync(marker, 'utf8')
  if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error('Invalid launcher.id. Check the original installation.')
  const name = `AppraiseJS - ${path.basename(root)} (${id.slice(0, 8)})`
  const update = mac ? updateMac : updateWindows
  update(action, name, root, id, workspace)
  console.log(`${action === 'remove' ? 'Removed' : 'Installed'} ${name} in ${mac ? '~/Applications' : 'Start menu'}.`)
}

function updateMac(action, name, root, id, workspace) {
  const dir = path.join(homedir(), 'Applications')
  const app = path.join(dir, name + '.app')
  if (existsSync(app) && !execFileSync('/usr/bin/osadecompile', [app], { encoding: 'utf8' }).includes(id))
    throw new Error('Unrecognized shortcut.')
  if (action === 'remove') rmSync(app, { recursive: true, force: true })
  else {
    mkdirSync(dir, { recursive: true })
    execFileSync('/usr/bin/osacompile', ['-o', app, '-e', macScript(root, process.execPath, id, workspace)])
  }
}

function updateWindows(action, name, root, id, workspace) {
  const command = windowsCommand(root, process.execPath, id, workspace)
  const args =
    '-NoProfile -NonInteractive -WindowStyle Hidden -EncodedCommand ' +
    Buffer.from(command, 'utf16le').toString('base64')
  powershell(`$ErrorActionPreference='Stop'
      $shell=New-Object -ComObject WScript.Shell
      $file=Join-Path ($shell.SpecialFolders.Item('Programs')) ${ps(name + '.lnk')}
      $link=$shell.CreateShortcut($file)
      if ((Test-Path -LiteralPath $file) -and $link.Description -ne '${id}') { throw 'Unrecognized shortcut.' }
      ${
        action === 'remove'
          ? 'Remove-Item -LiteralPath $file'
          : `
      $link.TargetPath=Join-Path $PSHOME 'powershell.exe'
      $link.Arguments='${args}'
      $link.Description='${id}'
      $link.Save()
      if ($shell.CreateShortcut($file).Arguments -cne '${args}') { throw 'Shortcut arguments were truncated.' }`
      }`)
}
