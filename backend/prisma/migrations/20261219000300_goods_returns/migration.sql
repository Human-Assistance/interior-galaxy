CREATE TABLE "GoodsReturn" (
  "id" TEXT NOT NULL,
  "returnNumber" TEXT NOT NULL,
  "originalBillId" TEXT NOT NULL,
  "originalInvoiceNumber" TEXT NOT NULL,
  "customerName" TEXT NOT NULL,
  "items" JSONB NOT NULL,
  "totalPaise" INTEGER NOT NULL,
  "reason" TEXT NOT NULL DEFAULT '',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "GoodsReturn_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "GoodsReturn_returnNumber_key" ON "GoodsReturn"("returnNumber");
CREATE INDEX "GoodsReturn_originalBillId_createdAt_idx" ON "GoodsReturn"("originalBillId", "createdAt");
