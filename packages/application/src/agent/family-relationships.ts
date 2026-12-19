type Member = { id: string; label: string; sex: 'male' | 'female' | null; birthDate: string | null };
type Link = { subjectId: string; relativeId: string; kind: 'parent' | 'spouse' };
type Alias = { speakerId: string; targetId: string; alias: string };
type Relative = { id: string; label: string; aliases?: string[]; relationship?: string };

// A generic term remains on every matching relative, so the resolver can detect collisions.
const terms = {
  家长: ['家长'], 父亲: ['父亲','爸爸','我爸','家长'], 母亲: ['母亲','妈妈','我妈','家长'],
  孩子: ['孩子','子女'], 儿子: ['儿子','孩子','子女'], 女儿: ['女儿','闺女','孩子','子女'],
  配偶: ['配偶','爱人','伴侣'], 丈夫: ['丈夫','老公','配偶','爱人','伴侣'], 妻子: ['妻子','老婆','媳妇','配偶','爱人','伴侣'],
  兄弟姐妹: ['兄弟姐妹'], 哥哥: ['哥哥','我哥','兄弟姐妹'], 弟弟: ['弟弟','我弟','兄弟姐妹'],
  姐姐: ['姐姐','我姐','兄弟姐妹'], 妹妹: ['妹妹','我妹','兄弟姐妹'],
  祖父母: ['祖父母'], 爷爷: ['爷爷','祖父','祖父母'], 奶奶: ['奶奶','祖母','祖父母'],
  外祖父母: ['外祖父母'], 外公: ['外公','姥爷','外祖父','外祖父母'], 外婆: ['外婆','姥姥','外祖母','外祖父母'],
  孙辈: ['孙辈'], 孙子: ['孙子','孙辈'], 孙女: ['孙女','孙辈'],
  外孙: ['外孙','孙辈'], 外孙女: ['外孙女','孙辈'],
};
export const FAMILY_TERMS: readonly string[] = [...new Set(Object.values(terms).flat())];

function graph(links: readonly Link[]) {
  const parents = new Map<string, Set<string>>();
  const partners = new Map<string,string>();
  function invalid(): never { throw new Error('INVALID_FAMILY_LINKS'); }
  for (const { subjectId: a, relativeId: b, kind } of links) {
    if (!a || !b || a === b) invalid();
    if (kind === 'parent') {
      const group = parents.get(b) ?? new Set<string>();
      if (group.has(a)) invalid();
      parents.set(b, group.add(a));
    } else if (kind === 'spouse') {
      if (partners.has(a) || partners.has(b)) invalid();
      partners.set(a, b);
      partners.set(b, a);
    } else invalid();
  }
  const parentsOf = (id: string) => [...(parents.get(id) ?? [])];
  const sharedParent = (a: string, b: string) => parentsOf(a).some(p => parents.get(b)?.has(p));
  return { parents, partners, parentsOf, sharedParent };
}

/** Validate the complete household graph, with one parent → child row and one undirected spouse row. */
export function assertFamilyLinks(links: readonly Link[]): void {
  const { parents, partners, parentsOf, sharedParent } = graph(links);
  for (const child of parents.keys()) {
    const partner = partners.get(child);
    if (partner && sharedParent(child, partner)) throw new Error('INVALID_FAMILY_LINKS');
    const ancestors = new Set(parentsOf(child));
    for (const ancestor of ancestors) {
      if (ancestor === child || ancestor === partner) throw new Error('INVALID_FAMILY_LINKS');
      for (const id of parentsOf(ancestor)) ancestors.add(id);
    }
  }
}

/** Input roster contains only active members of the operator's household. Do not send dates or sex to the model. */
export function familyRelationships(
  members: readonly Member[], links: readonly Link[], names: readonly Alias[], actorId: string,
): Relative[] {
  const roster = new Map(members.map(member => [member.id, member]));
  const actor = roster.get(actorId);
  if (!actor) return members.map(({ id, label }) => ({ id, label }));
  const { parents, partners, parentsOf, sharedParent } = graph(
    links.filter(l => roster.has(l.subjectId) && roster.has(l.relativeId)),
  );
  function relationshipTo(me: Member, target: Member): keyof typeof terms | undefined {
    const { id, sex } = target;
    if (me.id === id) return;
    if (partners.get(me.id) === id) return sex === 'male' ? '丈夫' : sex === 'female' ? '妻子' : '配偶';
    if (parents.get(me.id)?.has(id)) return sex === 'male' ? '父亲' : sex === 'female' ? '母亲' : '家长';
    if (parents.get(id)?.has(me.id)) return sex === 'male' ? '儿子' : sex === 'female' ? '女儿' : '孩子';
    if (sharedParent(me.id, id)) {
      if (!sex || !me.birthDate || !target.birthDate || me.birthDate === target.birthDate) return '兄弟姐妹';
      // Dates are validated calendar dates in YYYY-MM-DD form.
      if (me.birthDate > target.birthDate) return sex === 'male' ? '哥哥' : '姐姐';
      return sex === 'male' ? '弟弟' : '妹妹';
    }
    const viaParent = parentsOf(me.id).filter(p => parents.get(p)?.has(id));
    if (viaParent.length === 1) {
      const side = roster.get(viaParent[0]!)?.sex;
      if (side === 'male') return sex === 'male' ? '爷爷' : sex === 'female' ? '奶奶' : '祖父母';
      if (side === 'female') return sex === 'male' ? '外公' : sex === 'female' ? '外婆' : '外祖父母';
    }
    const viaChild = parentsOf(id).filter(p => parents.get(p)?.has(me.id));
    if (viaChild.length) {
      const side = viaChild.length === 1 ? roster.get(viaChild[0]!)?.sex : null;
      if (!side || !sex) return '孙辈';
      if (side === 'male') return sex === 'male' ? '孙子' : '孙女';
      return sex === 'male' ? '外孙' : '外孙女';
    }
  }
  return members.map(member => {
    const { id, label } = member;
    const relationship = relationshipTo(actor, member);
    const aliases = new Set(relationship ? terms[relationship] : []);
    for (const name of names) {
      if (name.speakerId === actorId && name.targetId === id && name.alias.trim()) aliases.add(name.alias.trim());
    }
    return { id, label, ...(relationship ? { relationship } : {}), ...(aliases.size ? { aliases: [...aliases] } : {}) };
  });
}
