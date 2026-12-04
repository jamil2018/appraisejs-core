import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { cn } from '@/lib/utils'

const metricStyles: Record<
  string,
  {
    dot: string
    value: string
  }
> = {
  'Total Tests': {
    dot: 'bg-muted-foreground',
    value: 'text-foreground',
  },
  Passed: {
    dot: 'bg-success',
    value: 'text-success',
  },
  Failed: {
    dot: 'bg-danger',
    value: 'text-danger',
  },
  Untested: {
    dot: 'bg-muted-foreground',
    value: 'text-foreground',
  },
}

const ReportMetricCard = ({ title, value }: { title: string; value: string }) => {
  const styles = metricStyles[title] ?? {
    dot: 'bg-muted-foreground',
    value: 'text-foreground',
  }

  return (
    <Card className="min-w-0 overflow-hidden rounded-xl shadow-none">
      <CardHeader className="p-4 pb-2">
        <div className="flex items-center gap-2">
          <span aria-hidden="true" className={cn('size-1.5 rounded-full', styles.dot)} />
          <CardTitle className="text-sm font-medium text-muted-foreground">{title}</CardTitle>
        </div>
      </CardHeader>

      <CardContent className="p-4 pt-0">
        <div className={cn('text-2xl font-semibold tabular-nums tracking-tight', styles.value)}>{value}</div>
      </CardContent>
    </Card>
  )
}

export default ReportMetricCard
