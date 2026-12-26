import { hashClaudeExecutable } from './src/services/provider-connection/claude-executable-digest'
import { profileDirectory } from './src/services/provider-connection/claude-code-cli'
import { resolveWindowsClaudeCodeCli } from './src/services/provider-connection/claude-code-cli-windows'
const t = Date.now(),
  log = (...a: unknown[]) => console.log(Date.now() - t, ...a)
log('hash', (await hashClaudeExecutable(process.env.APPRAISE_CLAUDE_CODE_EXECUTABLE!, 512 * 1024 * 1024)).digest)
log('profile', await profileDirectory())
const cli = await resolveWindowsClaudeCodeCli()
log('cli', cli)
if (cli) {
  log('status', await cli.run('status'))
  log('second resolve', Boolean(await resolveWindowsClaudeCodeCli()))
}
process.exit(0)
