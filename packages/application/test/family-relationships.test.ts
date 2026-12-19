import { expect, test } from 'vitest';
import { assertFamilyLinks, familyRelationships, FAMILY_TERMS } from '../src/agent/family-relationships';

type Person = Parameters<typeof familyRelationships>[0][number];
const person = (id: string, sex: Person['sex'], birthDate: string | null = null): Person =>
  ({ id, label: '成员' + id, sex, birthDate });
const parent = (subjectId: string, relativeId: string) => ({ subjectId, relativeId, kind: 'parent' as const });
const spouse = (subjectId: string, relativeId: string) => ({ subjectId, relativeId, kind: 'spouse' as const });
const members = [
  person('a', 'male'), person('b', 'female'), person('c', 'male', '2010-02-03'),
  person('d', 'female', '2012-04-05'), person('e', 'male'), person('f', 'female'),
];
const links = [spouse('b', 'a'), parent('a', 'c'), parent('b', 'c'), parent('a', 'd'),
  parent('b', 'd'), parent('e', 'a'), parent('f', 'b')];
const view = (actor: string) => familyRelationships(members, links, [], actor);
const as = (actor: string) => Object.fromEntries(view(actor).map(row => [row.id, row]));

test('a single relationship can be read in either direction from the current member’s perspective', () => {
  expect(as('a').b).toMatchObject({ relationship: '妻子', aliases: expect.arrayContaining(['配偶','老婆','媳妇']) });
  expect(as('b').a).toMatchObject({ relationship: '丈夫', aliases: expect.arrayContaining(['老公']) });
  expect(as('c').a).toMatchObject({ relationship: '父亲', aliases: expect.arrayContaining(['爸爸','我爸']) });
  expect(as('a').e?.aliases).toContain('我爸');
  expect(as('a').c?.aliases).toEqual(expect.arrayContaining(['孩子', '儿子']));
  expect(as('a').d?.aliases).toEqual(expect.arrayContaining(['孩子', '女儿','闺女']));
  expect(as('c').b?.aliases).toContain('我妈');
  expect(as('b').d?.aliases).not.toContain('老二');
  for (const member of members) {
    for (const row of view(member.id)) {
      for (const term of row.aliases ?? []) expect(FAMILY_TERMS).toContain(term);
    }
  }
});

test('shared parents imply siblings and dates only establish birth order when both are distinct', () => {
  expect(as('c').d?.aliases).toContain('妹妹');
  expect(as('d').c?.aliases).toContain('哥哥');
  const pair = [parent('a','c'), parent('a','d')];
  for (const date of [null, '2010-02-03']) {
    const family = [...members.slice(0,3),person('d','female',date)];
    const sister = familyRelationships(family,pair,[],'c')[3]!;
    expect(sister.relationship).toBe('兄弟姐妹');
    expect(sister.aliases).not.toContain('姐姐');
    expect(sister.aliases).not.toContain('妹妹');
  }
});

test('grandparent terms use the intermediate parent and target, never surnames or spousal links', () => {
  expect(as('d').e?.aliases).toContain('爷爷');
  expect(as('d').f?.aliases).toContain('外婆');
  expect(as('e').c?.aliases).toContain('孙子');
  expect(as('f').d?.aliases).toContain('外孙女');
  const unknown = familyRelationships([person('a',null), ...members.slice(1)],links,[],'c');
  expect(unknown[0]?.relationship).toBe('家长');
  expect(unknown[4]).toEqual({id:'e',label:'成员e'});
  const step = familyRelationships(members,[spouse('a','b'),parent('a','c')],[],'c');
  expect(step[1]).toEqual({ id:'b',label:'成员b' });
  expect(step[3]).toEqual({ id:'d',label:'成员d' });
});

test('names belong to one speaker and ambiguous aliases remain attached to both possible targets', () => {
  const names = [
    { speakerId:'a',targetId:'c',alias:'小宝' }, { speakerId:'a',targetId:'d',alias:'小宝' },
    { speakerId:'b',targetId:'c',alias:'小名' }, { speakerId:'a',targetId:'c',alias:'儿子' },
  ];
  const result = familyRelationships(members,links,names,'a');
  expect(result.filter(m => m.aliases?.includes('小宝')).map(m=>m.id)).toEqual(['c','d']);
  expect(result[2]?.aliases).not.toContain('小名');
  expect(result[2]?.aliases?.filter(a => a==='儿子')).toHaveLength(1);
  expect(view('a')[2]?.aliases).not.toContain('小宝');
  expect(result.map(({id,label})=>({id,label}))).toEqual(members.map(({id,label})=>({id,label})));
  expect(result.every(row => !('birthDate' in row) && !('sex' in row))).toBe(true);
});

test('missing or inactive people cannot supply indirect links or private aliases', () => {
  const visible = members.filter(m=>m.id!=='a');
  const aliases = [{speakerId:'a',targetId:'c',alias:'仅本人的称呼'}];
  expect(familyRelationships(visible,links,aliases,'c').find(m=>m.id==='e')).toEqual({id:'e',label:'成员e'});
  expect(familyRelationships(visible,links,aliases,'a')).toEqual(visible.map(({id,label})=>({id,label})));
});

test('the graph rejects self, duplicate, cyclic and conflicting links independent of insertion order', () => {
  expect(() => assertFamilyLinks(links)).not.toThrow();
  for (const invalid of [
    [parent('x','x')], [spouse('x','x')], [parent('x','y'),parent('x','y')],
    [spouse('x','y'),spouse('y','x')], [spouse('x','y'),spouse('z','x')],
    [parent('x','y'),parent('y','z'),parent('z','x')],
    [spouse('z','x'),parent('x','y'),parent('y','z')],
    [parent('x','y'),parent('x','z'),spouse('y','z')],
  ]) {
    expect(() => assertFamilyLinks(invalid)).toThrow('INVALID_FAMILY_LINKS');
    expect(() => assertFamilyLinks(invalid.reverse())).toThrow('INVALID_FAMILY_LINKS');
  }
});
