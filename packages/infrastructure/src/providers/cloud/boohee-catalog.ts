import {Type,type Static} from '@sinclair/typebox';
import {parseOrThrow} from '@home-health/application';

const nutrient=(maximum:number)=>Type.Union([Type.Number({minimum:0,maximum}),Type.Null()]);
const CatalogFoodSchema=Type.Object({
 code:Type.String({minLength:1,maxLength:128,pattern:'\\S'}),name:Type.String({minLength:1,maxLength:300,pattern:'\\S'}),
 nutrients:Type.Object({energyKcal:nutrient(1000),proteinGrams:nutrient(100),fatGrams:nutrient(100),carbohydrateGrams:nutrient(100)},{additionalProperties:false}),
 units:Type.Array(Type.Object({name:Type.String({minLength:1,maxLength:40,pattern:'\\S'}),edibleGrams:Type.Union([Type.Number({exclusiveMinimum:0,maximum:100_000}),Type.Null()])},{additionalProperties:false}),{maxItems:64}),
},{additionalProperties:false});
const SearchCatalogSchema=Type.Array(CatalogFoodSchema,{maxItems:50});
export type BooheeCatalogFood=Static<typeof CatalogFoodSchema>;
export interface BooheeCatalogCache {
 get(key:string):Promise<unknown|undefined>;
 put(key:string,value:unknown,expiresAt:Date):Promise<void>;
}
/** No API envelope, credentials, user portions or household data can pass this boundary. */
export function parseBooheeCatalog(key:string,value:unknown):BooheeCatalogFood|BooheeCatalogFood[]{
 if(/^search:.{1,30}$/u.test(key))return parseOrThrow(SearchCatalogSchema,value);
 if(/^detail:.{1,128}$/u.test(key)){
  const food=parseOrThrow(CatalogFoodSchema,value);
  if(food.code!==key.slice(7))throw new Error('FOOD_CATALOG_IDENTITY_INVALID');
  return food;
 }
 throw new Error('FOOD_CATALOG_KEY_INVALID');
}
