import {sql,type Kysely} from 'kysely';

export async function up(database:Kysely<unknown>):Promise<void>{
 await sql`
  CREATE TABLE food_catalog_cache (
   provider text NOT NULL CHECK (provider='boohee-food-search-detail-v1'),
   cache_key text NOT NULL CHECK (length(cache_key) BETWEEN 8 AND 135),
   catalog_json jsonb NOT NULL CHECK (octet_length(catalog_json::text)<=1048576),
   cached_at timestamptz NOT NULL DEFAULT now(),
   expires_at timestamptz NOT NULL CHECK (expires_at>cached_at),
   PRIMARY KEY(provider,cache_key)
  );
  CREATE INDEX food_catalog_cache_expiry_idx ON food_catalog_cache(expires_at);
 `.execute(database);
}
export async function down(database:Kysely<unknown>):Promise<void>{
 await sql`DROP TABLE food_catalog_cache`.execute(database);
}
