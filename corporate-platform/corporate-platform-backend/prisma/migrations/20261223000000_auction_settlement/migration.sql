ALTER TABLE "Bid"
  ADD COLUMN "settlementStatus" TEXT NOT NULL DEFAULT 'pending',
  ADD COLUMN "settlementError" TEXT,
  ADD COLUMN "paymentId" TEXT,
  ADD COLUMN "notifiedAt" TIMESTAMP(3),
  ADD COLUMN "claimedAt" TIMESTAMP(3);

ALTER TABLE "Order" ADD COLUMN "bidId" TEXT;
CREATE UNIQUE INDEX "Order_bidId_key" ON "Order"("bidId");
ALTER TABLE "Order" ADD CONSTRAINT "Order_bidId_fkey"
  FOREIGN KEY ("bidId") REFERENCES "Bid"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "Auction" ADD COLUMN "clearingPrice" DOUBLE PRECISION, ADD COLUMN "totalSold" INTEGER;

-- Backfill aggregates for auctions settled before this migration.
UPDATE "Auction" a SET
  "totalSold" = COALESCE((SELECT SUM(b."quantity") FROM "Bid" b WHERE b."auctionId" = a."id" AND b."status" = 'accepted'), 0),
  "clearingPrice" = (SELECT MIN(b."bidPrice") FROM "Bid" b WHERE b."auctionId" = a."id" AND b."status" = 'accepted')
WHERE a."status" = 'settled';

ALTER TABLE "Auction" DROP COLUMN "winnerId", DROP COLUMN "finalPrice";
