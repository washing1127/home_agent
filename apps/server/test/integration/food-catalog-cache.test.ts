import {afterAll,beforeAll,beforeEach,expect,test,vi} from 'vitest';
import {createDatabase,type Database,BooheeFoodDatabaseProvider} from '@home-health/infrastructure';
import {createTestDatabase,migrateTestDatabase,resetTestDatabase,closeTestDatabase,type TestDatabaseContext} from '@home-health/test-support';

let context:TestDatabaseContext,database:Database;
beforeAll(async()=>{context=await createTestDatabase();await migrateTestDatabase(context);database=createDatabase(process.env.TEST_DATABASE_URL!);});
beforeEach(async()=>{await resetTestDatabase(context);});
afterAll(async()=>{await database?.close();if(context)await closeTestDatabase(context);});
const attempt=()=>({householdId:'018f0f4d-7b35-7cc0-9d39-01b718eef001',configSnapshotId:'test',purpose:'catalog-cache-test',idempotencyKey:'test',deadlineAt:'2099-01-01T00:00:00Z',signal:new AbortController().signal,trace:{requestId:'test'},providerCallId:'018f0f4d-7b35-7cc0-9d39-01b718eef002',attemptNo:1});
const reference={code:'fictional-rice',name:'虚构米饭',nutrients:{energyKcal:116,proteinGrams:2.6,fatGrams:0.3,carbohydrateGrams:25.7},units:[]};
const meal={foodName:'虚构米饭',amount:200,unit:'克'};
const apiResponse=()=>new Response(JSON.stringify({code:0,data:{foods:[{code:reference.code,name:reference.name,calories:116,protein:2.6,fat:0.3,carbohydrate:25.7}]}}));
const make=(fetch:typeof globalThis.fetch)=>new BooheeFoodDatabaseProvider({instanceName:'fictional-boohee',apiKey:{reveal:()=> 'fictional-key'},catalogCache:database.foodCatalogCache,fetch});

test('public catalog survives database/client recreation and reuses only per-100g reference data',async()=>{
 const fetcher=vi.fn(async()=>apiResponse());
 expect(await make(fetcher).analyzeMeal(meal,attempt())).toMatchObject({ok:true,value:{energyKcal:232}});
 await database.close();database=createDatabase(process.env.TEST_DATABASE_URL!);
 const offline=vi.fn(async()=>{throw new Error('network unavailable');});
 expect(await make(offline).analyzeMeal({...meal,amount:100},attempt())).toMatchObject({ok:true,value:{energyKcal:116}});
 expect(fetcher).toHaveBeenCalledTimes(1);expect(offline).not.toHaveBeenCalled();
 const rows=(await context.query('SELECT provider,cache_key,catalog_json FROM food_catalog_cache')).rows;
 expect(rows).toHaveLength(1);expect(rows[0]?.catalog_json).toEqual([reference]);
 expect(JSON.stringify(rows)).not.toMatch(/fictional-key|householdId|amount|idempotencyKey/);
});

test('expired or malformed persisted entries are misses and recover through validated lookup',async()=>{
 await database.foodCatalogCache.put('search:虚构米饭',[reference],new Date(Date.now()+86_400_000));
 await context.query("UPDATE food_catalog_cache SET cached_at=now()-interval '2 days',expires_at=now()-interval '1 day'");
 expect(await database.foodCatalogCache.get('search:虚构米饭')).toBeUndefined();
 const fetcher=vi.fn(async()=>apiResponse());expect(await make(fetcher).analyzeMeal(meal,attempt())).toMatchObject({ok:true});
 await context.query("UPDATE food_catalog_cache SET catalog_json=$1::jsonb",[JSON.stringify([{...reference,householdId:'not-public'}])]);
 expect(await database.foodCatalogCache.get('search:虚构米饭')).toBeUndefined();
 expect(await make(fetcher).analyzeMeal(meal,attempt())).toMatchObject({ok:true,value:{energyKcal:232}});expect(fetcher).toHaveBeenCalledTimes(2);
});

test('store rejects private/invalid payloads, invalid detail identities and invalid expiration',async()=>{
 await expect(database.foodCatalogCache.put('search:虚构米饭',[{...reference,amount:200}],new Date(Date.now()+1000))).rejects.toThrow();
 await expect(database.foodCatalogCache.put('detail:wrong-code',reference,new Date(Date.now()+1000))).rejects.toThrow();
 await expect(database.foodCatalogCache.put('search:虚构米饭',[reference],new Date(0))).rejects.toThrow();
 await database.foodCatalogCache.put('search:虚构米饭',[],new Date(Date.now()+1000));
 expect((await context.query('SELECT count(*)::integer AS count FROM food_catalog_cache')).rows[0]?.count).toBe(0);
});
