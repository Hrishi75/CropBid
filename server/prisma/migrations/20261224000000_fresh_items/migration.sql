-- CropBid's own Fresh items (services/fresh.service.ts). Three nullable columns,
-- null on every existing lot, and one unique index that nulls never collide in,
-- so nothing already in the table can fail it and the API still running while
-- this applies does not notice.
ALTER TABLE "Listing" ADD COLUMN "freshKey" TEXT,
ADD COLUMN "freshDailyKg" DOUBLE PRECISION,
ADD COLUMN "freshDay" TEXT;

CREATE UNIQUE INDEX "Listing_farmerId_location_freshKey_key" ON "Listing"("farmerId", "location", "freshKey");
