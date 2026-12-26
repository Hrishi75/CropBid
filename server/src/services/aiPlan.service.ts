// =============================================================================
// AI plan service: is it open, and who asked to be told
// =============================================================================
// "Tell me when it's ready" keeps one date on the account. Nothing sends that
// message yet: whoever launches the plan writes to everyone with a date here,
// once, and that is what the button promised. It is not consent to offers
// (User.pushOffers), so the date must not be used to send any.
// =============================================================================

import { prisma } from '../lib/prisma';
import { ApiError } from '../utils/ApiError';
import { aiFeaturesOpen } from '../utils/aiPlan';

export async function getAiPlan(userId: string) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { aiPlanInterestAt: true } });
  if (!user) throw new ApiError(404, 'User not found');
  return { open: aiFeaturesOpen(), interested: user.aiPlanInterestAt !== null };
}

export async function setAiPlanInterest(userId: string, interested: boolean) {
  // Asking twice keeps the first date: the condition makes a repeat a no-op.
  await prisma.user.updateMany({
    where: { id: userId, ...(interested ? { aiPlanInterestAt: null } : {}) },
    data: { aiPlanInterestAt: interested ? new Date() : null },
  });
  return getAiPlan(userId);
}
