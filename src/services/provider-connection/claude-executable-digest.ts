import { lstat } from 'node:fs/promises'
import { Worker } from 'node:worker_threads'

// Keep the fixed worker inside the server bundle. No path or other runtime
// data is interpolated into its source. Each check gets a fresh file handle.
const source = `
import { parentPort, workerData } from 'node:worker_threads'
import { constants, openSync, closeSync, readSync, fstatSync } from 'node:fs'
import { createHash } from 'node:crypto'
const fd = openSync(workerData.file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
try {
  const before = fstatSync(fd, { bigint: true })
  if (!before.isFile() || before.size <= 0n || before.size > workerData.limit) throw Error()
  const hash = createHash('sha256')
  const buffer = Buffer.allocUnsafe(1024 * 1024)
  let total = 0
  for (;;) {
    const n = readSync(fd, buffer)
    if (!n) break
    total += n
    if (total > before.size) throw Error()
    hash.update(buffer.subarray(0, n))
  }
  const after = fstatSync(fd, { bigint: true })
  if (BigInt(total) !== before.size || after.ctimeNs !== before.ctimeNs || after.size !== before.size) throw Error()
  parentPort.postMessage({ digest: hash.digest('hex'), dev: before.dev, ino: before.ino, ctimeNs: before.ctimeNs })
} finally {
  closeSync(fd)
}
`
const entry = new URL('data:text/javascript;base64,' + Buffer.from(source).toString('base64'))

type Proof = { digest: string; dev: bigint; ino: bigint; ctimeNs: bigint }

export async function hashClaudeExecutable(file: string, limit: number) {
  return new Promise<Proof>((resolve, reject) => {
    const worker = new Worker(entry, { env: {}, execArgv: [], workerData: { file, limit } })
    let proof: Proof | undefined
    const fail = () => reject(new Error('Claude Code executable verification failed.'))
    worker.once('message', value => {
      proof = value
    })
    worker.once('error', fail)
    worker.once('exit', code => {
      if (code === 0 && proof && /^[a-f0-9]{64}$/.test(proof.digest)) resolve(proof)
      else fail()
    })
  })
}

export async function checkClaudeExecutable(file: string, proof: Proof) {
  const current = await lstat(file, { bigint: true })
  if (!current.isFile() || current.dev !== proof.dev || current.ino !== proof.ino || current.ctimeNs !== proof.ctimeNs)
    throw new Error('Claude Code executable changed before dispatch.')
  return proof.digest
}
