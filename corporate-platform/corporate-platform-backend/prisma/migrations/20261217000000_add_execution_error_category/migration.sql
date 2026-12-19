-- AlterTable
ALTER TABLE "RetirementSchedule" ADD COLUMN "pausedReason" TEXT;

-- AlterTable
ALTER TABLE "ScheduleExecution" ADD COLUMN "errorCategory" TEXT;
