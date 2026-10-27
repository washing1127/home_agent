/** Shared field vocabulary for saved, model-produced meal details. Values remain untrusted. */
export function dietFoodItems(root:Record<string,unknown>):unknown[]{
 const source=root.foods??root.items??root.food??root['食物']??root;
 return Array.isArray(source)?source:[typeof source==='string'?{...root,name:source}:source];
}
export function dietFoodName(item:Record<string,unknown>):unknown{return item.name??item.foodName??item.food_name??item.food??item['名称']??item['食物'];}
export function dietFoodAmount(item:Record<string,unknown>):unknown{return item.amount??item.quantity??item.portion??item.serving??item.servings??item.value??item['份量']??item['数量'];}
export function dietFoodUnit(item:Record<string,unknown>):unknown{return item.unit??item['单位'];}
