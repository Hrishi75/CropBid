-- When somebody pressed "Tell me when it's ready" on the AI card. Empty on
-- every row before this, and on anybody who has not asked or has changed
-- their mind.
ALTER TABLE "User" ADD COLUMN "aiPlanInterestAt" TIMESTAMP(3);
