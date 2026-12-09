import {sql,type Kysely} from 'kysely';
import {parseBooheeCatalog,type BooheeCatalogCache} from '../providers/cloud/boohee-catalog';
import type {DatabaseSchema} from './schema';

const provider='boohee-food-search-detail-v1';
function validKey(key:string){if(!/^(?:search:.{1,30}|detail:.{1,128})$/u.test(key))throw new Error('FOOD_CATALOG_KEY_INVALID');}
/** Public reference data only. Nutrition for a person's meal lives in the separate snapshot store. */
export function createFoodCatalogCacheStore(database:Kysely<DatabaseSchema>):BooheeCatalogCache{
 return {
  async get(key){
   validKey(key);
   return database.transaction().execute(async tx=>{
    await sql`SET LOCAL statement_timeout='5000'`.execute(tx);
    const row=(await sql<{catalog_json:unknown}>`SELECT catalog_json FROM food_catalog_cache WHERE provider=${provider} AND cache_key=${key} AND expires_at>now()`.execute(tx)).rows[0];
    if(!row)return undefined;
    try{const value=parseBooheeCatalog(key,row.catalog_json);return Array.isArray(value)&&!value.length?undefined:value;}catch{return undefined;}
   });
  },
  async put(key,value,expiresAt){
   validKey(key);const parsed=parseBooheeCatalog(key,value);
   if(Array.isArray(parsed)&&!parsed.length)return;
   const timestamp=expiresAt.getTime(),now=Date.now();
   if(!Number.isFinite(timestamp)||timestamp<=now||timestamp>now+31*86_400_000)throw new Error('FOOD_CATALOG_EXPIRY_INVALID');
   const serialized=JSON.stringify(parsed);if(Buffer.byteLength(serialized,'utf8')>1_048_576)throw new Error('FOOD_CATALOG_SIZE_INVALID');
   await database.transaction().execute(async tx=>{
    await sql`SET LOCAL statement_timeout='5000'`.execute(tx);
    await sql`INSERT INTO food_catalog_cache(provider,cache_key,catalog_json,expires_at)
     VALUES(${provider},${key},${serialized}::jsonb,${expiresAt})
     ON CONFLICT(provider,cache_key) DO UPDATE SET catalog_json=excluded.catalog_json,cached_at=now(),expires_at=excluded.expires_at`.execute(tx);
   });
  },
 };
}
