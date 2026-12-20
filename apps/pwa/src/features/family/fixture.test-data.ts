import type { FamilyMember, FamilySnapshot } from './model';

export function familyFixture(): FamilySnapshot {
  const members:FamilyMember[] = ['张三','李四','小明','小雨','王五'].map((displayName,i)=>({
    id:'018f0f65-5c14-7d0e-8000-00000000001'+i, displayName,
    preferredName: i===0?'老张':displayName, status:i===4?'inactive':'active', role:i===0?'admin':'member',
    username:['zhangsan','lisi',null,null,'wangwu'][i]??null,kind:i===2||i===3?'managed':'login_capable',
    avatarUrl:null, sex:i===1||i===3?'female':'male',
    birthDate:['1988-05-16','1990-09-10','2015-02-03','2020-10-09'][i]??null,
  }));
  const [a,b,c,d] = members.map(m=>m.id) as [string,string,string,string];
  return {schemaVersion:1,version:'1',operatorId:a,members,
    relationships:[
      {subjectId:a,relativeId:c,kind:'parent'}, {subjectId:b,relativeId:c,kind:'parent'},
      {subjectId:a,relativeId:b,kind:'spouse'}, {subjectId:a,relativeId:d,kind:'parent'},
    ],
    aliases:[{speakerId:a,targetId:c,alias:'老大'},{speakerId:b,targetId:c,alias:'宝贝'},{speakerId:c,targetId:a,alias:'爸爸'}],
    derived:[{subjectId:c,relativeId:d,label:'哥哥'},{subjectId:d,relativeId:c,label:'妹妹'}],
  };
}
