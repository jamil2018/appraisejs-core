/**
 * Find the approved step behind one executed operation. An approved step can become several consecutive
 * operations, so repeats are allowed only side by side. Every approved step must appear once, in its approved order.
 */
export function approvedStepAt<T extends { stepId: string }>(
  approved: readonly T[],
  operationStepIds: readonly string[],
  operationIndex: number,
): T | null {
  const order = operationStepIds.filter((stepId, index) => stepId !== operationStepIds[index - 1])
  if (order.length !== approved.length || order.some((stepId, index) => stepId !== approved[index]?.stepId)) return null
  if (new Set(order).size !== order.length) return null
  return approved.find(step => step.stepId === operationStepIds[operationIndex]) ?? null
}
