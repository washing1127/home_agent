import {Type,type Static} from '@sinclair/typebox';
import {SafeIdentifierSchema,StrictObject,JsonValueRef} from './common';
const quantity=(maximum:number)=>Type.Union([Type.Number({minimum:0,maximum}),Type.Null()]);
const nutrientFields={
 energyKcal:quantity(20_000),
 proteinGrams:quantity(2_000),
 carbohydrateGrams:quantity(5_000),
 fatGrams:quantity(2_000),
 assumptions:Type.String({minLength:1,maxLength:500}),
};
// Sources and food identities come from the server, never from a model response.
export const ModelNutritionEstimatesSchema=Type.Array(StrictObject({eventRef:SafeIdentifierSchema,...nutrientFields}),{maxItems:128});
const FoodEstimateSchema=StrictObject({
 name:Type.String({minLength:1,maxLength:256}),
 amount:Type.Union([Type.String({minLength:1,maxLength:256}),Type.Null()]),
 source:Type.Union([Type.Literal('label'),Type.Literal('provider'),Type.Literal('model'),Type.Literal('unknown')]),
 ...nutrientFields,
});
export type FoodEstimate=Static<typeof FoodEstimateSchema>;
/** Older snapshots only contain event totals. Null means unknown, never zero. */
export const NutritionEstimateSchema=StrictObject({
 eventRef:SafeIdentifierSchema,
 ...nutrientFields,
 foodItems:Type.Optional(Type.Array(FoodEstimateSchema,{minItems:1,maxItems:16})),
});
export const NutritionEstimatesSchema=Type.Array(NutritionEstimateSchema,{maxItems:128});
export type NutritionEstimate=Static<typeof NutritionEstimateSchema>;

export const NutritionContextSchema=StrictObject({
 currentEntriesComplete:Type.Optional(Type.Boolean()),
 groups:Type.Array(StrictObject({
  memberRef:SafeIdentifierSchema,date:Type.Union([Type.String({pattern:'^[0-9]{4}-[0-9]{2}-[0-9]{2}$'}),Type.Null()]),
  timezone:Type.String({minLength:1,maxLength:128}),complete:Type.Boolean(),
  coverageNotes:Type.Array(Type.String({maxLength:1000}),{maxItems:32}),
  items:Type.Array(StrictObject({eventRef:SafeIdentifierSchema,isCurrent:Type.Boolean(),checkOnly:Type.Optional(Type.Literal(true)),details:JsonValueRef,intakeStatus:Type.Union([Type.Literal('reported'),Type.Literal('unknown')])}),{maxItems:128}),
 }),{maxItems:32}),
 coverageNotes:Type.Array(Type.String({maxLength:1000}),{maxItems:32}),
});
