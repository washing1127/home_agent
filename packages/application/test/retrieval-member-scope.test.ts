import {expect,test} from 'vitest';
import {RetrievalPlanner,resolveMemberScope} from '../src/retrieval/planner';
const input={householdId:'family',actorMemberId:'adult',members:[{id:'admin',label:'家庭管理员'},{id:'child',label:'家庭测试儿童'},{id:'adult',label:'成年成员乙'}],now:new Date('2026-12-03T04:00:00Z')};
const scope=(queryText:string)=>resolveMemberScope({...input,queryText});
test.each([
 ['儿童最近怎样？',['child']],['家庭管理员最近咋样？',['admin']],['管理员最近咋样？',['admin']],
 ['我最近怎么样',['adult']],['其他成员怎么样最近',['admin','child']],['全家最近怎么样',['admin','child','adult']],
 ['我和儿童最近怎么样',['adult','child']],['我和其他成员最近怎么样',['admin','child','adult']],['我家儿童最近怎么样',['child']],['帮我看看儿童的体重',['child']],['我想问管理员最近怎样',['admin']],
 ['除了我，其他成员最近怎么样',['admin','child']],['不是我，是儿童最近怎么样',['child']],
 ['最近体重怎么样',['adult']],['请结合今天的睡眠、体重和早餐给综合建议',['adult']],
] as const)('resolves household scope: %s',(queryText,ids)=>{expect(scope(queryText)).toMatchObject({status:'resolved',targetMemberIds:ids});expect(new RetrievalPlanner().plan({...input,queryText}).targetMemberIds).toEqual(ids);});
test('ambiguous short name does not silently select the actor or every matching member',()=>{
 const result=resolveMemberScope({...input,members:[...input.members,{id:'child2',label:'另一位儿童'}],queryText:'儿童最近怎么样'});
 expect(result).toMatchObject({status:'ambiguous',targetMemberIds:[],requestedTerms:['儿童']});
});
test('unknown explicit person is unresolved instead of falling back to actor',()=>{expect(scope('小明最近怎么样')).toMatchObject({status:'unresolved',targetMemberIds:[],requestedTerms:['小明']});});
test('mixed known and unknown target does not quietly omit the unknown person',()=>{expect(scope('儿童和小明最近怎么样')).toMatchObject({status:'unresolved',targetMemberIds:[]});});
test('full name wins over another member whose label is its prefix',()=>{
 expect(resolveMemberScope({...input,members:[{id:'one',label:'成员'},{id:'two',label:'成员乙'}],queryText:'成员乙最近怎样'})).toMatchObject({status:'resolved',targetMemberIds:['two']});
});
test('unsupported negated target is unresolved instead of selecting the negated member',()=>{expect(scope('不要查儿童的体重')).toMatchObject({status:'unresolved',targetMemberIds:[]});});

test.each(['我吃了两个包子','我喝了一杯牛奶','我睡了七小时','我的体重是64公斤'])('ordinary self-report keeps own retrieval: %s',query=>{expect(scope(query)).toMatchObject({status:'resolved',targetMemberIds:['adult']});});
test.each(['想知道家庭管理员最近怎么样','能告诉我家庭测试儿童的体重吗','今天帮家庭测试儿童记录体重17公斤'])('embedded full household name remains retrievable: %s',query=>{const id=query.includes('家庭管理员')?'admin':'child';expect(scope(query)).toMatchObject({status:'resolved',targetMemberIds:[id]});});
test('embedded full name does not hide another explicitly requested unknown person',()=>{expect(scope('家庭管理员和小明最近怎样')).toMatchObject({status:'unresolved',targetMemberIds:[]});});

test.each(['那我呢？','那我自己有必要吃吗','那我还需要补充嘛','我也要吃吗？'])('explicit personal follow-up resolves only the operator: %s',text=>{
 expect(scope(text)).toMatchObject({status:'resolved',targetMemberIds:['adult']});
});
test('a follow-up about someone else does not inherit a personal scope',()=>{
 expect(scope('那我家儿童有必要吃吗').targetMemberIds).toEqual(['child']);
 expect(scope('有必要吃吗').targetMemberIds).toEqual([]);
 expect(scope('那我需要给她吃吗').targetMemberIds).not.toEqual(['adult']);
});

test('a product question does not become a member lookup',()=>{
 expect(scope('核桃油有什么优点？')).toMatchObject({requestedTerms:[],targetMemberIds:[]});
 expect(scope('核桃油有什么优点？如果我每天吃坚果，还有必要喝油吗？')).toMatchObject({targetMemberIds:['adult'],requestedTerms:['自己']});
 expect(scope('小明有什么症状？')).toMatchObject({status:'unresolved',requestedTerms:['小明']});
});

const family: Parameters<typeof resolveMemberScope>[0]['members'] = [
  { id: 'adult', label: '林文' },
  { id: 'parent', label: '林海', relationship: '父亲', aliases: ['父亲', '爸爸','我爸'] },
  { id: 'spouse', label: '陈雨', relationship: '妻子', aliases: ['老婆','孩子妈','孩子他妈','妻子'] },
  { id: 'first', label: '小明', relationship: '儿子', aliases: ['孩子','儿子','老大','明仔'] },
];
const brothers = [...family, { id: 'second', label: '小亮', relationship: '儿子', aliases: ['孩子','儿子','老二'] }];
const kin = (queryText:string, members = family) => resolveMemberScope({ ...input, members, queryText });

test.each([
  ['我爸最近血压怎样', ['parent']],
  ['帮我记一下儿子今天体重25公斤', ['first']],
  ['今天帮我家老大记一下体温', ['first']],
  ['我老婆今天头疼', ['spouse']],
  ['孩子他妈昨天吃了什么', ['spouse']],
  ['我和我老婆昨天睡得好吗', ['adult', 'spouse']],
  ['我们两口子最近睡眠怎么样', ['adult', 'spouse']],
  ['老大和我爸的体重是多少', ['first', 'parent']],
  ['陈雨和儿子最近情况', ['spouse', 'first']],
  ['不是我爸，是明仔体重25公斤', ['first']],
] as const)('resolves kinship from the operator roster: %s', (query, ids) => {
  expect(kin(query)).toMatchObject({kinship:true,status:'resolved',targetMemberIds:ids});
  expect(new RetrievalPlanner().plan({...input, members:family, queryText:query}).targetMemberIds).toEqual(ids);
});

test.each(['儿子今天体重25公斤','老婆和儿子最近怎么样','帮我记一下孩子今天早餐吃了鸡蛋'])('shared kinship is ambiguous: %s', query => {
  expect(kin(query, brothers)).toMatchObject({kinship:true,status:'ambiguous',targetMemberIds:[]});
});
test('a specific name can narrow a shared kinship term, but a conflicting name cannot', () => {
  expect(kin('儿子小亮体重25公斤', brothers)).toMatchObject({kinship:true,status:'resolved',targetMemberIds:['second']});
  expect(kin('儿子林海体重25公斤', brothers)).toMatchObject({kinship:true,status:'unresolved',targetMemberIds:[]});
});
test('an alias collision with a different full name never selects the first match', () => {
  const members = [...family,{id:'other',label:'明仔'}];
  expect(kin('明仔今天体温多少', members)).toMatchObject({kinship:true,status:'ambiguous',targetMemberIds:[]});
});
test.each(['帮我记一下女儿今天体重25公斤','我妹妹最近长高了吗','别查我爸的体重','老婆和小王最近怎么样','我爸和我妈的近况','老婆的爸爸最近怎样','我家老二身高多少'])('unresolved relative never silently becomes the actor: %s', query => {
  expect(kin(query)).toMatchObject({kinship:true,status:'unresolved',targetMemberIds:[]});
});
test('a couple requires a spouse, not a guessed second adult', () => {
  expect(kin('我们两口子的饮食记录',family.filter(m=>m.id!=='spouse'))).toMatchObject({kinship:true,status:'unresolved',targetMemberIds:[]});
});
test('family words in food names and general questions do not trigger the kinship resolver', () => {
  expect(kin('我吃了一个老婆饼')).toMatchObject({targetMemberIds:['adult']});
  expect(kin('老婆饼有多少热量').kinship).toBeUndefined();
  expect(kin('父子关系是什么').kinship).toBeUndefined();
});

test('never omit unknown or alternative people from coordinated requests', () => {
  for (const query of ['老婆和小王和儿子的睡眠','儿子或我爸发烧了','老婆和我家小王的体温','朋友的儿子体重25公斤','她的爸爸血压高吗']) {
    expect(kin(query)).toMatchObject({kinship:true,status:'unresolved',targetMemberIds:[]});
  }
  expect(kin('爸爸、我和我老婆的近况').targetMemberIds).toEqual(['parent','adult','spouse']);
  expect(kin('老婆和我的睡眠记录').targetMemberIds).toEqual(['spouse','adult']);
});
test('an explicitly assigned short name also resolves with a possessive prefix', () => {
  expect(kin('我爸体重多少', [{id:'p',label:'小陈',aliases:['爸']}])).toMatchObject({kinship:true,targetMemberIds:['p']});
  expect(kin('我妈妈的体重', [{id:'p',label:'小陈',aliases:['妈妈']}])).toMatchObject({kinship:true,targetMemberIds:['p']});
});
test('a food name does not match a roster label even in a household without configured links', () => {
  expect(kin('我今天吃了老婆饼',[{id:'adult',label:'林文'},{id:'spouse',label:'老婆'}]).targetMemberIds).toEqual(['adult']);
});
