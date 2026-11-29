'use client'

import * as React from 'react'
import { ThemeProvider as NextThemesProvider } from 'next-themes'

const subscribe = () => () => undefined
const clientSnapshot = () => true
const serverSnapshot = () => false

export function useThemeHydrated() {
  return React.useSyncExternalStore(subscribe, clientSnapshot, serverSnapshot)
}

type ThemeProviderProps = {
  children: React.ReactNode
}

export function ThemeProvider({ children }: ThemeProviderProps) {
  return (
    <NextThemesProvider attribute="class" defaultTheme="dark" enableSystem={false} disableTransitionOnChange>
      {children}
    </NextThemesProvider>
  )
}
