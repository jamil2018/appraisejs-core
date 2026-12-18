/** @vitest-environment jsdom */

import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import Template, { getPageTransitionVariant } from './template'

const { usePathnameMock } = vi.hoisted(() => ({
  usePathnameMock: vi.fn(() => '/'),
}))

vi.mock('next/navigation', () => ({
  usePathname: usePathnameMock,
}))

describe('Template', () => {
  beforeEach(() => {
    usePathnameMock.mockReturnValue('/')
  })

  it.each([
    ['/modules/create', 'slide'],
    ['/modules/modify/module-1', 'slide'],
    ['/test-cases/create-from-template', 'slide'],
    ['/modules', 'fade'],
    ['/test-runs/run-1', 'fade'],
  ] as const)('uses the %s route transition variant', (pathname, variant) => {
    expect(getPageTransitionVariant(pathname)).toBe(variant)
  })

  it('replaces the transition wrapper when the pathname changes', () => {
    const { rerender } = render(
      <Template>
        <h1>Destination</h1>
      </Template>,
    )
    const initialWrapper = screen.getByRole('heading', { name: 'Destination' }).closest('[data-page-transition]')

    expect(screen.getByRole('heading', { name: 'Destination' })).toBeVisible()
    expect(initialWrapper).toHaveAttribute('data-page-transition-variant', 'fade')
    usePathnameMock.mockReturnValue('/settings')
    rerender(
      <Template>
        <h1>Destination</h1>
      </Template>,
    )

    const destination = screen.getByRole('heading', { name: 'Destination' }).closest('[data-page-transition]')
    expect(destination).toBeInTheDocument()
    expect(destination).not.toBe(initialWrapper)
  })
})
