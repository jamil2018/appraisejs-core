import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'

export const DataCardGrid = ({ children }: { children: React.ReactNode }) => {
  return (
    <Card className="border-border/60">
      <CardHeader className="relative px-4 pb-3 pt-4">
        <CardTitle className="text-base font-semibold text-foreground">Workspace inventory</CardTitle>
      </CardHeader>
      <CardContent className="relative grid grid-cols-1 items-stretch gap-2 px-4 pb-4 pt-0 min-[420px]:grid-cols-3">
        {children}
      </CardContent>
    </Card>
  )
}
