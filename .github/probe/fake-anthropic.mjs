// Simulated Anthropic API for the Windows evidence run. Answers from the repository's scripted Journey fixture.
import { createServer as https } from 'node:https'
import { createServer as http } from 'node:http'
import { readFileSync, appendFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { conform, problems } from './conform.mjs'
const [, , port, fixture, cert, key, logFile] = process.argv
const { fixtureResponse } = fixture && fixture !== '-' ? await import(pathToFileURL(fixture).href) : { fixtureResponse: () => ({ ok: true }) }
const log = line => { console.log(line); if (logFile) appendFileSync(logFile, line + '\n') }
const other = { account: { uuid: randomUUID(), email: 'simulated@example.test', has_claude_max: true }, organization: { uuid: randomUUID(), organization_type: 'claude_max' } }
// Claude Code adds its own environment message, so look for the one that holds the Appraise request.
const attempt = text => {
  try {
    return fixtureResponse(text)
  } catch (error) {
    log(`not scripted: ${error.message} :: ${text.length} ${text.slice(0, 120)}`)
  }
}
const scripted = ({ messages }) => {
  const blocks = messages.flatMap(({ content }) => (typeof content === 'string' ? [{ text: content }] : content))
  const texts = blocks.flatMap(block => block.text ?? [])
  for (const text of texts.reverse()) {
    const reply = attempt(text)
    if (reply) return reply
  }
  throw new Error('No scripted reply.')
}
function plainText(request) {
  if (!JSON.stringify(request.system).includes('Appraise Journey role')) return 'Simulated Claude reply on Windows.'
  return JSON.stringify(scripted(request))
}
function answer(request) {
  const tool = request.tools?.find(t => t.name === 'StructuredOutput')
  if (JSON.stringify(request.messages.slice(-2)).includes('"type":"tool_result"')) return { type: 'text', text: 'Done.' }
  if (!tool) return { type: 'text', text: plainText(request) }
  const input = conform(scripted(request), tool.input_schema)
  log('schema check: ' + (problems(input, tool.input_schema) || 'ok'))
  return { type: 'tool_use', id: 'toolu_' + randomUUID().replaceAll('-', '').slice(0, 24), name: tool.name, input }
}
function stream(res, request, block) {
  log(`  -> ${block.type} model=${request.model}`)
  const usage = { input_tokens: 10, output_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }
  const text = block.type === 'text'
  const send = event => res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
  res.writeHead(200, { 'content-type': 'text/event-stream', 'request-id': 'req_' + randomUUID() })
  send({ type: 'message_start', message: { id: 'msg_' + randomUUID(), type: 'message', role: 'assistant', model: request.model, stop_sequence: null, usage, content: [], stop_reason: null } })
  send({ type: 'content_block_start', index: 0, content_block: text ? { type: 'text', text: '' } : { ...block, input: {} } })
  send({ type: 'content_block_delta', index: 0, delta: text ? { type: 'text_delta', text: block.text } : { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } })
  send({ type: 'content_block_stop', index: 0 })
  send({ type: 'message_delta', delta: { stop_reason: text ? 'end_turn' : 'tool_use', stop_sequence: null }, usage })
  send({ type: 'message_stop' })
  res.end()
}
const json = (res, status, value) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value))
function reply(req, res, body) {
  const url = req.url.split('?')[0]
  log(`${req.method} ${req.headers.host} ${url} auth=${String(req.headers.authorization).slice(0, 24)}`)
  if (url.includes('oauth/profile')) return json(res, 200, other)
  if (url !== '/v1/messages') return json(res, 404, { type: 'error', error: { type: 'not_found_error', message: 'simulated' } })
  const request = JSON.parse(body)
  try {
    stream(res, request, answer(request))
  } catch (error) {
    log('FIXTURE ERROR ' + error.stack + '\nPROMPT ' + JSON.stringify(request.messages).slice(0, 3000))
    json(res, 400, { type: 'error', error: { type: 'invalid_request_error', message: 'fixture' } })
  }
}
function handler(req, res) {
  let body = ''
  req.on('data', d => (body += d)).on('end', () => reply(req, res, body))
}
const server = cert && cert !== '-' ? https({ cert: readFileSync(cert), key: readFileSync(key) }, handler) : http(handler)
server.listen(Number(port), '127.0.0.1', () => log('listening ' + port))
