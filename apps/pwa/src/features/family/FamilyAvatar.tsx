import { Avatar } from '../chat/Avatar';
import type { FamilyMember } from './model';

export function FamilyAvatar({member}: {member:FamilyMember}) {
  const letters=Array.from(member.displayName);
  const initial=letters.length===2 && letters[0]==='小' ? letters[1] : letters[0];
  const tone=Number.parseInt(member.id.slice(-1),16)%4;
  return <div className="family-avatar" data-tone={tone}>
    <Avatar sender={{id:member.id,displayName:member.displayName,kind:'member',
      avatarUrl:member.avatarUrl??undefined, fallbackText:initial??'家'}} />
  </div>;
}
