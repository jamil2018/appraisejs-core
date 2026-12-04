import { readFileSync } from 'node:fs'
import { createCleanProfileReader } from './clean-profile-contract.mjs'

export { cleanProfileColumnsSql } from './clean-profile-contract.mjs'
export const { cleanProfileDigest, matchCleanProfile, cleanProfilePresenceSql } = createCleanProfileReader(
  readFileSync(new URL('./clean-profile-v2.json', import.meta.url)),
)
