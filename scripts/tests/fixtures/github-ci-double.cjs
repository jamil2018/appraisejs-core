// Disposable REST double. Only the test harness can start or use this listener.
const { createServer } = process.getBuiltinModule('node:http')
const { createHash } = process.getBuiltinModule('node:crypto')
const { execFileSync } = process.getBuiltinModule('node:child_process')

const [checkout, port, transport] = process.argv.slice(2)
const git = (...args) => execFileSync('git', args, { cwd: checkout, encoding: 'utf8' }).trim()
const base = git('rev-parse', 'HEAD')
const baseBranch = git('branch', '--show-current')
const baseTree = git('rev-parse', 'HEAD^{tree}')
const sha = (object, value) => {
  const encoded = typeof value === 'string' ? value : JSON.stringify(value)
  return createHash('sha1')
    .update(object + ' ' + Buffer.byteLength(encoded) + '\0')
    .update(encoded)
    .digest('hex')
}
const original = git('ls-tree', '-rt', base)
  .split('\n')
  .map(line => {
    const [, mode, type, sha, path] = /^([0-9]+) (\w+) ([a-f0-9]+)\t(.+)$/.exec(line)
    return { mode, type, sha, path }
  })
const trees = new Map([[baseTree, original]])
const commits = new Map([[base, { sha: base, tree: { sha: baseTree }, parents: [], message: 'Fixture base' }]])
const refs = new Map([[baseBranch, base]])
const drafts = []
const writes = []
const repository = { id: 418, full_name: 'fixture-org/receipt' }
let mode = 'normal'
let hideDraft = false
const raceBarriers = { branch: [], draft: [] }
const movedBase = sha('fixture-base-move', base)

function moveBase() {
  commits.set(movedBase, {
    sha: movedBase,
    tree: { sha: baseTree },
    parents: [{ sha: base }],
    message: 'Fixture base move',
  })
  refs.set(baseBranch, movedBase)
}
const prefix = '/repos/' + repository.full_name
const send = (res, status, value) => {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(value))
}
const ref = (name, sha) => ({ ref: 'refs/heads/' + name, object: { sha, type: 'commit' } })

createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1')
  if (url.pathname === '/fixture') {
    const selected = url.searchParams.get('mode')
    if (selected === 'restore-fixture-base') {
      refs.set(baseBranch, base)
      mode = 'normal'
    } else if (selected) {
      mode = selected
      if (['race', 'move-base-after-ref', 'move-base-at-draft', 'lost-stale-draft'].includes(mode))
        refs.set('unrelated-fixture', base)
    }
    return send(res, 200, {
      base,
      baseBranch,
      original,
      drafts,
      writes,
      refs: [...refs],
      trees: [...trees],
      commits: [...commits],
      raceArrivals: { branch: raceBarriers.branch.length, draft: raceBarriers.draft.length },
    })
  }
  const numeric = '/repositories/' + repository.id
  const viaCli = transport === 'local-gh' && req.headers['x-appraise-fixture'] === 'cli'
  const expected = viaCli && url.pathname.startsWith(numeric) ? numeric : prefix
  if ((!viaCli && req.headers.authorization !== 'Bearer fixture-only') || !url.pathname.startsWith(expected))
    return send(res, 403, {})
  const path = decodeURIComponent(url.pathname.slice(expected.length))
  const found = value => send(res, value ? 200 : 404, value ?? {})
  if (req.method === 'GET') {
    if (path === '')
      return found({
        ...repository,
        id: mode === 'wrong-repo' ? 419 : 418,
        private: true,
        archived: false,
        disabled: false,
        default_branch: baseBranch,
        permissions: { push: mode !== 'read-only' },
        push: mode !== 'read-only',
      })
    if (viaCli && path.startsWith('/branches/')) {
      const name = path.slice('/branches/'.length)
      return found(refs.has(name) ? { name, sha: refs.get(name) } : null)
    }
    if (path.startsWith('/git/ref/heads/')) {
      const name = path.slice('/git/ref/heads/'.length)
      const tip = mode === 'stale' && name === baseBranch ? 'a'.repeat(40) : refs.get(name)
      return found(tip && ref(name, tip))
    }
    if (path.startsWith('/git/commits/')) return found(commits.get(path.split('/').at(-1)))
    if (path.startsWith('/git/trees/')) {
      const sha = path.split('/').at(-1)
      const entries = trees.get(sha)
      const collision = mode === 'collision' && sha === baseTree
      return found(
        entries && {
          sha,
          truncated: mode === 'truncated',
          tree: collision
            ? [...entries, { path: 'appraise-playwright/README.md', mode: '100644', type: 'blob', sha: 'b'.repeat(40) }]
            : entries,
        },
      )
    }
    if (path === '/pulls') {
      if (mode === 'race') {
        const setupBranchExists = [...refs.keys()].some(name => name.startsWith('appraise/ci-'))
        const barrier = setupBranchExists ? raceBarriers.draft : raceBarriers.branch
        // Release both reads with the same absence observation to force a true write race.
        if (barrier.length < 2) {
          barrier.push(res)
          if (barrier.length === 2) for (const waiting of barrier) send(waiting, 200, [])
          return
        }
      }
      if (mode === 'denied') return send(res, 403, {})
      if (hideDraft) {
        hideDraft = false
        return send(res, 503, {})
      }
      return found(
        drafts
          .filter(draft => url.searchParams.get('head') === 'fixture-org:' + draft.head.ref)
          .map(draft => {
            if (mode === 'closed-draft') return { ...draft, state: 'closed' }
            if (mode === 'foreign-draft') return { ...draft, head: { ...draft.head, repo: { ...repository, id: 419 } } }
            if (mode === 'wrong-head-draft') return { ...draft, head: { ...draft.head, sha: 'a'.repeat(40) } }
            return draft
          }),
      )
    }
  }
  if (req.method !== 'POST') return send(res, 404, {})
  let input = ''
  for await (const chunk of req) input += chunk
  const body = JSON.parse(input)
  writes.push(path)
  if (path === '/git/trees' && trees.has(body.base_tree)) {
    const entries = [
      ...trees.get(body.base_tree),
      ...body.tree.map(file => ({
        path: file.path,
        mode: file.mode,
        type: file.type,
        sha: sha('blob', file.content),
      })),
    ]
    if (mode === 'bad-tree') entries.pop()
    const id = sha('fixture-tree', entries)
    trees.set(id, entries)
    return send(res, 201, { sha: id })
  }
  if (path === '/git/commits' && trees.has(body.tree)) {
    const id = sha('fixture-commit', body)
    commits.set(id, {
      sha: id,
      tree: { sha: body.tree },
      parents: body.parents.map(sha => ({ sha })),
      message: body.message,
    })
    return send(res, 201, { sha: id })
  }
  if (path === '/git/refs' && body.ref.startsWith('refs/heads/appraise/ci-') && commits.has(body.sha)) {
    const name = body.ref.slice('refs/heads/'.length)
    if (refs.has(name)) return send(res, 422, {})
    refs.set(name, body.sha)
    if (mode === 'move-base-after-ref') moveBase()
    if (mode === 'lose-ref' || mode === 'lose-ref-and-draft') {
      mode = mode === 'lose-ref-and-draft' ? 'lose-draft' : 'normal'
      return res.destroy()
    }
    return send(res, 201, ref(name, body.sha))
  }
  if (path === '/pulls' && body.base === baseBranch && refs.has(body.head) && body.draft === true) {
    if (drafts.some(draft => draft.head.ref === body.head)) return send(res, 422, {})
    if (mode === 'move-base-at-draft' || mode === 'lost-stale-draft') moveBase()
    const draft = {
      number: drafts.length + 1,
      body: body.body,
      draft: true,
      state: 'open',
      base: { repo: repository, ref: baseBranch, sha: refs.get(baseBranch) },
      head: { repo: repository, ref: body.head, sha: refs.get(body.head) },
    }
    drafts.push(draft)
    if (mode === 'lose-draft' || mode === 'lost-stale-draft') {
      hideDraft = true
      mode = 'normal'
      return res.destroy()
    }
    return send(res, 201, draft)
  }
  return send(res, 422, {})
}).listen(Number(port), '127.0.0.1')
