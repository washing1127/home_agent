import { reject } from '../members/rules';
export function assertCompositeMembers(relatedMembers: readonly string[], detailMembers: readonly string[]): void {
  if (!relatedMembers.length || new Set(relatedMembers).size !== relatedMembers.length || new Set(detailMembers).size !== detailMembers.length || detailMembers.some((id) => !relatedMembers.includes(id))) reject('INVALID_COMPOSITE_MEMBERS');
}
export function assertExpectedVersion(expected: number | undefined, actual: number): void {
  if (expected === undefined || expected !== actual) reject('VERSION_CONFLICT', 'conflict');
}
export function assertTemporalRange(time: { start?: string; end?: string }): void {
  if (time.start && time.end && Date.parse(time.end) < Date.parse(time.start)) reject('INVALID_TIME_RANGE');
}
