-- Late fees set by each library, fines on loans, membership renewal
-- requests, and the reader's class on their profile.
ALTER TABLE "Library" ADD COLUMN "lateFeePerDay" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Library" ADD COLUMN "lateFeeCap" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Membership" ADD COLUMN "renewalRequestedAt" DATETIME;
ALTER TABLE "Loan" ADD COLUMN "fine" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Loan" ADD COLUMN "finePaidAt" DATETIME;
ALTER TABLE "User" ADD COLUMN "className" TEXT;
