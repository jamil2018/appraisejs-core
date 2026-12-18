import ZipStream, { type ZipStreamOptions } from 'zip-stream'

export type ZipFile = { name: string; bytes: Buffer; date?: Date }

// Both exports already have the authorized bytes. Use the same ZIP encoder
// without a filesystem walker. zip-stream requires one active entry at a time.
export function zipBuffer(files: readonly ZipFile[], options: ZipStreamOptions): Promise<Buffer> {
  const stream = new ZipStream(options)
  const chunks: Buffer[] = []
  return new Promise((resolve, reject) => {
    stream.on('data', (chunk: Buffer) => chunks.push(chunk))
    stream.once('end', () => resolve(Buffer.concat(chunks)))
    stream.once('error', reject)
    stream.once('warning', reject)
    let index = 0
    function next(error?: Error | null) {
      if (error) return reject(error)
      const file = files[index++]
      if (!file) return stream.finalize()
      stream.entry(file.bytes, { name: file.name, date: file.date, mode: 0o644 }, next)
    }
    next()
  })
}
