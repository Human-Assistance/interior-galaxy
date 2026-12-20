CREATE TABLE "BannerSlide" (
  "id" TEXT NOT NULL,
  "headline" TEXT NOT NULL,
  "subtitle" TEXT NOT NULL DEFAULT '',
  "buttonText" TEXT NOT NULL DEFAULT 'Explore Catalogue',
  "buttonLink" TEXT NOT NULL DEFAULT '/catalogue.html',
  "imageDataUrl" TEXT NOT NULL,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "sortOrder" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "BannerSlide_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "BannerSlide_active_sortOrder_idx" ON "BannerSlide"("active", "sortOrder");
