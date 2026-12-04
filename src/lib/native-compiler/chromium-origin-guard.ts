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
