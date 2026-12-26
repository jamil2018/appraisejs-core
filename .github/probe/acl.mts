import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createWindowsPrivateDirectory, isWindowsPrivate } from '../../src/lib/windows/private-storage'
const parent = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'acl-'))
const root = path.join(parent, 'root')
const blob = path.join(parent, 'blob')
await fs.writeFile(blob, 'x')
createWindowsPrivateDirectory(root)
await fs.chmod(root, 0o700)
await fs.mkdir(path.join(root, 'sub'), { recursive: true, mode: 0o700 })
const at = (name: string) => path.join(root, 'sub', name)
await fs.writeFile(at('written'), 'x')
await fs.copyFile(blob, at('copied'))
await fs.copyFile(blob, at('chmodded')); await fs.chmod(at('chmodded'), 0o600)
await fs.copyFile(blob, at('tmp')); await fs.link(at('tmp'), at('linked')); await fs.unlink(at('tmp'))
const shell = path.join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe')
for (const file of [root, at('written'), at('copied'), at('chmodded'), at('linked')])
  console.log('ACL', path.basename(file), isWindowsPrivate(file, file === root ? 'directory' : 'file'), execFileSync(shell, ['-NoProfile', '-Command', `[IO.File]::GetAccessControl('${file}').Sddl`]).toString().trim())
