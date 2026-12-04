ALTER TABLE "ProjectConversation" ADD COLUMN "journeyDraftId" TEXT REFERENCES "QualityJourneyDraft"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE UNIQUE INDEX "ProjectConversation_journeyDraftId_key" ON "ProjectConversation"("journeyDraftId");
