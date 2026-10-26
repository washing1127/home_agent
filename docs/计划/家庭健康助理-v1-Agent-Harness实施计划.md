# 家庭健康助理 v1 Agent Harness 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

> 文档状态：本地实现与验收完成，另行授权的预发布已验收
> 日期：2026-10-26
> 适用范围：v1 中文提示词、可配置上下文、只读工具阶段策略、可信回执回复核对

**Goal:** 让管理员通过已校验的版本化文件调整中文指令、上下文顺序与预算和只读工具可用性，并确保本轮操作结果在回复中准确呈现。

**Architecture:** 配置解析与策略组装位于应用层，Worker 只加载并冻结已校验配置；Provider 仅发送组装后的两条消息。业务身份、授权、动作执行和回执由现有服务掌控，不交给配置或模型。

**Tech Stack:** TypeScript strict、TypeBox/Ajv、Vitest、PostgreSQL 集成测试、pnpm、DeepSeek OpenAI 兼容接口。

**Spec:** `docs/设计/家庭健康助理-v1-Agent-Harness可配置设计.md`

## Global Constraints

- 不改变 `home-health-agent/model-turn/v1` 的 JSON 字段名与业务动作协议。
- 仅允许配置已注册上下文段与只读工具；最终回复阶段工具列表为空。
- 当前消息、可信身份及最终阶段本轮回执不可关闭或静默裁剪。
- 用户数据只进入 `user` 消息，不能成为 `system` 指令。
- 不记录真实家庭正文、完整模型请求或 API Key；自动测试只用虚构数据。
- 本计划仅实施本地代码，不连接或部署远程服务器。

本地计划完成后，用户另行授权的预发布更新已于 2026-10-26 完成，范围与证据见[预发布验收记录](家庭健康助理-v1-Agent-Harness预发布验收记录.md)。

## Review Focus

- 未知字段、重复段和未知工具必须在加载时拒绝，而不是运行中忽略（任务 1）。
- 中文与 emoji 的预算不可按字符数误当 token 导致必需内容截断（任务 2）。
- 工具请求在最终回复阶段必须被服务端拒绝，即使模型违背提示词（任务 3）。
- 模型只回答旧体重、漏报本轮虚构饮食写入时，用户仍能看到准确写入结果（任务 4）。
- Worker 重试时配置文件已更新，也必须继续使用同一版本及摘要（任务 5）。

---

### Task 1: 配置契约与中文指令

**Files:**
- Create: `packages/application/src/agent/harness-profile.ts`
- Create: `config/examples/harness-profile.json`
- Test: `packages/application/test/harness-profile.test.ts`
- Modify: `packages/infrastructure/src/providers/cloud/index.ts`
- Test: `packages/infrastructure/test/providers/initial-cloud-providers.contract.test.ts`

**Interfaces:**
- Produces: `parseHarnessProfile(value: unknown, registeredTools: readonly string[]): HarnessProfile`；`renderHarnessPrompt(profile: HarnessProfile, phase: 'decision' | 'finalResponse'): string`。
- Consumes: 已注册只读工具名与固定模型协议常量。

- [x] **Step 1: Write failing tests.** 校验未知字段、重复段、未知工具、必需段缺失和越界预算均拒绝；测试默认模板是中文、保留英文 JSON 键。
- [x] **Step 2: Verify RED.** Run `pnpm exec vitest run packages/application/test/harness-profile.test.ts packages/infrastructure/test/providers/initial-cloud-providers.contract.test.ts`; Expected: 新断言因缺少配置解析或仍发送英文指令而失败。
- [x] **Step 3: Implement.** 用严格 TypeBox Schema 和有界常量实现上述接口；Provider 的固定协议约束继续由代码附加，可编辑模板来自 profile。
- [x] **Step 4: Verify GREEN.** Run 同 Step 2；Expected: PASS。
- [x] **Step 5: Commit.** `git add` 本任务文件并提交 `feat(agent): add validated Chinese harness profile`。

### Task 2: 上下文预算、顺序与预览

**Files:**
- Modify: `packages/application/src/agent/context-assembler.ts`
- Create: `packages/application/src/agent/prompt-assembler.ts`
- Create: `apps/server/src/entrypoints/harness-cli.ts`
- Modify: `apps/server/src/entrypoints/admin.ts`
- Test: `packages/application/test/harness-context.test.ts`
- Test: `apps/server/test/harness-cli.test.ts`

**Interfaces:**
- Consumes: Task 1 的 `HarnessProfile`。
- Produces: `assembleHarnessTurn(profile, phase, trustedContext)`，返回两条模型消息及段落预算报告；CLI `harness validate <path>`、`harness preview <path> --fixture <name>`。

- [x] **Step 1: Write failing tests.** 用虚构身份、当前消息、历史、确认与回执断言顺序、预算、裁剪报告及必需段溢出时拒绝；预览不得调用 Provider 或数据库。
- [x] **Step 2: Verify RED.** Run `pnpm exec vitest run packages/application/test/harness-context.test.ts apps/server/test/harness-cli.test.ts`; Expected: 新接口不存在或断言失败。
- [x] **Step 3: Implement.** 按 UTF-8 有界估算和实际请求大小双重检查预算；仅裁剪可选段，完整输出虚构预览。
- [x] **Step 4: Verify GREEN.** Run 同 Step 2；Expected: PASS。
- [x] **Step 5: Commit.** `git add` 本任务文件并提交 `feat(agent): assemble and preview harness context`。

### Task 3: 阶段工具策略

**Files:**
- Create: `packages/application/src/agent/tool-phase-policy.ts`
- Modify: `packages/application/src/agent/run-coordinator.ts`
- Test: `packages/application/test/tool-phase-policy.test.ts`
- Test: `packages/application/test/agent-run-state.test.ts`

**Interfaces:**
- Consumes: Task 1 的 `HarnessProfile` 与当前注册工具。
- Produces: `allowedToolsForPhase(profile, phase, registeredTools)`；运行时逐次校验工具名、阶段和调用次数。

- [x] **Step 1: Write failing tests.** 未注册工具、超次数工具和最终回复工具请求被拒绝；只读白名单交集正确。
- [x] **Step 2: Verify RED.** Run `pnpm exec vitest run packages/application/test/tool-phase-policy.test.ts packages/application/test/agent-run-state.test.ts`; Expected: 新断言失败。
- [x] **Step 3: Implement.** 在服务端执行前校验策略；业务 ActionExecutor 不受配置扩权。
- [x] **Step 4: Verify GREEN.** Run 同 Step 2；Expected: PASS。
- [x] **Step 5: Commit.** `git add` 本任务文件并提交 `feat(agent): enforce tool phase policy`。

### Task 4: 可信回执回复核对

**Files:**
- Modify: `packages/application/src/agent/reply-renderer.ts`
- Modify: `packages/application/src/agent/run-coordinator.ts`
- Test: `packages/application/test/agent-reply-grounding.test.ts`

**Interfaces:**
- Consumes: 可信本轮回执与模型最终消息。
- Produces: `groundFinalReply`，对每项成功、待确认、失败或未知结果给出面向用户的摘要；遗漏或矛盾时用可信摘要替代。

- [x] **Step 1: Write failing tests.** 虚构饮食写入成功、模型仅回复旧体重时，正文仍明确交代饮食结果；待确认不能说已保存；不得泄露内部回执 ID。
- [x] **Step 2: Verify RED.** Run `pnpm exec vitest run packages/application/test/agent-reply-grounding.test.ts`; Expected: 遗漏结果的断言失败。
- [x] **Step 3: Implement.** 用业务执行结果生成不可省略的用户可见结论，模型补充仅在不冲突时保留。
- [x] **Step 4: Verify GREEN.** Run 同 Step 2；Expected: PASS。
- [x] **Step 5: Commit.** `git add` 本任务文件并提交 `feat(agent): complete frozen configurable harness runtime`（与任务 5 的共享 Coordinator/持久化变更合并为同一验收提交）。

### Task 5: Run 配置快照与全链路验收

**Files:**
- Modify: `apps/server/src/entrypoints/worker.ts`
- Modify: `packages/application/src/agent/types.ts`
- Modify: `packages/infrastructure/src/database/agent-run-store.ts`
- Extend: 现有 `agent_runs.progress_summary_json` 严格运行时 Schema，无新增迁移；现有 29 项迁移及事务回滚纳入回归。
- Test: `apps/server/test/integration/harness-run.test.ts`
- Modify: `docs/计划/家庭健康助理-v1-实施计划.md`
- Create: `docs/计划/家庭健康助理-v1-Agent-Harness验收记录.md`

**Interfaces:**
- Consumes: Tasks 1–4；Run 首次调用冻结 `profileVersion` 与 SHA-256。
- Produces: 重试稳定的配置快照及可追溯元数据。

- [x] **Step 1: Write failing integration tests.** 配置更新后的重试仍用旧快照；跨成员隔离、幂等、待确认和 Provider 失败不丢消息与回执。
- [x] **Step 2: Verify RED.** Run `pnpm test:integration`; Expected: 新快照断言失败。
- [x] **Step 3: Implement.** 存储已校验配置快照；Worker 启动时拒绝无效配置，旧 Run 继续使用冻结版本；扩展已有进度 Schema 并更新文档。
- [x] **Step 4: Verify GREEN.** Run `pnpm typecheck && pnpm lint && pnpm test && pnpm test:integration && pnpm test:e2e && pnpm build`; Expected: 全部通过。另做迁移前向与回滚/修复验证。
- [x] **Step 5: Commit.** `git add` 本任务文件并提交 `feat(agent): complete frozen configurable harness runtime`（包含任务 4）。完成验收后停止，等待用户确认是否部署。
