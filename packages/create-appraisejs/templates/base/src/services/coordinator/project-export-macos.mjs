import { fstatSync, realpathSync, statSync } from 'node:fs'
import { destination, isOutputName, publishSingle } from './project-export-io.mjs'

// Only this helper has the reviewed folder as its working directory. Relative
// names stay anchored there throughout the operation, including rename/link.
function matchesPinnedDirectory(directory) {
  const pinned = fstatSync(4, { bigint: true })
  const cwd = statSync('.', { bigint: true })
  return pinned.isDirectory() && pinned.dev === cwd.dev && pinned.ino === cwd.ino && realpathSync('.') === directory
}

process.once('message', async ({ directory, name, write }) => {
  if (!matchesPinnedDirectory(directory) || !isOutputName(name)) throw new Error('Destination changed or unavailable')
  const result = write ? await publishSingle(name, write.source, write.before) : await destination(name)
  process.send(result)
})
