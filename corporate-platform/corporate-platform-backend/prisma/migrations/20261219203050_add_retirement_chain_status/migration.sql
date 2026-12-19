-- DropIndex
DROP INDEX "CreditReservation_creditId_expiresAt_idx";

-- AlterTable
ALTER TABLE "Retirement" ADD COLUMN     "chainStatus" TEXT NOT NULL DEFAULT 'simulated',
ADD COLUMN     "isSimulated" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "Session" ADD COLUMN     "deviceId" TEXT,
ADD COLUMN     "failedAttempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "lockedUntil" TIMESTAMP(3),
ADD COLUMN     "previousRefreshToken" TEXT;
