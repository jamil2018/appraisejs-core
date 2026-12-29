'use client'

import { type ComponentProps, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Eye } from 'lucide-react'
import { TestCaseLogsModal } from '@/components/reports/test-case-logs-modal'

interface ViewLogsButtonProps {
  reportScenario: ComponentProps<typeof TestCaseLogsModal>['reportScenario']
  targetProjectId: string
}

export function ViewLogsButton({ reportScenario, targetProjectId }: ViewLogsButtonProps) {
  const [isModalOpen, setIsModalOpen] = useState(false)

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        className="flex items-center gap-2"
        onClick={() => setIsModalOpen(true)}
        disabled={!reportScenario}
      >
        <Eye className="size-4" />
        View Logs
      </Button>
      {reportScenario && (
        <TestCaseLogsModal
          open={isModalOpen}
          onOpenChange={setIsModalOpen}
          reportScenario={reportScenario}
          targetProjectId={targetProjectId}
        />
      )}
    </>
  )
}
