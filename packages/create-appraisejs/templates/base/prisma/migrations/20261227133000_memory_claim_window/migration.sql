-- Index the immutable ledger, including pre-upgrade decisions. Only opaque pointers
-- survive deletion of a successor. Deleting the claim itself cascades this row.
CREATE TABLE "ProjectMemoryClaim" (
    "sequence" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "revisionId" TEXT NOT NULL,
    "targetProjectId" TEXT NOT NULL,
    "entitlement" TEXT NOT NULL,
    "retired" BOOLEAN NOT NULL DEFAULT false,
    "aliasId" TEXT,
    CONSTRAINT "ProjectMemoryClaim_revisionId_fkey" FOREIGN KEY ("revisionId") REFERENCES "ProjectMemoryRevision" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "ProjectMemoryClaim_revisionId_key" ON "ProjectMemoryClaim"("revisionId");
CREATE INDEX "memory_claim_window" ON "ProjectMemoryClaim"("targetProjectId", "entitlement", "retired", "sequence");

-- One-time indexed join. A reviewed rename retires a second, differently
-- labeled candidate into the same successor. Revalidate both links on read.
CREATE TEMP TABLE "memory_retirements" AS
SELECT "sourceId", "revision", "targetProjectId", "entitlement"
FROM "ProjectMemoryRevision" WHERE "kind" = 'RETIREMENT';
CREATE UNIQUE INDEX "memory_old" ON "memory_retirements"("sourceId");
CREATE INDEX "memory_next" ON "memory_retirements"("revision");

INSERT INTO "ProjectMemoryClaim" ("revisionId", "targetProjectId", "entitlement", "retired", "aliasId")
SELECT r.id, r.targetProjectId, r.entitlement, t.sourceId IS NOT NULL,
  CASE WHEN r.authority = 'DIRECT' AND r.predecessor IS NOT NULL THEN (
    SELECT c.id FROM "memory_retirements" e JOIN "ProjectMemoryRevision" c ON c.id = e.sourceId
    WHERE e.revision = r.id AND c.id <> r.predecessor AND c.identity <> r.identity
      AND c.messageId = r.messageId AND c.authority = 'UNKNOWN'
      AND c.targetProjectId = r.targetProjectId AND c.entitlement = r.entitlement
    LIMIT 1
  ) END
FROM "ProjectMemoryRevision" r LEFT JOIN "memory_retirements" t
ON t.sourceId = r.id AND t.targetProjectId = r.targetProjectId AND t.entitlement = r.entitlement
WHERE r.kind IN ('ASSERTION', 'INFERENCE') ORDER BY r.rowid;
DROP TABLE "memory_retirements";

-- SQLite partial index. Keep the literal predicate in pendingLinks in sync.
CREATE INDEX "memory_review_source" ON "ProjectMemoryRevision"("targetProjectId","entitlement","sourceId")
WHERE "kind" IN ('CORRECTION','EXCEPTION','RECHECK','POSSIBLE_CHANGE','UNVERIFIED','CAPACITY');
