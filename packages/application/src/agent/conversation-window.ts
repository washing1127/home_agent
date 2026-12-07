/** Keep consecutive user messages and their following assistant replies together. */
export function dialogueGroups<T extends {role:'user'|'assistant'}>(messages: readonly T[]): T[][] {
  const groups:T[][]=[];
  for(const message of messages){
    const last=groups.at(-1);
    if(message.role==='user'&&(!last||last.at(-1)?.role==='assistant'))groups.push([message]);
    else if(last)last.push(message);
    // A database window may begin halfway through an old turn. Do not retain its orphan replies.
  }
  return groups;
}
