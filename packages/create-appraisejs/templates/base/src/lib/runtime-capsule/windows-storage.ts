import path from 'node:path'
import { execa } from 'execa'

// Keep paths out of executable arguments. Only create the new per-run directory, never
// rewrite ACLs on existing data. Child files inherit the protected owner-only rule.
const permissionCheck = String.raw`
$ErrorActionPreference = 'Stop'
$data = ConvertFrom-Json -InputObject ([Console]::In.ReadToEnd())
$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
if ($data.create) {
  $acl = [System.Security.AccessControl.DirectorySecurity]::new()
  $acl.SetOwner($user)
  $acl.SetAccessRuleProtection($true, $false)
  $rule = [System.Security.AccessControl.FileSystemAccessRule]::new($user, 'FullControl', 'ContainerInherit, ObjectInherit', 'None', 'Allow')
  $acl.AddAccessRule($rule)
  [void][System.IO.Directory]::CreateDirectory($data.root, $acl)
}
foreach ($name in @($data.root) + @($data.files)) {
  $item = Get-Item -Force -LiteralPath $name
  if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unexpected link' }
  $access = $item.GetAccessControl()
  $sid = [System.Security.Principal.SecurityIdentifier]
  $rules = $access.GetAccessRules($true, $true, $sid)
  if ($access.GetOwner($sid) -ne $user -or $rules.Count -ne 1 -or
      $rules[0].IdentityReference -ne $user -or $rules[0].AccessControlType -ne 'Allow' -or
      $rules[0].FileSystemRights -ne 'FullControl') { throw 'Unexpected permissions' }
  if ($name -eq $data.root -and (!$access.AreAccessRulesProtected -or
      [int]$rules[0].InheritanceFlags -ne 3 -or [int]$rules[0].PropagationFlags -ne 0)) { throw 'Unexpected inheritance' }
}
[Console]::Write('verified')
`

export async function checkWindowsCapsuleAccess(root: string, files?: string[]) {
  const system = process.env.SystemRoot
  if (process.platform !== 'win32' || !system || !path.isAbsolute(system)) throw new Error('Windows ACLs unavailable.')
  const shell = path.join(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const result = await execa(shell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', permissionCheck], {
    cwd: system,
    extendEnv: false,
    env: { SystemRoot: system, WINDIR: system },
    windowsHide: true,
    input: JSON.stringify({ root, files: files ?? [], create: !files }).replace(
      /[^\x20-\x7e]/g,
      c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'),
    ),
    timeout: 15000,
    reject: false,
  })
  if (result.exitCode !== 0 || result.stdout !== 'verified') throw new Error('Private Windows capsule ACL required.')
}
