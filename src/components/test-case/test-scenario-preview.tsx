'use client'

import { useState } from 'react'
import CodeMirror, { EditorView } from '@uiw/react-codemirror'
import { langs } from '@uiw/codemirror-extensions-langs'
import { githubDark } from '@uiw/codemirror-theme-github'
import { Eye, EyeOff } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'

type TestScenarioPreviewProps = {
  title: string
  description?: string
  scenario: string
}

export function TestScenarioPreview({ title, description, scenario }: TestScenarioPreviewProps) {
  const [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <TooltipProvider delay={0}>
        <Tooltip>
          <TooltipTrigger
            render={
              <PopoverTrigger
                render={
                  <Button
                    className="relative z-30 size-10 rounded-full border-border bg-card text-foreground/80 shadow-none hover:border-border hover:bg-accent hover:text-primary"
                    type="button"
                    variant="outline"
                    size="icon"
                    aria-label={open ? 'Hide test scenario preview' : 'Show test scenario preview'}
                  >
                    {open ? <EyeOff /> : <Eye />}
                  </Button>
                }
              />
            }
          />
          <TooltipContent side="top" sideOffset={8}>
            {open ? 'Close Scenario Preview' : 'Open Scenario Preview'}
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
      <PopoverContent
        align="end"
        sideOffset={8}
        aria-label={title}
        className="max-h-[min(420px,70dvh,var(--available-height))] w-[min(28rem,calc(100vw-2rem))] overflow-auto p-0 [overflow-wrap:anywhere]"
      >
        <Card className="border-0 shadow-none">
          <CardHeader className="shrink-0 p-4">
            <CardTitle className="text-base text-primary">{title}</CardTitle>
            {description ? <CardDescription>{description}</CardDescription> : null}
          </CardHeader>
          <CardContent className="min-w-0 p-4 pt-0">
            <CodeMirror
              editable={false}
              value={scenario}
              onChange={() => {}}
              height="200px"
              extensions={[langs.feature(), EditorView.lineWrapping]}
              theme={githubDark}
            />
          </CardContent>
        </Card>
      </PopoverContent>
    </Popover>
  )
}
