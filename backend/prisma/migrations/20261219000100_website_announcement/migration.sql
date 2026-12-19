CREATE TABLE "WebsiteAnnouncement" (
  "id" TEXT NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT false,
  "type" TEXT NOT NULL DEFAULT 'OFFER',
  "message" TEXT NOT NULL DEFAULT '',
  "linkText" TEXT NOT NULL DEFAULT '',
  "linkUrl" TEXT NOT NULL DEFAULT '',
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "WebsiteAnnouncement_pkey" PRIMARY KEY ("id")
);
