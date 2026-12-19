import { DatabaseSync } from 'node:sqlite'
import { constants, copyFileSync, mkdtempSync, rmSync, writeFileSync, readFileSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes, createHash } from 'node:crypto'
import { strict as assert } from 'node:assert'

function median(fn, n = 11) {
  const times = []
  for (let i = 0; i <= n; i++) {
    const start = performance.now()
    fn()
    if (i) times.push(performance.now() - start)
  }
  return +times.sort((a, b) => a - b)[Math.floor(n / 2)].toFixed(3)
}

// Isolate lookup and maintenance costs from Prisma and relation loading.
const db = new DatabaseSync(':memory:')
try {
  for (const width of [1, 10, 50]) {
    db.exec('CREATE TABLE links(id INTEGER PRIMARY KEY,parent TEXT,payload TEXT)')
    const seed = db.prepare('INSERT INTO links(parent,payload) VALUES (?,?)')
    function write() {
      db.exec('BEGIN')
      for (let i = 0; i < 10000; i++) seed.run('id-' + Math.floor(i / width), 'data')
      db.exec('COMMIT')
    }
    write()
    const read = db.prepare("SELECT * FROM links WHERE parent='id-100'")
    const result = () => {
      const plan = db.prepare("EXPLAIN QUERY PLAN SELECT * FROM links WHERE parent='id-100'").get().detail
      const ms = median(() => {
        for (let i = 0; i < 100; i++) read.all()
      })
      const insertMs = median(() => {
        db.exec('DELETE FROM links')
        write()
      }, 5)
      assert.equal(read.all().length, width)
      return { plan, ms, insertMs }
    }
    const before = result()
    db.exec('CREATE INDEX parent_idx ON links(parent)')
    console.log({ width, before, after: result() })
    db.exec('DROP TABLE links')
  }
} finally {
  db.close()
}
const root = mkdtempSync(join(tmpdir(), 'appraise-copy-'))
try {
  const src = join(root, 'src'),
    dest = join(root, 'dest')
  for (const size of [4096, 1048576, 8388608]) {
    const bytes = randomBytes(size)
    writeFileSync(src, bytes)
    const copy = flags =>
      median(() => {
        copyFileSync(src, dest, constants.COPYFILE_EXCL | flags)
        unlinkSync(dest)
      })
    const normal = copy(0),
      clone = copy(constants.COPYFILE_FICLONE)
    const verify = median(() => createHash('sha256').update(readFileSync(src)).digest())
    copyFileSync(src, dest, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
    assert.deepEqual(readFileSync(dest), bytes)
    writeFileSync(dest, 'changed')
    assert.deepEqual(readFileSync(src), bytes)
    unlinkSync(dest)
    console.log({ size, normal, clone, verify })
  }
} finally {
  rmSync(root, { recursive: true, force: true })
}
