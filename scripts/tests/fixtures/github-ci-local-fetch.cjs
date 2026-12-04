// Process preload for disposable browser tests only. Production pins GitHub's HTTPS origin.
const fetchFromNode = globalThis.fetch
const port = Number(process.env.APPRAISE_TEST_GITHUB_DOUBLE_PORT)
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Provide a loopback double port.')
globalThis.fetch = (input, init) => {
  const url = new URL(typeof input === 'object' && 'url' in input ? input.url : input)
  if (url.origin === 'https://api.github.com') {
    if (typeof input === 'object') throw new Error('Expected a pinned GitHub URL string.')
    return fetchFromNode('http://127.0.0.1:' + port + url.pathname + url.search, init)
  }
  return fetchFromNode(input, init)
}
