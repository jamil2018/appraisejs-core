import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

export async function shopSite() {
  const pages: Record<string, string> = {
    '/products': `<h1>Pens</h1><button>Show sizes</button><a href="/cart">View cart</a><p></p>
      <script>document.querySelector('button').onclick = () => {
        document.querySelector('p').textContent = 'Total: $25 (50% off)'
      }</script>`,
    '/cart': '<h1>Your cart</h1>',
    '/cart/empty': '<h1>Your cart is empty</h1>',
    '/cart/full': '<h1>Your cart</h1><p>Pens: 2 / Total: $5.00</p>',
  }
  const denied: string[] = []
  const visits: string[] = []
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    res.setHeader('Cache-Control', 'no-store')
    const body = req.method === 'GET' && !req.headers.cookie && pages[req.url ?? '']
    if (body) visits.push(req.url!)
    if (body) return res.end(`<!DOCTYPE html><title>Pen shop</title><main>${body}</main>`)
    if (req.url !== '/favicon.ico') denied.push(req.method + ' ' + req.url)
    res.writeHead(404).end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return {
    origin: 'http://127.0.0.1:' + (server.address() as AddressInfo).port,
    denied,
    visits,
    emptyFullCart: () => {
      pages['/cart/full'] = pages['/cart/empty']
    },
    close: () => server.close(),
  }
}
