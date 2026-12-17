CREATE TABLE "SystemLog" (
  "id" TEXT NOT NULL,
  "level" TEXT NOT NULL DEFAULT 'ERROR',
  "source" TEXT NOT NULL DEFAULT 'CUSTOMER_SITE',
  "message" TEXT NOT NULL,
  "details" TEXT NOT NULL DEFAULT '',
  "reviewedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SystemLog_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "SystemLog_reviewedAt_createdAt_idx" ON "SystemLog"("reviewedAt", "createdAt");
