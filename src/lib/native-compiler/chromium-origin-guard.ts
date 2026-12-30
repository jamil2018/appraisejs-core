/** Included verbatim in both standalone artifacts so Chromium routes navigations, redirects and resources through the same origin filter. */
export const chromiumOriginGuard = `async function startOriginProxy(baseUrl) {
  const http = require('node:http')
  const net = require('node:net')
  const target = new URL(baseUrl)
  const server = http.createServer((request, response) => {
    let destination
    try { destination = new URL(request.url) } catch { response.writeHead(400).end(); return }
    if (destination.origin !== target.origin || destination.protocol !== 'http:' || destination.username || destination.password) {
      response.writeHead(403).end(); return
    }
    const headers = { ...request.headers, host: target.host }
    delete headers['proxy-authorization']
    delete headers['proxy-connection']
    const upstream = http.request(destination, { method: request.method, headers, timeout: timeoutMs }, received => {
      response.writeHead(received.statusCode, received.headers)
      received.pipe(response)
    })
    upstream.on('timeout', () => upstream.destroy())
    upstream.on('error', () => { if (!response.headersSent) response.writeHead(502); response.end() })
    response.on('close', () => upstream.destroy())
    request.pipe(upstream)
  })
  const sockets = new Set()
  const track = socket => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    socket.on('error', () => socket.destroy())
  }
  server.on('connection', track)
  server.on('upgrade', (_request, socket) => socket.destroy())
  server.on('connect', (request, socket, head) => {
    if (target.protocol !== 'https:' || request.url.toLowerCase() !== (target.hostname + ':' + (target.port || '443')).toLowerCase()) {
      socket.end('HTTP/1.1 403 Forbidden\\r\\nConnection: close\\r\\n\\r\\n')
      return
    }
    const upstream = net.connect(Number(target.port || '443'), target.hostname.replace(/^\\[|\\]$/g, ''), () => {
      socket.write('HTTP/1.1 200 Connection Established\\r\\n\\r\\n')
      if (head.length) upstream.write(head)
      socket.pipe(upstream).pipe(socket)
    })
    track(upstream)
    socket.on('close', () => upstream.destroy())
    upstream.on('close', () => socket.destroy())
  })
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  return {
    args: ['--proxy-server=http://127.0.0.1:' + server.address().port, '--proxy-bypass-list=<-loopback>',
      '--disable-quic', '--disable-http2', '--disable-background-networking', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp'],
    close: async () => {
      for (const socket of sockets) socket.destroy()
      await new Promise(resolve => server.close(resolve))
    }
  }
}`

const replaceOnce = (source: string, from: string, to: string) => {
  if (source.split(from).length !== 2) throw new Error('The origin filter changed. Update the Journey variant.')
  return source.replace(from, () => to)
}

/** A Journey test loads what its approved page loaded: also scripts, styles, images, fonts and data that the page
 * reads from another site. The proxy opens a site only after the browser asked it for such a file. */
export const journeyOriginGuard = [
  [
    '  const server = http.createServer',
    '  const opened = new Set([target.origin])\n  const server = http.createServer',
  ],
  ['destination.origin !== target.origin', '!opened.has(destination.origin)'],
  ['{ ...request.headers, host: target.host }', '{ ...request.headers, host: destination.host }'],
  [
    "if (target.protocol !== 'https:' || request.url.toLowerCase() !== (target.hostname + ':' + (target.port || '443')).toLowerCase()) {",
    "let destination\n    try { destination = new URL('https://' + request.url) } catch { /* Refused below. */ }\n    if (!destination || !opened.has(destination.origin)) {",
  ],
  [
    "net.connect(Number(target.port || '443'), target.hostname",
    "net.connect(Number(destination.port || '443'), destination.hostname",
  ],
  ['  return {\n    args:', '  return {\n    open: origin => opened.add(origin),\n    args:'],
].reduce((source, [from, to]) => replaceOnce(source, from, to), chromiumOriginGuard)

/** Playwright only: Selenium cannot see what a request is for, so its tests stay on the approved site. */
export const journeyOutsideFiles = `
  await page.route(url => /^https?:$/.test(url.protocol) && url.origin !== new URL(baseUrl).origin, route => {
    const request = route.request()
    const file = ['script', 'stylesheet', 'image', 'font', 'fetch', 'xhr'].includes(request.resourceType())
    if (!file || request.method() !== 'GET' || request.frame() !== page.mainFrame()) return route.abort()
    proxy.open(new URL(request.url()).origin)
    return route.continue()
  })`
