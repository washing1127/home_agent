import type { TSchema } from '@sinclair/typebox';
import type { JsonValue } from '../../../contracts/src/common';
import { protocolError } from '../agent/references';

export type ReadOnlyToolContext = { readonly householdId: string; readonly operatorMemberId: string; readonly signal: AbortSignal; readonly deadlineAt: Date; resolveUrlRef(ref:string):string };
/** Internal bindings from a built-in household query, never serialized to the model. */
export type ToolReferenceBindings = { householdId: string; targets: Record<string,string>; evidence: Record<string,string> };
export type AgentTool = {
  referenceBindingScope?: 'household_health_records';
  name: string; version: number; sideEffect: 'read_only'; inputSchema: TSchema; outputSchema: TSchema;
  execute(input: unknown, context: ReadOnlyToolContext): Promise<{ data: JsonValue; evidenceRefs: string[]; validUntil?: string; referenceBindings?: ToolReferenceBindings }>;
};
export class AgentToolRegistry {
  readonly #tools = new Map<string, AgentTool>();
  register(tool: AgentTool): void {
    const key = `${tool.name}/v${tool.version}`;
    if (tool.sideEffect !== 'read_only') throw protocolError('TOOL_WRITE_FORBIDDEN');
    if (this.#tools.has(key)) throw protocolError('TOOL_DUPLICATE');
    this.#tools.set(key, Object.freeze({ ...tool }));
  }
  get(name: string, version: number): AgentTool | undefined { return this.#tools.get(`${name}/v${version}`); }
  entries(): readonly AgentTool[] { return [...this.#tools.values()]; }
}
