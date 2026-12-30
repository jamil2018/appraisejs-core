/** Deleting something that has run hides it instead, so the results it produced stay readable. */
export const archivedNow = () => ({ archivedAt: new Date(), archiveVersion: { increment: 1 } })
