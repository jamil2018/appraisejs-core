import { homedir } from 'os'
import path from 'path'
import { describe, expect, it } from 'vitest'

import { getLocatorPickerRuntimeEnv } from '@locator-picker-companion/session-file'

describe('locator picker browser environment', () => {
  it('keeps using the browsers installed in the real home folder', () => {
    const env = getLocatorPickerRuntimeEnv('/repo', { NODE_ENV: 'test' })

    expect(env.HOME).not.toBe(homedir())
    expect(env.PLAYWRIGHT_BROWSERS_PATH).toContain(homedir())
    expect(path.basename(env.PLAYWRIGHT_BROWSERS_PATH!)).toBe('ms-playwright')
  })

  it.skipIf(process.platform === 'win32')('keeps the browser socket out of a long project folder', () => {
    const env = getLocatorPickerRuntimeEnv(`/${'long-folder/'.repeat(10)}repo`, { NODE_ENV: 'test', TMPDIR: '/tmp' })

    expect(env.TMPDIR).toBe('/tmp')
  })

  it('keeps a browser folder the user chose', () => {
    const env = getLocatorPickerRuntimeEnv('/repo', { NODE_ENV: 'test', PLAYWRIGHT_BROWSERS_PATH: '/browsers' })

    expect(env.PLAYWRIGHT_BROWSERS_PATH).toBe('/browsers')
  })
})
