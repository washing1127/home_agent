/** Only a complete, first-person text instruction may change a speaker's aliases. */
export function personalAlias(text: string) {
  const line = text.normalize('NFKC').trim();
  const confirmed = /^(确认称呼|取消称呼)\s*:\s*([\p{L}\p{N}·_-]{1,24})\s*=\s*([\p{L}\p{N}·_-]{1,64})[。.]?$/u.exec(line);
  if (confirmed) return { mode: confirmed[1] === '确认称呼' ? 'add' as const : 'remove' as const,
    alias: confirmed[2]!, name: confirmed[3]! };
  const proposal = /^以后我(?:说|叫|提到)[“「"]?([\p{L}\p{N}·_-]{1,24})[”」"]?[, ]*(?:就是|指的是|是指)[“「"]?([\p{L}\p{N}·_-]{1,64})[”」"]?[。.]?$/u.exec(line);
  if (proposal) return {mode: 'preview' as const, alias: proposal[1]!, name: proposal[2]!};
  if (/^(?:确认|取消)称呼/u.test(line)) return { mode:'help' as const };
}

export type AliasResult = 'saved' | 'removed' | 'invalid' | 'conflict' | 'limit' | 'absent';
export const aliasReply: Record<AliasResult, string> = {
  saved:'已保存你的个人称呼，只对你生效。其他家人的叫法没有改变。',
  removed:'已取消你的这个个人称呼。已登记的亲属关系保持不变。',
  absent:'你没有为这位成员设置过这个个人称呼。',
  invalid:'没有修改称呼。请填写另一位家庭成员的准确姓名，称呼里不要用人称代词或标点。',
  conflict:'这个称呼已经指向其他家人了。请换个称呼，或先取消原来的叫法。',
  limit:'个人称呼已满 32 个，请先取消一个再添加。',
};
