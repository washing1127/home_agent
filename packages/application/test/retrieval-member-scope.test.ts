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
