import {
  nativeApiClientResourceListSchema,
  validateNativeApiClientCases,
  type ApiClientPreparationCase,
} from './native-api-client-contract'

/** Persist resource names and reviewed method/path/query only, never credentials. */
export function parseNativeApiClientConfiguration(configuration: string | null | undefined) {
  if (configuration == null) return undefined
  if (configuration.length > 20000) throw Error('The reviewed API client configuration exceeds its bounds.')
  try {
    const parsed = nativeApiClientResourceListSchema.parse(JSON.parse(configuration))
    return parsed
  } catch {
    throw Error(
      'Invalid API client declaration. Use only names, identity references and method/path/query scope; never enter credentials here.',
    )
  }
}

export function applyNativeApiClientConfiguration(input: ApiClientPreparationCase) {
  const configured = validateNativeApiClientCases([input])
  return configured ? input.apiClients : undefined
}

export const exampleApiClientConfiguration = [
  {
    name: 'checkoutApi',
    identity: { ref: 'CHECKOUT_TEST', kind: 'bearer' },
    requests: [{ method: 'GET', path: '/api/checkout', queryJson: '{}' }],
  },
]
