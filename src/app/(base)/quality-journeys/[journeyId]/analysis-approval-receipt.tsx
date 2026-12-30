import { analysisApprovalReceiptText } from '@/lib/conversation/analysis-review'

export function AnalysisApprovalReceipt({ revision }: { revision: number }) {
  return <p className="text-sm text-success">{analysisApprovalReceiptText(revision)}</p>
}
