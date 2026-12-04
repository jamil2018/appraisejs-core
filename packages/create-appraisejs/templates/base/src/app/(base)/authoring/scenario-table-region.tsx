'use client'

import type { ReactNode } from 'react'
import { Table } from '@/components/ui/table'
import { useTableScroll } from '@/components/ui/use-data-table-view'

export function ScenarioTableRegion({ viewKey, children }: { viewKey: string; children: ReactNode }) {
  const scrollRef = useTableScroll('authoring:' + viewKey)
  return (
    <Table scrollLabel="Scenarios" scrollRef={scrollRef}>
      {children}
    </Table>
  )
}
