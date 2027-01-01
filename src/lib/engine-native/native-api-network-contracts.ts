import { z } from 'zod'

// Native Actions v1. Deliberate separation from the old 127 stock definitions:
// these use the same stable versioned identity and directly emitted native call,
// but the historical stock inventory remains unchanged.
export const apiNetworkScope = 'anonymous-independent-reviewed-target-v1'
const MAX_JSON_BYTES = 16 * 1024
const name = z.string().regex(/^[A-Za-z_][A-Za-z0-9_.-]{0,79}$/)
const protectedName =
  /pass(?:word|code)?|secret|token|credential|authorization|api[_-]?key|session[_-]?id|(?:^|[^a-z])(?:otp|pin)(?:$|[^a-z])/i
const protectedText =
  /-----BEGIN [^-]*PRIVATE KEY-----|(?:gh[pousr]_|github_pat_|sk_live_|sk-proj-|xox[baprs]-|AKIA)[A-Za-z0-9_-]{12,}|\bBearer\s+[\w.=-]{12,}/i
const safeName = name.refine(value => !protectedName.test(value))
const unsafeKey = (key: string) => protectedName.test(key) || ['__proto__', 'constructor', 'prototype'].includes(key)
function checkReviewedJson(value: unknown, depth = 0): boolean {
  if (depth > 12) return false
  if (value === null || typeof value === 'boolean') return true
  if (typeof value === 'number') return Number.isFinite(value)
  if (typeof value === 'string') return value.length <= 4096 && !protectedText.test(value)
  if (Array.isArray(value)) return value.length <= 256 && value.every(v => checkReviewedJson(v, depth + 1))
  if (value && typeof value === 'object') {
    const entries = Object.entries(value)
    return (
      entries.length <= 128 &&
      entries.every(([key, v]) => key.length <= 128 && !unsafeKey(key) && checkReviewedJson(v, depth + 1))
    )
  }
  return false
}
const boundedJson = z
  .string()
  .max(MAX_JSON_BYTES)
  .refine(value => {
    if (Buffer.byteLength(value) > MAX_JSON_BYTES) return false
    try {
      return checkReviewedJson(JSON.parse(value))
    } catch {
      return false
    }
  }, 'Supply bounded non-sensitive JSON.')
const path = z
  .string()
  .max(512)
  .regex(/^\/(?!\/)[A-Za-z0-9._~/-]*$/)
  .refine(value => !value.includes('//') && value.split('/').every(segment => segment !== '.' && segment !== '..'))
const query = boundedJson
  .refine(value => {
    let data: unknown
    try {
      data = JSON.parse(value)
    } catch {
      return false
    }
    return (
      !!data &&
      typeof data === 'object' &&
      !Array.isArray(data) &&
      Object.entries(data).every(
        ([key, v]) =>
          /^[A-Za-z0-9_.-]{1,80}$/.test(key) &&
          !unsafeKey(key) &&
          ((typeof v === 'string' && v.length <= 256) || typeof v === 'number' || typeof v === 'boolean'),
      )
    )
  })
  .default('{}')
export const readableHeaderName = z.string().regex(/^(?:content-type|cache-control|etag|x-test-[a-z0-9-]{1,40})$/)
const headerValue = z
  .string()
  .max(512)
  .regex(/^[\x20-\x7e]*$/)
  .refine(value => !protectedText.test(value))
const headers = boundedJson
  .refine(value => {
    let data: unknown
    try {
      data = JSON.parse(value)
    } catch {
      return false
    }
    return (
      !!data &&
      typeof data === 'object' &&
      !Array.isArray(data) &&
      Object.entries(data).every(
        ([key, v]) =>
          !unsafeKey(key) &&
          /^(?:accept|content-type|x-test-[a-z0-9-]{1,40})$/.test(key) &&
          headerValue.safeParse(v).success &&
          (key !== 'content-type' || v === 'application/json'),
      )
    )
  })
  .default('{}')
const pointer = z
  .string()
  .max(512)
  .refine(
    value =>
      !value ||
      (value.startsWith('/') &&
        value
          .split('/')
          .slice(1)
          .every(part => !/~(?:[^01]|$)/.test(part) && !unsafeKey(part.replace(/~1/g, '/').replace(/~0/g, '~')))),
    'Supply a JSON pointer with no protected fields.',
  )
const request = z
  .object({
    path,
    queryJson: query,
    headersJson: headers,
    responseName: safeName,
    clientRef: z.union([z.literal(''), z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,31}$/)]).default(''),
  })
  .strict()
const bodyRequest = request.extend({ bodyJson: boundedJson }).strict()
const response = z.object({ responseName: safeName }).strict()
const method = z.enum(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'])
const mockBase = z
  .object({
    mockName: safeName,
    path,
    queryJson: query,
    method,
    hits: z.number().int().min(1).max(16),
    delayMs: z.number().int().min(0).max(2000).default(0),
  })
  .strict()
const mockResponse = mockBase
  .extend({
    status: z
      .number()
      .int()
      .min(200)
      .max(599)
      .refine(s => s !== 204 && s !== 205 && s !== 304 && !(s >= 300 && s < 400)),
    bodyJson: boundedJson,
  })
  .strict()
  .refine(i => i.method !== 'HEAD')
const mockName = z.object({ mockName: safeName }).strict()
const op = <S extends z.ZodType>(
  id: string,
  schema: S,
  name: string,
  mutates: boolean,
  description: string,
  output?: string,
) => ({ id, schema, name, mutates, description, ...(output ? { output } : {}) }) as const
export const nativeApiNetworkActions = [
  op(
    'api.request.get',
    request,
    'apiGet',
    false,
    'Send a GET to the explicitly reviewed environment and retain a private typed response.',
    'apiResponse',
  ),
  op(
    'api.request.head',
    request,
    'apiHead',
    false,
    'Send a HEAD to the explicitly reviewed environment and retain response metadata.',
    'apiResponse',
  ),
  op(
    'api.request.post',
    bodyRequest,
    'apiPost',
    true,
    'Send explicitly reviewed JSON in a POST to the selected environment.',
    'apiResponse',
  ),
  op(
    'api.request.put',
    bodyRequest,
    'apiPut',
    true,
    'Send explicitly reviewed JSON in a PUT to the selected environment.',
    'apiResponse',
  ),
  op(
    'api.request.patch',
    bodyRequest,
    'apiPatch',
    true,
    'Send explicitly reviewed JSON in a PATCH to the selected environment.',
    'apiResponse',
  ),
  op('api.request.delete', request, 'apiDelete', true, 'Send a DELETE to the selected environment.', 'apiResponse'),
  op(
    'api.response.assert.status',
    response.extend({ expected: z.number().int().min(100).max(599) }).strict(),
    'apiAssertStatus',
    false,
    'Assert exact status from a retained response.',
  ),
  op(
    'api.response.assert.json.equals',
    response.extend({ pointer, expectedJson: boundedJson }).strict(),
    'apiAssertJsonEquals',
    false,
    'Assert type-sensitive JSON equality at a local JSON pointer.',
  ),
  op(
    'api.response.assert.json.exists',
    response.extend({ pointer, expected: z.boolean() }).strict(),
    'apiAssertJsonExists',
    false,
    'Assert existence or absence of a local JSON pointer.',
  ),
  op(
    'api.response.assert.header.equals',
    response.extend({ header: readableHeaderName, expected: headerValue }).strict(),
    'apiAssertHeaderEquals',
    false,
    'Assert a non-sensitive response header.',
  ),
  op(
    'api.response.extract.json',
    response
      .extend({ pointer, outputName: safeName, outputType: z.enum(['string', 'number', 'boolean', 'string[]']) })
      .strict(),
    'apiExtractJsonPointer',
    false,
    'Extract a bounded typed observed value into case-local data.',
    'observed',
  ),
  op(
    'browser.network.mock.json',
    mockResponse,
    'browserMockJson',
    true,
    'Intercept exactly the reviewed same-origin method/path, respond with synthetic JSON and bounded hit expectation.',
  ),
  op(
    'browser.network.mock.fail',
    mockBase,
    'browserMockFail',
    true,
    'Intercept exactly the reviewed same-origin method/path and fail the request.',
  ),
  op(
    'browser.network.mock.assert.hits',
    mockName,
    'browserMockAssertHits',
    false,
    'Assert the exact native interception count after all pending decisions.',
  ),
  op(
    'browser.network.mock.remove',
    mockName,
    'browserMockRemove',
    false,
    'Remove the reviewed intercept and verify its expected count.',
  ),
] as const
export const nativeApiNetworkOperationIds = nativeApiNetworkActions.map(a => a.id)
const byId = new Map(nativeApiNetworkActions.map(a => [a.id, a]))
export function isNativeApiNetworkOperation(id: string) {
  return byId.has(id)
}
export function validateNativeApiNetworkInputs(id: string, raw: unknown) {
  const action = byId.get(id)
  if (!action) throw Error('Unknown advanced native Action.')
  return action.schema.parse(raw)
}

/** Authoring/agent discovery metadata. Keep JSON fields as reviewed strings, so
 * the current saved-invocation packet does not need an opaque dynamic payload. */
type DescriptorInput = {
  name: string
  type: 'string' | 'number' | 'boolean'
  required: boolean
  description: string
  defaultValue?: string | number | boolean
  constraints?: { minimum?: number; maximum?: number; pattern?: string; values?: string[] }
}
const field = (
  name: string,
  type: DescriptorInput['type'],
  description: string,
  options: Partial<Pick<DescriptorInput, 'defaultValue' | 'constraints'>> = {},
): DescriptorInput => ({ name, type, required: options.defaultValue === undefined, description, ...options })
const referenceField = (name: string) =>
  field(name, 'string', 'Case-local typed reference name.', {
    constraints: { pattern: '^[A-Za-z_][A-Za-z0-9_.-]{0,79}$' },
  })
const pathField = field('path', 'string', 'Exact origin-relative path, no query, external host, or dot segments.', {
  constraints: { pattern: '^/(?!/)[A-Za-z0-9._~/-]*$' },
})
const queryField = field('queryJson', 'string', 'Bounded JSON object of non-sensitive query scalar values.', {
  defaultValue: '{}',
})
const headerField = field(
  'headersJson',
  'string',
  'Bounded JSON object of reviewed non-sensitive accept, content-type or x-test-* request headers.',
  { defaultValue: '{}' },
)
const responseNameField = referenceField('responseName')
const bodyField = field('bodyJson', 'string', 'Bounded JSON synthetic payload; no secret values or protected fields.')
const pointerField = field(
  'pointer',
  'string',
  'RFC 6901 JSON pointer (empty string means the root); protected response fields are unavailable.',
)
const expectedStatusField = field('expected', 'number', 'Expected HTTP status.', {
  constraints: { minimum: 100, maximum: 599 },
})
const mockNameField = referenceField('mockName')
const methodField = field('method', 'string', 'Exact intercepted HTTP method.', {
  constraints: { values: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'] },
})
const hitsField = field('hits', 'number', 'Required number of fulfilled or failed native requests.', {
  constraints: { minimum: 1, maximum: 16 },
})
const requestFields = [
  pathField,
  queryField,
  headerField,
  responseNameField,
  field('clientRef', 'string', 'Optional declared reviewed API credential client name; blank is anonymous.', {
    defaultValue: '',
  }),
]
const delayField = field('delayMs', 'number', 'Optional deterministic response or failure delay, in milliseconds.', {
  defaultValue: 0,
  constraints: { minimum: 0, maximum: 2000 },
})
const mockFields = [mockNameField, pathField, queryField, methodField, hitsField, delayField]
const descriptorFields: Record<string, DescriptorInput[]> = {
  apiGet: requestFields,
  apiHead: requestFields,
  apiPost: [...requestFields, bodyField],
  apiPut: [...requestFields, bodyField],
  apiPatch: [...requestFields, bodyField],
  apiDelete: requestFields,
  apiAssertStatus: [responseNameField, expectedStatusField],
  apiAssertJsonEquals: [
    responseNameField,
    pointerField,
    field('expectedJson', 'string', 'Reviewed bounded JSON literal, compared with exact types and values.'),
  ],
  apiAssertJsonExists: [
    responseNameField,
    pointerField,
    field('expected', 'boolean', 'Should the selected JSON pointer exist?'),
  ],
  apiAssertHeaderEquals: [
    responseNameField,
    field('header', 'string', 'Non-sensitive header name.', {
      constraints: { pattern: '^(?:content-type|cache-control|etag|x-test-[a-z0-9-]{1,40})$' },
    }),
    field('expected', 'string', 'Expected header value.'),
  ],
  apiExtractJsonPointer: [
    responseNameField,
    pointerField,
    referenceField('outputName'),
    field('outputType', 'string', 'Bounded extracted value type.', {
      constraints: { values: ['string', 'number', 'boolean', 'string[]'] },
    }),
  ],
  browserMockJson: [
    ...mockFields,
    field('status', 'number', 'Synthetic final response status (no redirect).', {
      constraints: { minimum: 200, maximum: 599 },
    }),
    bodyField,
  ],
  browserMockFail: mockFields,
  browserMockAssertHits: [mockNameField],
  browserMockRemove: [mockNameField],
}
const titles: Record<string, string> = {
  apiGet: 'Send API GET',
  apiHead: 'Send API HEAD',
  apiPost: 'Send API POST',
  apiPut: 'Send API PUT',
  apiPatch: 'Send API PATCH',
  apiDelete: 'Send API DELETE',
  apiAssertStatus: 'Assert API status',
  apiAssertJsonEquals: 'Assert API JSON equals',
  apiAssertJsonExists: 'Assert API JSON pointer exists',
  apiAssertHeaderEquals: 'Assert API response header',
  apiExtractJsonPointer: 'Extract typed API JSON value',
  browserMockJson: 'Mock browser request with JSON',
  browserMockFail: 'Mock browser network failure',
  browserMockAssertHits: 'Assert browser mock hit count',
  browserMockRemove: 'Remove browser mock',
}
const contractExamples: Record<string, Record<string, string | number | boolean>> = {
  apiGet: { path: '/api/items', queryJson: '{"page":1}', headersJson: '{}', responseName: 'items' },
  apiHead: { path: '/api/items', queryJson: '{}', headersJson: '{}', responseName: 'metadata' },
  apiPost: {
    path: '/api/items',
    queryJson: '{}',
    headersJson: '{}',
    responseName: 'created',
    bodyJson: '{"name":"Example"}',
  },
  apiPut: {
    path: '/api/items/42',
    queryJson: '{}',
    headersJson: '{}',
    responseName: 'updated',
    bodyJson: '{"name":"Updated"}',
  },
  apiPatch: {
    path: '/api/items/42',
    queryJson: '{}',
    headersJson: '{}',
    responseName: 'patched',
    bodyJson: '{"name":"Changed"}',
  },
  apiDelete: { path: '/api/items/42', queryJson: '{}', headersJson: '{}', responseName: 'deleted' },
  apiAssertStatus: { responseName: 'items', expected: 200 },
  apiAssertJsonEquals: { responseName: 'items', pointer: '/items/0/name', expectedJson: '"Example"' },
  apiAssertJsonExists: { responseName: 'items', pointer: '/items/0', expected: true },
  apiAssertHeaderEquals: { responseName: 'items', header: 'content-type', expected: 'application/json' },
  apiExtractJsonPointer: {
    responseName: 'items',
    pointer: '/items/0/name',
    outputName: 'itemName',
    outputType: 'string',
  },
  browserMockJson: {
    mockName: 'itemsMock',
    path: '/api/items',
    queryJson: '{}',
    method: 'GET',
    hits: 1,
    status: 200,
    delayMs: 200,
    bodyJson: '{"items":[]}',
  },
  browserMockFail: { mockName: 'failureMock', path: '/api/items', queryJson: '{}', method: 'GET', hits: 1, delayMs: 0 },
  browserMockAssertHits: { mockName: 'itemsMock' },
  browserMockRemove: { mockName: 'itemsMock' },
}
export const nativeApiNetworkCatalogDescriptors = nativeApiNetworkActions.map(action => ({
  id: action.id,
  version: '1' as const,
  runtime: action.id.startsWith('api.') ? ('api' as const) : ('browser' as const),
  title: titles[action.name],
  summary: action.description,
  mutates: action.mutates,
  engines: ['playwright', 'selenium'] as const,
  inputs: descriptorFields[action.name],
  exampleInputs: contractExamples[action.name],
  // Opaque resource producers use named case-local bindings. Only explicit typed
  // extraction produces regular data, never implicit response-body projection.
  outputs: action.id.startsWith('api.request.')
    ? [{ name: 'responseName', type: 'apiResponse', description: 'Opaque private case-local API response.' }]
    : action.name === 'apiExtractJsonPointer'
      ? [
          {
            name: 'outputName',
            type: 'typed-observed-value',
            description: 'Typed observed value, available only by its named binding.',
          },
        ]
      : [],
}))

export type NativeApiNetworkCatalogDescriptor = (typeof nativeApiNetworkCatalogDescriptors)[number]
