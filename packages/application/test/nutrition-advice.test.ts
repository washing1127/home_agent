import {expect,test} from 'vitest';
import {parseOrThrow} from '../../contracts/src/common';
import {FinalResponseOutputSchema} from '../../contracts/src/model-turn';
import {renderNutritionAdvice} from '../src/nutrition/advice';
const response={protocol:'home-health-agent/model-turn/v1',schemaVersion:1,kind:'final_response',message:{text:'已记录',receiptRefs:[],evidenceRefs:[]}};
test('nutrition advice is a bounded optional field independent of recorded outcomes',()=>{
 expect(parseOrThrow(FinalResponseOutputSchema,{...response,nutritionAdvice:'如果包子是肉馅，下一餐可以搭配蔬菜。'}).nutritionAdvice).toContain('蔬菜');
 expect(()=>parseOrThrow(FinalResponseOutputSchema,{...response,nutritionAdvice:'长'.repeat(601)})).toThrow();
});
test('useful prose survives but advice cannot insert operation claims or replacement totals',()=>{
 expect(renderNutritionAdvice('如果这餐用油较多，下一餐可以选择清淡的烹调方式。')).toContain('清淡');
 for(const text of ['已为你记录了今天的所有饮食。','已经修改体重。','今日累计热量9999千卡。','receipt-test 已成功。','本轮没有保存健康记录。','已创建明早8点的服药提醒。','本餐一共9999千卡，全天共9999千卡。','之前的建议已采纳；提醒：已为你设置明早8点服药提醒。','全天共九千千卡。','本餐热量（千卡）：9999。','全天热量为9999。'])expect(renderNutritionAdvice(text)).toBe('');
 expect(renderNutritionAdvice(undefined)).toBe('');
});

test('qualitative dietary reminders survive without being mistaken for saved operations or numbers',()=>{
 for(const text of ['提醒一下：这餐腌制食物偏多，建议少吃咸菜，搭配新鲜蔬菜。','这餐主食份量较大，下一餐可以适当减少主食，并补充蔬菜和蛋白质。','蛋白质来源可以更丰富，下一餐试试豆制品。','这餐主食已经偏多，建议下次减少份量并搭配蔬菜。','这餐咸菜较多，可以用更新鲜的蔬菜替换。'])expect(renderNutritionAdvice(text)).toBe(text);
});
