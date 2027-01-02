'use client'

import { createContext, useContext, type ReactNode } from 'react'
import type { PersonalDefaults } from '@/lib/workspace-defaults/defaults'

const Engine = createContext<{ nativeReview: boolean; value: NonNullable<PersonalDefaults['newProjectEngine']> }>({
  nativeReview: false,
  value: 'PLAYWRIGHT',
})

export function useRegistrationEngine() {
  return useContext(Engine)
}

export function RegistrationEngine({
  value,
  nativeReview = false,
  children,
}: {
  nativeReview?: boolean
  value: PersonalDefaults['newProjectEngine']
  children: ReactNode
}) {
  return (
    <Engine.Provider value={{ nativeReview, value: nativeReview ? (value ?? 'PLAYWRIGHT') : 'PLAYWRIGHT' }}>
      {children}
    </Engine.Provider>
  )
}
