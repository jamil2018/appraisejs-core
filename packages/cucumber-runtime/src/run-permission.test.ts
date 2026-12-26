import { PassThrough } from 'node:stream'
import { expect, it, vi } from 'vitest'
import { askPermission } from './run-permission'

const request = {
  caseId: 'case',
  control: 'Add to cart',
  hardToUndo: false,
  method: 'POST',
  url: 'https://shop.test/api/items',
  body: '',
}

it('takes one answer for each request, ignores answers to other requests and gives up in time', async () => {
  const streams = { input: new PassThrough(), output: new PassThrough() }
  let printed = ''
  streams.output.on('data', data => (printed += data))
  const asked = () =>
    vi.waitFor(() => /"requestId":"([^"]+)","state":"WAITING"[^\n]*\n(?![^]*"state")/.exec(printed)![1])

  let answer = askPermission(request, streams)
  const first = await asked()
  streams.input.write(`appraise.permission.v1 ${first} REFUSED\n`)
  expect(await answer).toBe('REFUSED')

  answer = askPermission(request, streams)
  streams.input.write(`appraise.permission.v1 ${first} REFUSED\nappraise.permission.v1 ${await asked()} ALL`)
  streams.input.write('OWED\n')
  expect(await answer).toBe('ALLOWED')

  expect(await askPermission(request, streams, 20)).toBe('EXPIRED')
  streams.input.end()
  expect(await askPermission(request, streams)).toBe('REFUSED')
})
