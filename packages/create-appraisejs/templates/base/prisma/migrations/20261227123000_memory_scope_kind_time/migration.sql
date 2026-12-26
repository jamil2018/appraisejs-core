-- Keep historical source revisions out of scoped decision and retirement reads.
CREATE INDEX "memory_scope_kind_time" ON "ProjectMemoryRevision"("targetProjectId", "entitlement", "kind", "recordedAt");
