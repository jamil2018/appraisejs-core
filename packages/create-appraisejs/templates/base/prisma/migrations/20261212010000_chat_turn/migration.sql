CREATE TABLE "ChatTurn" (
    "messageId" TEXT NOT NULL PRIMARY KEY,
    "conversationId" TEXT NOT NULL,
    "generation" TEXT NOT NULL,
    "active" TEXT,
    "state" TEXT NOT NULL CHECK ("state" IN ('reserved','dispatched','stopping','completed','cancelled','unknown','unsent')),
    "stopRequested" BOOLEAN NOT NULL DEFAULT false,
    "expiresAt" DATETIME NOT NULL,
    CHECK (("active" IS NOT NULL AND "active" = "conversationId" AND "state" IN ('reserved','dispatched','stopping'))
        OR ("active" IS NULL AND "state" IN ('completed','cancelled','unknown','unsent'))),
    CONSTRAINT "ChatTurn_conversationId_messageId_fkey" FOREIGN KEY ("conversationId","messageId")
        REFERENCES "ProjectConversationMessage" ("conversationId","id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "ChatTurn_active_key" ON "ChatTurn"("active");
CREATE UNIQUE INDEX "ChatTurn_conversationId_messageId_key" ON "ChatTurn"("conversationId","messageId");
