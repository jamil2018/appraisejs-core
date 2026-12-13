import type { NextConfig } from 'next'

const disableDevtools = process.env.DISABLE_DEVTOOLS === '1' || process.env.DISABLE_DEVTOOLS === 'true'

const nextConfig: NextConfig = {
  ...(disableDevtools && {
    devIndicators: false,
  }),
  experimental: {
    optimizePackageImports: ['lucide-react', 'recharts', '@xyflow/react', 'motion'],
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
