import type { NextConfig } from 'next'
import { readFileSync } from 'node:fs'
import path from 'node:path'

// A packaged native-only workspace must never accidentally activate the absent legacy runner.
const manifest = JSON.parse(readFileSync(path.resolve('package.json'), 'utf8'))
if (manifest.appraiseNativeReviewOnly === true) {
  process.env.APPRAISE_ENGINE_NATIVE_REVIEW = '1'
  process.env.APPRAISE_ENGINE_NATIVE_INDEPENDENT_TARGETS = '1'
  process.env.APPRAISE_NATIVE_PACKAGE_NO_CUCUMBER = '1'
  if (process.platform === 'win32') process.env.APPRAISE_NATIVE_WINDOWS_QUALIFICATION = '1'
}

const disableDevtools = process.env.DISABLE_DEVTOOLS === '1' || process.env.DISABLE_DEVTOOLS === 'true'

const nextConfig: NextConfig = {
  typescript: {
    tsconfigPath:
      process.env.APPRAISE_NATIVE_PACKAGE_NO_CUCUMBER === '1'
        ? 'tsconfig.native-build.json'
        : process.env.NODE_ENV === 'production'
          ? 'tsconfig.build.json'
          : 'tsconfig.json',
  },
  ...(disableDevtools && {
    devIndicators: false,
  }),
  serverExternalPackages: ['@napi-rs/keyring', 'koffi', 'undici'],
  // Actions were called Step Definitions. Bookmarks, saved links and older guides keep working.
  async redirects() {
    return [{ source: '/step-definitions/:path*', destination: '/actions/:path*', permanent: false }]
  },
  allowedDevOrigins: ['127.0.0.1'],
  // Suppress Turbopack NFT false positive when tracing cwd-based path helpers (import trace lists next.config).
  turbopack: {
    ignoreIssue: [
      {
        path: /next\.config\.ts$/,
        title: /unexpected file in NFT list/i,
      },
    ],
  },
}

export default nextConfig
