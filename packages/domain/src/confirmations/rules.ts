import { reject } from '../members/rules';
export const decisionStatuses = { approve: 'confirmed', modify: 'modified', reject: 'rejected' } as const;
export function assertPendingConfirmation(status: string, expiresAt: Date | null, now: Date): void {
  if (status !== 'pending' || (expiresAt !== null && expiresAt <= now)) reject('CONFIRMATION_NOT_PENDING', 'conflict');
}
