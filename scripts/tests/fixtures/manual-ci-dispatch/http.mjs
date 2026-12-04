import { createServer } from 'node:http'

const statuses = {
  review: 'Review synthetic CI dispatch',
  'ref-only-unavailable': 'Dispatch unavailable: the provider cannot protect the reviewed revision.',
  'scope-changed': 'Dispatch refused: the reviewed scope changed or could not be verified.',
  'wrong-scope': 'This review does not belong to this project.',
  'invalid-confirmation': 'Explicit confirmation is required.',
  unconfirmed: 'Dispatch has not been confirmed.',
  expired: 'Review expired.',
  unknown: 'Outcome unknown. This request will not dispatch again.',
  passed: 'Confirmed passed',
  failed: 'Confirmed failed',
  cancelled: 'Confirmed cancelled',
  queued: 'Confirmed queued',
  in_progress: 'Confirmed in progress',
}

const escape = value =>
  String(value).replace(
    /[&<>"']/g,
    char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char],
  )

function wrap(response, title, body, status = 200) {
  response.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Security-Policy':
      "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  })
  response.end(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escape(title)}</title>
  <style>
    body { font: 1rem system-ui; background: #faf9fc; color: #20192c; margin: 0 }
    main { max-width: 37rem; padding: 1rem; margin: auto }
    h1 { font-size: 1.5rem }
    dd { margin: 0 0 .65rem; overflow-wrap: anywhere }
    dt { font-weight: 600 }
    form, .actions { display: grid; gap: .8rem; justify-items: start }
    button { font: inherit; padding: .6rem .9rem }
    :focus-visible { outline: 2px solid #452594; outline-offset: 3px }
  </style>
  <main><p>Synthetic local rehearsal</p><h1>${escape(title)}</h1>${body}</main></html>`)
}

function reviewMarkup(result, path, destination) {
  const fields = [
    ['Project', `${result.scope.projectName} (${result.scope.projectId})`],
    ['Repository', result.scope.repository],
    ['Workflow', result.scope.workflow],
    ['Ref', result.scope.ref],
    ['Resolved revision', result.scope.revision],
    ['Environment', result.scope.environment],
    ['CLI account', result.scope.login],
  ]
  return `<dl>${fields.map(([label, value]) => `<dt>${escape(label)}</dt><dd>${escape(value)}</dd>`).join('')}</dl>
    <form action="${path}/confirm" method="post">
      <input type="hidden" name="review" value="${result.id}">
      <label><input type="checkbox" name="confirmed" value="yes" required> I approve this exact synthetic dispatch</label>
      <button type="submit">Confirm dispatch</button>
    </form><p><a href="${destination}">Switch to the other fixture project</a></p>`
}

/** Accessible test driver. It cannot import or register a stock route. */
export async function serveDispatchFixture(fixture) {
  let origin
  const server = createServer(async (request, response) => {
    try {
      if (!origin || request.headers.host !== new URL(origin).host || !request.url?.startsWith('/')) {
        return wrap(response, 'Invalid fixture request', '', 400)
      }
      const url = new URL(request.url, origin)
      const [, project, action] = url.pathname.split('/')
      if (
        url.origin !== origin ||
        !['fixture-north', 'fixture-south'].includes(project) ||
        url.pathname !== '/' + [project, action].filter(Boolean).join('/')
      ) {
        return wrap(response, 'Fixture page unavailable', '', 404)
      }
      const base = '/' + project
      const other = project === 'fixture-north' ? '/fixture-south' : '/fixture-north'
      if (request.method === 'GET' && !action) {
        const result = await fixture.review(project, { environment: 'disposable-loopback' })
        return wrap(
          response,
          statuses[result.state],
          result.state === 'review' ? reviewMarkup(result, base, other) : '',
        )
      }
      if (
        request.method === 'POST' &&
        action === 'confirm' &&
        request.headers.origin === origin &&
        request.headers['content-type'] === 'application/x-www-form-urlencoded'
      ) {
        const chunks = []
        let size = 0
        for await (const chunk of request) {
          size += chunk.length
          if (size > 2048) return wrap(response, 'Invalid fixture request', '', 400)
          chunks.push(chunk)
        }
        const data = new URLSearchParams(Buffer.concat(chunks).toString())
        const id = data.get('review')
        if (
          data.size !== 2 ||
          data.getAll('review').length !== 1 ||
          data.get('confirmed') !== 'yes' ||
          !id ||
          !/^[a-f0-9-]{36}$/.test(id)
        )
          return wrap(response, statuses['invalid-confirmation'], '', 400)
        await fixture.confirm(project, { review: id, confirmed: true })
        response.writeHead(303, { Location: base + '/result?review=' + id, 'Cache-Control': 'no-store' })
        return response.end()
      }
      if (request.method === 'GET' && ['result', 'attempt'].includes(action)) {
        const id = url.searchParams.get('review')
        if (url.searchParams.getAll('review').length !== 1 || !id || !/^[a-f0-9-]{36}$/.test(id)) {
          return wrap(response, 'Invalid fixture request', '', 400)
        }
        const result = await fixture.reconcile(project, id)
        const current = base + '/result?review=' + id
        if (
          action === 'attempt' &&
          (url.searchParams.size !== 3 ||
            !result.id ||
            url.searchParams.get('run') !== String(result.id) ||
            url.searchParams.get('attempt') !== String(result.attempt))
        ) {
          return wrap(response, 'Exact fixture attempt unavailable', '', 404)
        }
        const exact = base + '/attempt?review=' + id + '&run=' + result.id + '&attempt=' + result.attempt
        const evidence = result.id
          ? `<p>Fixture run ${result.id} · Attempt ${result.attempt}</p>` +
            (action === 'result' ? `<a href="${exact.replaceAll('&', '&amp;')}">View exact fixture attempt</a>` : '')
          : ''
        return wrap(
          response,
          statuses[result.state],
          `<div class="actions">${evidence}
          <a href="${current}">Check this review</a><a href="${base}">Back to review</a></div>`,
        )
      }
      return wrap(response, 'Fixture page unavailable', '', 404)
    } catch {
      return wrap(response, 'Fixture unavailable', '', 503)
    }
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  origin = 'http://127.0.0.1:' + server.address().port
  return {
    origin,
    close: () => new Promise((resolve, reject) => server.close(error => (error ? reject(error) : resolve()))),
  }
}
