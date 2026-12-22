CREATE TABLE "GoogleDriveConnection" (
  "id" TEXT NOT NULL,
  "adminId" TEXT NOT NULL,
  "encryptedRefreshToken" TEXT NOT NULL,
  "tokenIv" TEXT NOT NULL,
  "tokenAuthTag" TEXT NOT NULL,
  "scope" TEXT NOT NULL DEFAULT 'https://www.googleapis.com/auth/drive.file',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "GoogleDriveConnection_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "GoogleDriveConnection_adminId_key" ON "GoogleDriveConnection"("adminId");
