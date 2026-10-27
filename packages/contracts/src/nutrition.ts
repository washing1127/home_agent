import {Type,type Static} from '@sinclair/typebox';
import {SafeIdentifierSchema,StrictObject,JsonValueRef} from './common';
const quantity=(maximum:number)=>Type.Union([Type.Number({minimum:0,maximum}),Type.Null()]);
/** Per-event estimates, not confirmed health facts. Null means unknown, never zero. */
export const NutritionEstimateSchema=StrictObject({
 eventRef:SafeIdentifierSchema,
 energyKcal:quantity(20_000),
 proteinGrams:quantity(2_000),
 carbohydrateGrams:quantity(5_000),
 fatGrams:quantity(2_000),
 assumptions:Type.String({minLength:1,maxLength:500}),
});
export const NutritionEstimatesSchema=Type.Array(NutritionEstimateSchema,{maxItems:128});
export type NutritionEstimate=Static<typeof NutritionEstimateSchema>;

export const NutritionContextSchema=StrictObject({
 currentEntriesComplete:Type.Optional(Type.Boolean()),
 groups:Type.Array(StrictObject({
  memberRef:SafeIdentifierSchema,date:Type.Union([Type.String({pattern:'^[0-9]{4}-[0-9]{2}-[0-9]{2}$'}),Type.Null()]),
  timezone:Type.String({minLength:1,maxLength:128}),complete:Type.Boolean(),
  coverageNotes:Type.Array(Type.String({maxLength:1000}),{maxItems:32}),
  items:Type.Array(StrictObject({eventRef:SafeIdentifierSchema,isCurrent:Type.Boolean(),details:JsonValueRef,intakeStatus:Type.Union([Type.Literal('reported'),Type.Literal('unknown')])}),{maxItems:128}),
 }),{maxItems:32}),
 coverageNotes:Type.Array(Type.String({maxLength:1000}),{maxItems:32}),
});
