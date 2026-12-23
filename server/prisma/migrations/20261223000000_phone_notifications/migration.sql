-- Phone notifications: where to send them, and which kinds a person wants.
-- Every existing row starts with no phone, order alerts on and offers off. The
-- unique index covers a column that is null everywhere, so it cannot fail.
ALTER TABLE "User" ADD COLUMN "pushToken" TEXT,
ADD COLUMN "pushUpdates" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN "pushOffers" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "pushOffersAt" TIMESTAMP(3);

CREATE UNIQUE INDEX "User_pushToken_key" ON "User"("pushToken");

-- What an admin sent to people who asked for offers.
CREATE TYPE "OfferAudience" AS ENUM ('EVERYONE', 'SHOPPERS', 'FARMS', 'SHOPS', 'WHOLESALERS', 'BUYERS');

CREATE TABLE "OfferBroadcast" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "audience" "OfferAudience" NOT NULL,
    "city" TEXT,
    "recipients" INTEGER NOT NULL,
    "sentById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OfferBroadcast_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "OfferBroadcast_createdAt_idx" ON "OfferBroadcast"("createdAt");
