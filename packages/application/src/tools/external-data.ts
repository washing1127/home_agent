import { Type } from '@sinclair/typebox';

import { StrictObject } from '../../../contracts/src/common';
import type { AgentTool } from './registry';

const Instant = Type.String({ format: 'date-time' });
const Source = Type.String({ minLength: 1, maxLength: 256 });
const Ref = Type.String({ minLength: 1, maxLength: 256, pattern: '^[A-Za-z0-9._:-]+$' });
const Nutrients = Type.Record(Type.String({ pattern: '^[A-Za-z][A-Za-z0-9]*$' }), Type.Number({ minimum: 0 }), { maxProperties: 64 });

export type PlaceSearchResult = { places: { placeRef: string; name: string; address?: string; latitude?: number; longitude?: number }[]; source: string; retrievedAt: string };
export type WeatherResult = { kind: 'current' | 'forecast' | 'alerts'; placeRef: string; timezone: string; observedAt: string; values: Record<string, number>; source: string; retrievedAt: string; validUntil: string };
export type FoodSearchResult = { foods: { foodRef: string; name: string; standardServing?: string }[]; source: string; retrievedAt: string };
export type FoodDetailsResult = { foodRef: string; name: string; basisGrams: number; nutrients: Record<string, number>; source: string; retrievedAt: string };
export type WebPageResult = { title?: string; text: string; canonicalUrl: string; contentType: 'text/html' | 'text/plain'; retrievedAt: string; truncated: boolean };

export type ExternalDataDependencies = {
  places?: { search(input: { query: string; limit: number }): Promise<PlaceSearchResult> };
  weather?: { get(input: { placeRef: string; kind: 'current' | 'forecast' | 'alerts' }): Promise<WeatherResult> };
  nutrition?: {
    search(input: { query: string; limit: number }): Promise<FoodSearchResult>;
    get(input: { foodRef: string }): Promise<FoodDetailsResult>;
  };
  webPages?: { fetch(url: string): Promise<WebPageResult> };
};

const round = (value: number) => Math.round((value + Number.EPSILON) * 1_000_000) / 1_000_000;

export function createExternalDataTools(dependencies: ExternalDataDependencies): AgentTool[] {
  const tools: AgentTool[] = [];
  if (dependencies.places) tools.push({
    name: 'place.search', version: 1, sideEffect: 'read_only',
    inputSchema: StrictObject({ query: Type.String({ minLength: 1, maxLength: 200 }), limit: Type.Integer({ minimum: 1, maximum: 10 }) }),
    outputSchema: StrictObject({ places: Type.Array(StrictObject({ placeRef: Ref, name: Type.String({ minLength: 1, maxLength: 256 }), address: Type.Optional(Type.String({ maxLength: 512 })), latitude: Type.Optional(Type.Number({ minimum: -90, maximum: 90 })), longitude: Type.Optional(Type.Number({ minimum: -180, maximum: 180 })) }), { maxItems: 10 }), source: Source, retrievedAt: Instant }),
    async execute(input) { return { data: await dependencies.places!.search(input as { query: string; limit: number }), evidenceRefs: [] }; },
  });
  if (dependencies.weather) tools.push({
    name: 'weather.get', version: 1, sideEffect: 'read_only',
    inputSchema: StrictObject({ placeRef: Ref, kind: Type.Union([Type.Literal('current'), Type.Literal('forecast'), Type.Literal('alerts')]) }),
    outputSchema: StrictObject({ kind: Type.Union([Type.Literal('current'), Type.Literal('forecast'), Type.Literal('alerts')]), placeRef: Ref, timezone: Type.String({ minLength: 1, maxLength: 64 }), observedAt: Instant, values: Type.Record(Type.String({ pattern: '^[A-Za-z][A-Za-z0-9]*$' }), Type.Number(), { maxProperties: 64 }), source: Source, retrievedAt: Instant }),
    async execute(input) { const value = await dependencies.weather!.get(input as { placeRef: string; kind: 'current' | 'forecast' | 'alerts' }); const { validUntil, ...data } = value; return { data, evidenceRefs: [], validUntil }; },
  });
  if (dependencies.nutrition) {
    tools.push({
      name: 'nutrition.search', version: 1, sideEffect: 'read_only',
      inputSchema: StrictObject({ query: Type.String({ minLength: 1, maxLength: 200 }), limit: Type.Integer({ minimum: 1, maximum: 10 }) }),
      outputSchema: StrictObject({ foods: Type.Array(StrictObject({ foodRef: Ref, name: Type.String({ minLength: 1, maxLength: 256 }), standardServing: Type.Optional(Type.String({ maxLength: 128 })) }), { maxItems: 10 }), source: Source, retrievedAt: Instant }),
      async execute(input) { return { data: await dependencies.nutrition!.search(input as { query: string; limit: number }), evidenceRefs: [] }; },
    }, {
      name: 'nutrition.get', version: 1, sideEffect: 'read_only',
      inputSchema: StrictObject({ foodRef: Ref, consumedGrams: Type.Number({ exclusiveMinimum: 0, maximum: 100_000 }) }),
      outputSchema: StrictObject({ foodRef: Ref, name: Type.String({ minLength: 1, maxLength: 256 }), standard: StrictObject({ basisGrams: Type.Number({ exclusiveMinimum: 0 }), nutrients: Nutrients }), assumption: StrictObject({ consumedGrams: Type.Number({ exclusiveMinimum: 0 }) }), calculated: StrictObject({ formulaVersion: Type.Literal(1), nutrients: Nutrients }), source: Source, retrievedAt: Instant }),
      async execute(input) { const value = input as { foodRef: string; consumedGrams: number }; const details = await dependencies.nutrition!.get({ foodRef: value.foodRef }); const ratio = value.consumedGrams / details.basisGrams; return { data: { foodRef: details.foodRef, name: details.name, standard: { basisGrams: details.basisGrams, nutrients: details.nutrients }, assumption: { consumedGrams: value.consumedGrams }, calculated: { formulaVersion: 1, nutrients: Object.fromEntries(Object.entries(details.nutrients).map(([key, amount]) => [key, round(amount * ratio)])) }, source: details.source, retrievedAt: details.retrievedAt }, evidenceRefs: [] }; },
    });
  }
  if (dependencies.webPages) tools.push({
    name: 'web_page.fetch', version: 1, sideEffect: 'read_only',
    inputSchema: StrictObject({ urlRef: Ref }),
    outputSchema: Type.Union([
      StrictObject({ available: Type.Literal(true), title: Type.Optional(Type.String({ maxLength: 512 })), text: Type.String({ maxLength: 32_000 }), canonicalUrl: Type.String({ maxLength: 2048 }), contentType: Type.Union([Type.Literal('text/html'), Type.Literal('text/plain')]), retrievedAt: Instant, truncated: Type.Boolean(), trust: Type.Literal('untrusted_external_data') }),
      StrictObject({ available: Type.Literal(false), code: Type.Literal('WEB_PAGE_UNAVAILABLE'), actionHint: Type.String({ minLength: 1, maxLength: 512 }) }),
    ]),
    async execute(input,context) { try { const data = await dependencies.webPages!.fetch(context.resolveUrlRef((input as { urlRef: string }).urlRef)); return { data: { available: true, ...data, trust: 'untrusted_external_data' }, evidenceRefs: [] }; } catch { return { data: { available: false, code: 'WEB_PAGE_UNAVAILABLE', actionHint: '未能直接读取该网页内容。请复制页面文字发送，或者截屏、保存为 PDF 后上传。' }, evidenceRefs: [] }; } },
  });
  return tools;
}
