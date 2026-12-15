import { vi } from 'vitest'

// These retained v3/v4 capsules predate the verified Cucumber hooks. Replay with
// their independently pinned registry input, never a hash read from the capsule.
// Only the historical source digest is supplied. The real registry, compiler,
// seals and preflight checks must reproduce the original bytes without resealing.
export async function retainedNativePreflight() {
  vi.resetModules()
  vi.doMock('../../packages/cucumber-runtime/src/operations/handler-source-hash', () => ({
    handlerSourceHash: 'sha256:f313b4a0958be1eafe294127045c6b521aaf2a705246e3d3cd2195e350115f77',
  }))
  try {
    return (await import('@/lib/runtime-capsule/typed-native-preflight')).verifyTypedNativeSelection
  } finally {
    vi.doUnmock('../../packages/cucumber-runtime/src/operations/handler-source-hash')
    vi.resetModules()
  }
}
