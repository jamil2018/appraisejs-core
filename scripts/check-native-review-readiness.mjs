#!/usr/bin/env node
import { ensureSelectedRuntimeReadiness } from './lib/runtime-readiness.mjs'

if (process.env.APPRAISE_ENGINE_NATIVE_REVIEW !== '1')
  throw new Error('Native review build requires APPRAISE_ENGINE_NATIVE_REVIEW=1.')
const readiness = ensureSelectedRuntimeReadiness(process.platform === 'win32' ? 'npm.cmd' : 'npm')
if (readiness.mode !== 'native') throw new Error('Not a native review build.')
console.log('Native review source and lifecycle helpers are present. Legacy executable build skipped.')
