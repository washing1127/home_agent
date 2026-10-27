import {mentionsOperationStatus} from '../agent/reply-renderer';
/** Supplementary prose cannot replace the server-owned receipt or arithmetic. */
export function renderNutritionAdvice(value:string|undefined):string{
 const text=value?.normalize('NFKC').trim()??'';
 const verbs='(?:记录|保存|创建|新增|设定|设置|修改|删除|撤回|撤销|取消|登记|记下|记住|录入|存入|批准|暂停|恢复|更新|确认)';
 // Check operation claims, not ordinary words such as 已经偏多 or 更新鲜.
 const operation=new RegExp(`(?:已(?:经)?[^。！？;；\\n]{0,12}${verbs}|(?:我|我们|本轮|此次|本次)[^。！？;；\\n]{0,12}${verbs}|${verbs}(?:了|好了?|成功|失败|完成|完毕)|(?:提醒|闹钟)[^。！？;；\\n]{0,8}(?:生效|设置|创建)|\\b(?:recorded|saved|created|updated|scheduled|confirmed)\\b)`,'iu');
 const quantifiedNutrients=/(?:热量|能量|蛋白质|碳水|脂肪|钠|盐|energy|protein|carb|fat)(?:[（(][^）)]{0,10}[）)])?\s*(?:为|是|约|有|达到|达|共|[:：=])?\s*[0-9零一二两三四五六七八九十百千万半]/iu;
 const amounts=/(?:[0-9零一二两三四五六七八九十百千万半]).{0,12}(?:千卡|大卡|卡路里|毫克|克|kcal|calories|grams|\bmg\b|\bg\b)/iu;
 if(!text||text.length>600||operation.test(text)||amounts.test(text)||quantifiedNutrients.test(text)||mentionsOperationStatus(text)||/(?:receipt|object|member|confirmation|evidence)-[a-z0-9-]+|累计|合计|总计|本轮.{0,8}(?:没有|未).{0,8}(?:记录|保存)|(?:succeeded|needs_confirmation|failed_terminal)/iu.test(text))return '';
 return value!.trim();
}
