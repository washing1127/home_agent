import type { FamilyRequest, FamilyView } from '@home-health/contracts';

export type FamilySnapshot = FamilyView;
export type FamilyMember = FamilySnapshot['members'][number];
export type Relation = FamilySnapshot['relationships'][number];
export type Alias = FamilySnapshot['aliases'][number];
export type FamilyAction = FamilyRequest['action'];
export type FamilyScreen = {
  tab:'members'|'relations'|'aliases';
  title?:string;
  mode?:string;
  memberId?:string;
  index?:number;
};
export interface FamilyPanelProps {
  family: FamilySnapshot;
  screen: FamilyScreen;
  busy: boolean;
  offline: boolean;
  today: string;
  back: () => void;
  go: (next: FamilyScreen) => void;
  save: (action: FamilyAction) => Promise<boolean>;
  saveAvatar: (memberId: string, blob: Blob) => Promise<boolean>;
}

export function todayIn(timeZone: string, now = new Date()): string {
  return new Intl.DateTimeFormat('sv-SE', {timeZone,year:'numeric',month:'2-digit',day:'2-digit'}).format(now);
}

export function ageOn(birthDate: string | null, today: string): number | null {
  if (!birthDate || birthDate > today) return null;
  const years = Number(today.slice(0,4)) - Number(birthDate.slice(0,4));
  return years - Number(today.slice(5) < birthDate.slice(5));
}

export function memberLabel(family: FamilySnapshot, id: string) {
  const member = family.members.find(item => item.id === id);
  if (!member) return '成员已不可用';
  const same = family.members.filter(item => item.displayName === member.displayName);
  if (same.length === 1) return member.displayName;
  const hint = (m: FamilyMember) => m.username || (m.preferredName !== m.displayName && m.preferredName) || m.birthDate;
  const value = hint(member);
  const unique = value && same.filter(item => hint(item) === value).length === 1;
  return member.displayName + '（' + (unique ? value : '同名成员 ' + (same.indexOf(member)+1)) + '）';
}
