# 家庭健康助理 v1 Agent 运行状态与结构化动作协议

> 文档状态：详细设计基线（定稿版）
> 日期：2026-09-08  
> 适用范围：家庭健康助理 v1 Agent Runtime、模型输出、工具请求、业务动作、确认和中断协议  
> 上位文档：`docs/需求/家庭健康助理-v1-产品需求.md`、`docs/设计/家庭健康助理-v1-总体设计.md`、`docs/设计/家庭健康助理-v1-数据模型与数据库索引设计.md`

## 1. 文档目的

本文定义一次用户消息处理的运行模型，以及 Agent Runtime、ModelProvider、Agent Tool、Action Executor 和业务服务之间交换的结构化契约。

本文重点保证：

- 用户消息先保存，运行过程可恢复；
- 新消息可以使旧回复失效；
- 模型不能伪造操作者、权限或执行结果；
- 工具只读，业务写入统一经过动作协议；
- 动作执行结果与最终回复一致；
- 关键事实和提醒等待用户确认；
- 重试、迟到结果和外部结果未知时不重复写入；
- 所有过程可以回到消息、附件、工具和业务记录。

本文使用 TypeScript 风格伪类型和 JSON 示例表达协议，不是可直接运行的实现代码。正式实现必须从单一 Schema 源生成 TypeScript 类型、运行时校验器和可提供给模型的 JSON Schema。

## 2. 参与组件与信任边界

### 2.1 Message Ingress

负责从可信设备会话取得实际操作者、保存消息、推进对话处理版本和登记 Agent Run。它不调用模型，也不从消息文本推断登录身份。

### 2.2 Agent Runtime

负责运行状态机、输入准备、上下文装配、模型与工具循环、中断检查、动作协调、回复生成及审计关联。

### 2.3 ModelProvider

负责把统一模型请求转换为具体供应商 API。模型输出永远视为不可信输入，必须通过协议 Schema 和业务规则校验。

### 2.4 Agent Tool

提供模型可选择的只读查询能力。工具不能直接修改健康事件、记忆、成员档案、家庭公共知识或提醒。

### 2.5 Action Executor

负责把动作建议转换为受控业务命令，注入可信操作者，校验成员、权限、来源、确认、冲突和幂等，并调用业务服务。

### 2.6 业务服务

拥有健康事件、记忆、家庭知识、提醒和档案的最终规则。PWA、CLI、Agent Runtime 和后台任务不得绕过它直接写核心数据。

## 3. 协议版本与单一 Schema 源

### 3.1 版本标识

v1 模型协议标识为：

```text
home-health-agent/model-turn/v1
```

动作和工具分别有独立类型名及整数 Schema 版本。顶层协议增加不兼容字段或改变语义时升级主版本；增加可选字段可以保持主版本并更新 Schema 版本。

### 3.2 单一 Schema 源

项目必须从同一份运行时 Schema 生成或推导：

- TypeScript 类型；
- 模型结构化输出 JSON Schema；
- HTTP 或任务边界校验器；
- 测试样例和错误路径。

不得分别手写三套相似但不一致的类型。

### 3.3 严格解析

- 未知顶层 `kind` 一律拒绝；
- 未知动作或工具名称一律拒绝；
- 默认拒绝未知字段，避免模型夹带未审查语义；
- 字符串、数组、数值和嵌套深度均有上限；
- 日期和单位保留原始表达，同时解析为规范结构；
- 协议错误允许有限次数修复，超过限制则生成安全降级回复。

## 4. Agent Run 的创建与归属

### 4.1 一条消息一个 Run 记录

每条已成功保存的用户消息创建一个 `agent_runs` 记录，并关联触发消息、对话和创建时的 `processing_version`。

500 至 1000 毫秒防抖窗口内的多条消息仍分别永久保存并分别拥有 Run 记录，但旧 Run 可以在执行前直接变为 `superseded`，最后一个有效 Run 通过 `agent_run_messages` 纳入全部尚未处理消息。

### 4.2 可信运行上下文

以下数据由服务端创建，永远不从模型输出接收：

```ts
type TrustedRunContext = {
  householdId: UUID;
  conversationId: UUID;
  runId: UUID;
  processingVersion: bigint;
  operatorMemberId: UUID;
  triggerMessageId: UUID;
  includedMessageIds: UUID[];
  startedAt: Instant;
  householdTimezone: string;
};
```

模型只看到完成当前任务所需的成员引用和内容，不获得设备会话、凭据、权限实现或 Secrets。

### 4.3 Run 不跨越长期用户等待

需要用户确认时，当前 Run 创建 `confirmation_request`、保存确认提示并以 `completed_needs_confirmation` 结束。用户之后的确认、修改或拒绝形成新消息和新 Run。

系统不让一个模型运行在内存或 Worker 中等待数小时。新的 Run 通过确认请求编号和来源恢复业务上下文。

## 5. Run 状态机

### 5.1 过程状态

| 状态 | 含义 | 允许的主要下一状态 |
| --- | --- | --- |
| `queued` | 已登记，等待 Worker | `preparing_inputs`、`superseded`、`cancelled` |
| `preparing_inputs` | 等待或复用附件、转写、网页等输入 | `assembling_context`、失败或终止状态 |
| `assembling_context` | 检索和装配本轮上下文 | `calling_model`、失败或终止状态 |
| `calling_model` | 等待模型结构化输出 | `executing_tools`、`validating_actions`、`composing_response`、失败或终止状态 |
| `executing_tools` | 执行一轮只读工具 | `calling_model`、失败或终止状态 |
| `validating_actions` | 校验动作协议和业务前置条件 | `executing_actions`、`calling_model`、失败或终止状态 |
| `executing_actions` | 调用业务服务并产生回执 | `calling_model`、`composing_response`、失败或终止状态 |
| `composing_response` | 基于真实工具与动作结果生成最终回复 | 完成或终止状态 |

### 5.2 终止状态

| 状态 | 含义 |
| --- | --- |
| `completed` | 已保存完整有效回复 |
| `completed_needs_confirmation` | 已保存确认请求和提示，等待未来新 Run |
| `superseded` | 被同一对话的新消息取代 |
| `cancelled` | 用户或管理员明确取消 |
| `failed_retryable` | 暂时故障，可以按策略重试 |
| `failed_terminal` | 参数、权限、内容或资源错误，自动重试无意义 |

终止状态不可返回过程状态。需要重试时创建新的任务尝试并复用同一 Run，或者在业务语义已经变化时创建新 Run；具体选择必须记录原因。

### 5.3 状态写入

每次状态变化同时：

1. 更新 `agent_runs.status`；
2. 追加 `agent_run_transitions`；
3. 保存原因代码和当前处理版本；
4. 事务提交后发送 PostgreSQL 通知；
5. Web 进程查询数据库并通过 SSE 更新 PWA。

PostgreSQL 通知只负责唤醒，不是状态事实来源。

### 5.4 合法性

状态转换由 Runtime 内部表驱动。数据库只约束状态值，应用测试覆盖所有允许和禁止的转换。重复提交同一转换返回当前状态，不重复产生业务副作用。

## 6. 连续消息、中断与迟到结果

### 6.1 版本推进

Message Ingress 保存新消息时锁定对话，增加 `processing_version`，创建新 Run，并把旧的当前 Run 标记为被取代。事务提交后发送运行失效通知。

### 6.2 强制检查点

Worker 在以下位置读取并比较 `conversations.processing_version`：

- 开始处理 Run；
- 调用模型前；
- 发起每个工具调用前；
- 动作校验前；
- 业务动作事务提交前；
- 保存最终回复前。

版本不一致时停止后续步骤并进入 `superseded`。

### 6.3 外部请求取消

每个 Provider 请求绑定 `AbortSignal`。Worker 收到失效通知或检查到更高版本时调用 `abort()`，停止等待和消费后续流式输出。

取消是尽力而为：供应商可能已经完成处理或计费。调用记录仍保存实际耗时、已知 Token、取消时间和最终可观测结果。

### 6.4 迟到结果

- 迟到模型输出保存为失效调用结果，不继续解析动作；
- 迟到只读工具结果可以保存，但不自动进入新 Run；
- 新 Run 只有在工具类型允许复用、参数和来源完全一致且仍在有效期内时才复用；
- 迟到外部写结果进入 `unknown` 或核对流程，不直接重试；
- 失效 AI 草稿保留并标记 `superseded`，不出现在有效回答上下文。

### 6.5 已执行动作与纠错

版本失效前已经提交成功的动作保持可审计。若新消息明确否定或纠正它，新 Run 必须提出并执行修改、撤回或更正动作；不能因为旧 Run 已结束就忽略用户纠错。

## 7. 模型回合请求

### 7.1 Runtime 发给模型的结构

模型请求由 Runtime 构造，逻辑结构为：

```ts
type ModelTurnRequest = {
  protocol: "home-health-agent/model-turn/v1";
  purpose: "decide_next_step" | "compose_final_response";
  conversation: ConversationContext;
  members: MemberReference[];
  evidence: EvidenceBlock[];
  pendingConfirmations: PendingConfirmationBlock[];
  availableTools: ToolDefinition[];
  availableActions: ActionDefinition[];
  priorReceipts: ExecutionReceipt[];
  limits: TurnLimits;
  responseSchema: JsonSchema;
};
```

`runId` 和实际操作者由 Runtime 在调用上下文中绑定，不要求模型回显，也不信任模型生成的关联编号。

### 7.2 成员引用

模型上下文使用本次运行临时生成的成员引用，而不是允许模型自由填写姓名：

```ts
type MemberReference = {
  memberRef: string;
  displayName: string;
  relationToOperator?: string;
  isOperator: boolean;
};
```

动作只能引用 `members` 中存在的 `memberRef`。Action Executor 通过当前 Run 的可信映射解析为 `member_id`。主体不明确时模型必须请求澄清，不能自行创建新成员或用任意姓名代替引用。

### 7.3 证据块

```ts
type EvidenceBlock = {
  evidenceRef: string;
  kind: "message" | "attachment_result" | "health_fact" | "summary" | "tool_result";
  status: "effective" | "pending_confirmation" | "historical";
  relatedMemberRefs: string[];
  occurredAt?: string;
  retrievedAt?: string;
  sourceLabel: string;
  content: unknown;
};
```

`evidenceRef` 只在本次 Run 中有效。模型引用不存在的证据编号时协议校验失败。待确认内容必须独立标记，不能与正式事实混排。

### 7.4 运行限制

```ts
type TurnLimits = {
  remainingModelTurns: number;
  remainingToolCalls: number;
  maxParallelToolCalls: number;
  remainingInputTokens: number;
  deadlineAt: string;
};
```

费用预算由 Runtime 执行，不向模型暴露 API Key 或供应商内部配置。

## 8. 模型输出联合协议

### 8.1 顶层三选一

模型每个回合必须且只能返回一种结果：

```ts
type ModelTurnOutput =
  | ToolRequestsOutput
  | ActionProposalsOutput
  | FinalResponseOutput;
```

公共字段：

```ts
type OutputHeader = {
  protocol: "home-health-agent/model-turn/v1";
  kind: "tool_requests" | "action_proposals" | "final_response";
  schemaVersion: 1;
};
```

不允许在同一回合同时请求工具、提出动作和声称最终完成。这样 Runtime 能先取得真实执行结果，再让模型组织最终回复。

### 8.2 工具请求输出

```ts
type ToolRequestsOutput = OutputHeader & {
  kind: "tool_requests";
  requests: ToolRequest[];
};

type ToolRequest = {
  requestKey: string;
  tool: string;
  toolVersion: number;
  arguments: unknown;
  dependsOn?: string[];
  reasonCode: string;
};
```

`requestKey` 只需在当前模型输出中唯一，用于表达依赖。Runtime 为每个请求分配可信 `tool_call_id`。

`reasonCode` 使用受控短代码说明调用目的，不接收冗长内部推理。

### 8.3 动作建议输出

```ts
type ActionProposalsOutput = OutputHeader & {
  kind: "action_proposals";
  proposals: ActionProposal[];
};

type ActionProposal = {
  proposalKey: string;
  action: ActionName;
  actionVersion: number;
  payload: unknown;
  sourceRefs: string[];
};
```

Runtime 为建议分配 `action_proposal_id`，并根据 Run、动作类型、规范化载荷和来源生成稳定幂等键。

动作载荷禁止包含：

- 实际操作者；
- 已授权或有权限等结论；
- 数据库主键；
- 供应商、模型或 API Key；
- “已经成功写入”等执行声明；
- 任意 SQL、文件路径或内部 URL。

### 8.4 最终回复输出

```ts
type FinalResponseOutput = OutputHeader & {
  kind: "final_response";
  message: {
    text: string;
    evidenceRefs: string[];
    receiptRefs: string[];
    dataCoverage?: {
      from?: string;
      to?: string;
      lastUpdatedAt?: string;
    };
    uncertaintyNotes?: string[];
  };
};
```

最终回复只能引用 Runtime 当前提供的证据和回执。若某动作没有成功回执，模型不得使用完成式表达。

如果本 Run 执行过动作，`receiptRefs` 必须覆盖全部动作回执，而不能只挑选成功项。Runtime 校验回执集合和回复表述；任何回执被遗漏、状态被夸大或引用不存在时，拒绝该回复并要求有限次数修复，之后使用确定性模板。

普通成员看到自然语言和必要依据标签，不直接看到内部协议编号。

## 9. Tool 请求与执行协议

### 9.1 只读约束

Agent Tool 只能：

- 查询业务服务提供的只读视图；
- 检索原始消息、附件结果和摘要；
- 调用营养、天气、地点或公开网页等只读 Provider；
- 返回结构化结果和来源。

工具不得创建、修改或撤回成员档案、健康事件、记忆、家庭知识或提醒。

### 9.2 验证顺序

Runtime 执行工具前依次检查：

1. 当前 Run 仍有效；
2. 工具名称和版本已注册；
3. 参数通过运行时 Schema；
4. 成员引用可解析且查询范围允许；
5. 请求未超过本轮和整次运行预算；
6. 依赖请求均成功；
7. 是否已有可安全复用结果。

### 9.3 并行和依赖

没有 `dependsOn` 且互不共享可变状态的只读请求可以在配置的并行上限内执行。有依赖的请求按拓扑顺序分轮执行。

依赖不存在、形成环或引用失败请求时，该请求返回协议错误，不进行猜测执行。

### 9.4 工具结果

```ts
type ToolExecutionResult = {
  requestKey: string;
  toolCallRef: string;
  status: "succeeded" | "failed" | "timed_out" | "cancelled" | "stale";
  data?: unknown;
  evidenceRefs: string[];
  retrievedAt: string;
  validUntil?: string;
  error?: SafeError;
};
```

`toolCallRef` 是 Runtime 生成的本轮引用。原始数据库编号和敏感内部字段不直接交给模型。

### 9.5 失败和降级

独立工具部分失败时，Runtime 把成功与失败结果一起返回模型。模型可以继续查询或明确缺少的数据后降级回答。只有当前问题必需数据全部缺失时才终止运行或要求用户补充。

### 9.6 复用规则

附件解析、已确认报告指标和稳定营养条目可以按内容哈希、工具版本和参数指纹复用。天气、地点营业状态、预警和网页正文等有时效数据必须检查 `validUntil`。

新 Run 不自动继承旧 Run 的全部工具结果；Context Assembler 根据工具类型、参数指纹、来源版本和有效期选择。

## 10. 动作注册与公共结构

### 10.1 动作命名

v1 动作注册表：

- `health_event.record`；
- `health_event.composite_record`；
- `health_event.correct`；
- `health_event.retract`；
- `confirmation.resolve`；
- `memory.propose`；
- `memory.correct`；
- `memory.retract`；
- `family_knowledge.propose`；
- `reminder.propose`；
- `reminder.modify`；
- `reminder.complete`；
- `reminder.snooze`；
- `reminder.pause`；
- `reminder.resume`；
- `reminder.cancel`。

未注册动作拒绝执行。动作注册表由服务端代码定义，不由提示词或配置任意增加。

### 10.2 公共值类型

```ts
type TemporalValue = {
  originalExpression: string;
  start?: string;
  end?: string;
  precision: "year" | "month" | "day" | "instant" | "range" | "unknown";
  timezone?: string;
};

type QuantityValue = {
  value?: number;
  min?: number;
  max?: number;
  unit: string;
  originalExpression: string;
};

type TargetReference = {
  targetRef: string;
  expectedVersion?: number;
};
```

`targetRef` 必须来自 Runtime 提供的可操作对象引用。修改和撤回使用 `expectedVersion` 防止对过期版本静默写入。

### 10.3 服务端注入字段

Action Executor 在模型载荷通过协议校验后注入：

- `household_id`；
- `recorded_by_member_id` 或操作人；
- `conversation_id`、`run_id` 和来源消息；
- 解析后的真实成员编号；
- 动作幂等键；
- 服务端当前时间和家庭时区；
- 权限及当前版本检查结果。

这些字段不属于模型可写协议。

## 11. 健康事件动作

### 11.1 `health_event.record/v1`

```ts
type RecordHealthEventV1 = {
  relatedMemberRefs: string[];
  eventKind:
    | "sleep"
    | "measurement"
    | "diet"
    | "exercise"
    | "symptom"
    | "daily_health"
    | "medical"
    | "plan";
  occurredAt: TemporalValue;
  eventState: "planned" | "ongoing" | "occurred" | "cancelled";
  statementKind: "self_report" | "family_report" | "document_extract" | "external_data";
  detailsSchemaVersion: 1;
  details: unknown;
  relatedEventRef?: string;
};
```

至少一名相关成员。主体、时间、关键数值或单位不明确且影响归属或准确性时，不执行记录动作，改为生成澄清或确认请求。

### 11.2 分类内容

`details` 根据 `eventKind` 使用独立 Schema。例如：

- 测量：测量名称、数值、单位、测量条件；
- 饮食：餐次、食物、计划或实际摄入、份量描述；
- 运动：项目、动作、重量、组数、次数、时长和感受；
- 症状：表现、严重程度、变化和用户观察；
- 医疗：就诊、医嘱、检查或复诊信息。

不同 Schema 均保留原始表达。系统不为每个类别建立独立推理引擎。

### 11.3 `health_event.composite_record/v1`

```ts
type CompositeHealthEventV1 = {
  commonEvent: {
    relatedMemberRefs: string[];
    eventKind: string;
    occurredAt: TemporalValue;
    statementKind: string;
    detailsSchemaVersion: 1;
    details: unknown;
  };
  memberDetails: Array<{
    memberRef: string;
    occurredAt?: TemporalValue;
    detailSchemaVersion: 1;
    details: unknown;
  }>;
};
```

所有 `memberDetails.memberRef` 必须存在于共同事件的相关成员中。Action Executor 先校验整组，再在一个数据库事务中创建共同事件、成员关联、全部个人明细和来源；任一项失败则整组不生效。

### 11.4 `health_event.correct/v1`

```ts
type CorrectHealthEventV1 = {
  target: TargetReference;
  correctionReason: string;
  replace: {
    relatedMemberRefs?: string[];
    occurredAt?: TemporalValue;
    eventState?: string;
    details?: unknown;
  };
};
```

纠正只包含需要替换的业务字段。实际操作者和来源由服务端注入。目标版本已变化时返回冲突回执，要求 Runtime 重新读取，不自动覆盖。

### 11.5 `health_event.retract/v1`

```ts
type RetractHealthEventV1 = {
  target: TargetReference;
  reason: string;
};
```

撤回创建修订和来源抑制，不删除原始消息、附件或历史版本。

## 12. 记忆与家庭知识动作

### 12.1 `memory.propose/v1`

```ts
type ProposeMemoryV1 = {
  relatedMemberRefs: string[];
  memoryKind: "profile" | "health_fact" | "preference";
  contentSchemaVersion: 1;
  content: unknown;
  sensitivity: "ordinary" | "critical";
  validFrom?: TemporalValue;
};
```

`sensitivity` 只是模型建议，服务端按字段类型重新判定。药名、剂量、过敏和体检数值不能因模型标为普通而绕过确认。

### 12.2 `memory.correct/v1` 与 `memory.retract/v1`

两者使用 `TargetReference`、原因和新内容。修改创建新版本；撤回使当前版本失效并建立来源抑制。目标属于其他家庭、模型未获得可操作引用或版本冲突时拒绝。

### 12.3 `family_knowledge.propose/v1`

```ts
type ProposeFamilyKnowledgeV1 = {
  contentSchemaVersion: 1;
  content: unknown;
  applicableMemberRefs?: string[];
  explicitSharingEvidenceRef: string;
};
```

必须引用能证明用户明确要求家庭长期记住的当前消息证据。模型推断“可能影响全家”不满足写入条件。适用成员缺省表示家庭规则普遍适用，但不改变数据访问权限。

## 13. 提醒动作

### 13.1 `reminder.propose/v1`

```ts
type ProposeReminderV1 = {
  recipientMemberRef: string;
  applicableMemberRefs?: string[];
  content: string;
  schedule:
    | { kind: "once"; at: TemporalValue }
    | { kind: "recurring"; rule: RecurrenceRuleV1 };
  timezone: string;
};
```

接收提醒者必须是实际操作者。提醒涉及其他成员时可以使用 `applicableMemberRefs`，但 v1 不向其他成员推送。

创建提醒始终产生确认请求，不直接生成有效提醒。模型必须提供明确时间；模糊表达先追问。

### 13.2 重复规则

`RecurrenceRuleV1` 只支持需求内必要范围：每日、每周指定星期、每月指定日期和固定间隔。规则保存开始时间、可选结束条件和家庭时区，不允许模型直接输出原始 cron 表达式。

### 13.3 修改和状态动作

- `reminder.modify`：目标引用、预期版本、需修改内容或时间；
- `reminder.complete`：具体提醒或实例引用；
- `reminder.snooze`：实例引用和新时间；
- `reminder.pause`、`resume`、`cancel`：提醒引用和可选原因。

创建提醒始终需要复述并确认。用户已经明确指示“把它改到九点”之类的修改，可以视为对该修改内容的明确授权，执行后复述结果；由模型推断出的修改或存在对象、时间歧义时必须再次确认。完成、暂停、恢复和取消可以按明确指令执行并立即反馈。所有动作由提醒业务服务最终裁决。

## 14. 动作批次、原子性与顺序

### 14.1 默认独立执行

同一模型回合中的互不依赖动作分别校验和执行。一个动作等待确认或失败，不阻止其他清晰合法动作。

例如睡眠记录、体重记录和提醒候选可以分别得到成功、等待关键数值确认和等待提醒确认三种回执。

### 14.2 服务端定义原子动作组

模型不能任意声明事务范围。以下动作由动作注册表规定为原子组：

- 共同事件、相关成员及个人明细；
- 主记录和首个版本；
- 修订、当前版本指针、来源和抑制记录；
- 确认响应和正式生效；
- 提醒版本和未执行实例调整。

### 14.3 顺序

Action Executor 先完成全部协议校验，再按动作注册表确定依赖顺序。独立动作可以逐项提交，但每项提交前重新检查 Run 有效性。

如果运行在两个独立动作之间被取代，已提交动作保留，未开始动作停止；新 Run 获得逐项回执并决定是否纠错或继续。

## 15. Action Executor 校验顺序

每项动作按固定顺序校验，先失败的步骤产生明确原因：

1. 协议版本、动作名称和载荷 Schema；
2. 当前 Run 与 `processing_version`；
3. 来源引用是否属于本 Run 可见集合；
4. 成员引用能否解析到当前家庭；
5. 实际操作者权限；
6. 动作特有参数、单位、时间和状态规则；
7. 关键事实和提醒确认规则；
8. 当前业务版本与冲突；
9. 幂等记录和已有执行结果；
10. 数据库事务提交前的最终版本检查。

协议校验失败是模型输出问题；业务校验失败可能需要向用户澄清。两者使用不同错误代码。

## 16. 确认协议

### 16.1 创建确认请求

需要确认的动作不保持 Run 打开。Action Executor 创建 `confirmation_request`，保存候选动作、展示快照、原因、来源和允许响应类型。

确认提示应简短说明：

- 准备记录或创建什么；
- 相关成员或提醒接收者；
- 关键数值、单位和时间；
- 可用操作：确认、修改、不记录或取消。

### 16.2 确认引用

PWA 按钮提交确认请求编号；自然语言确认由新 Run 从当前对话的有效待确认集合中匹配。若存在多个可能对象，不允许模型猜测，必须追问具体确认哪一项。

自然语言确认统一通过 `confirmation.resolve/v1` 动作进入 Action Executor：

```ts
type ResolveConfirmationV1 = {
  confirmationRef: string;
  decision: "approve" | "reject" | "modify";
  modifiedPayload?: unknown;
};
```

`confirmationRef` 必须来自当前 Run 提供的待确认对象。`approve` 和 `reject` 不允许携带 `modifiedPayload`；`modify` 必须携带与原候选动作类型匹配的新载荷。PWA 确认按钮可以调用专门 HTTP 接口，但该接口必须转换为同一内部确认命令并复用完全相同的锁定、校验、幂等和审计服务。

### 16.3 过期和被取代

确认请求可以因以下原因失效：

- 用户明确拒绝；
- 候选被后续纠正；
- 目标记录版本变化；
- 管理员撤销；
- 达到配置的过期时间。

技术性 Run 结束不会自动使确认请求失效。是否仍有效由业务对象版本和确认规则决定。

### 16.4 确认执行

确认新 Run 调用业务服务时，在同一事务中：

1. 锁定确认请求；
2. 验证响应者和状态；
3. 重新校验候选内容及目标版本；
4. 创建有效业务版本；
5. 保存确认消息来源；
6. 更新确认请求状态；
7. 写动作执行和审计记录。

重复确认返回已有结果，不重复创建事实。

## 17. 执行回执协议

### 17.1 公共结构

```ts
type ExecutionReceipt = {
  receiptRef: string;
  proposalKey: string;
  action: string;
  status:
    | "succeeded"
    | "needs_confirmation"
    | "rejected"
    | "failed_retryable"
    | "failed_terminal"
    | "unknown"
    | "not_executed_superseded";
  result?: {
    objectRef?: string;
    currentVersion?: number;
    summary: string;
  };
  confirmation?: {
    confirmationRef: string;
    prompt: string;
    allowedResponses: string[];
  };
  error?: SafeError;
};
```

`receiptRef` 和 `objectRef` 是本 Run 临时引用，真实数据库编号由 Runtime 保存映射。

### 17.2 安全错误

```ts
type SafeError = {
  code: string;
  category:
    | "protocol"
    | "validation"
    | "permission"
    | "conflict"
    | "provider"
    | "timeout"
    | "cancelled"
    | "internal";
  retryable: boolean;
  userMessageHint?: string;
};
```

错误不包含堆栈、SQL、Secrets、内部路径或供应商敏感响应。

### 17.3 最终回复约束

- `succeeded` 才能表达“已记录”“已修改”或“已完成”；
- `needs_confirmation` 必须表达“请确认”，不能表达已经生效；
- `rejected` 说明未执行及用户可理解原因；
- `unknown` 说明正在核对，不能建议用户立即重复操作；
- `not_executed_superseded` 通常不由旧 Run 继续生成回复，由新 Run 综合。

## 18. 两步回复生成

### 18.1 读取型请求

纯查询可以在取得工具结果后直接使用 `final_response`。没有业务写入时不强制额外模型调用。

### 18.2 写入型请求

包含动作时执行：

1. 模型输出 `action_proposals`；
2. Runtime 校验和执行；
3. Runtime 将逐项回执作为不可修改事实提供给模型；
4. 模型以 `purpose = compose_final_response` 生成回复；
5. Runtime 检查回复引用的回执和证据；
6. 保存完整回复。

如果最终回复生成失败，业务动作不会回滚。系统保存动作结果，并可使用服务端确定性模板给出简短回执，或稍后重试回复生成。

确定性模板成功保存并送达时，Run 以 `completed` 结束，不进入 `failed_retryable`，避免整个 Run 被重新执行。`agent_runs.progress_summary_json` 记录 `fallback_template_used: true`、失败的最终模型调用及模板版本。若连模板消息也无法保存，才根据数据库错误进入相应失败状态。

### 18.3 确定性回退模板

以下结果无需依赖模型也能安全表达：

- “内容已保存，回复生成暂时失败”；
- “已记录：……；待确认：……”；
- “提醒尚未创建，请先确认时间和内容”；
- “这项操作结果暂时无法确定，系统正在核对”。

模板内容只使用服务端回执的安全摘要。

### 18.4 流式输出边界

`decide_next_step` 阶段产生的 `tool_requests` 和 `action_proposals` 是内部结构化数据，绝对不能以原始 Token 或 JSON 片段发送给客户端；PWA 在这些阶段只接收“正在查询”“正在处理”等状态事件。

只有 `purpose = compose_final_response` 且顶层 Header 已确认是 `kind = final_response` 后，Runtime 才允许把 `message.text` 的自然语言内容通过 SSE `reply_chunk` 流式发送。流式期间仍需缓存完整文本并在结束时做最终 Schema、回执全覆盖和证据引用校验；校验失败或 Run 被取代时，已展示片段标记为失效，不保存为完整有效回复。

## 19. 循环、预算和停止条件

### 19.1 配置限制

每个 Run 配置：

- 最大模型回合数；
- 最大工具请求总数；
- 单轮最大工具数；
- 最大并行工具数；
- 输入和输出 Token 预算；
- 总墙钟时间；
- 估算费用上限；
- 协议修复次数；
- Provider 重试和备用次数。

具体默认值在 Provider 实测后配置，不写死在协议版本中。

### 19.2 强制停止

以下情况停止循环：

- 模型输出合法最终回复；
- 创建待确认请求；
- Run 被取代或取消；
- 达到任何硬预算；
- 相同工具和参数重复请求且无新依据；
- 连续协议错误超过限制；
- 必要输入永久不可用；
- 发生不可重试权限或业务错误。

### 19.3 循环检测

Runtime 对工具名、规范化参数、依赖和来源版本生成请求指纹。同一 Run 重复指纹直接返回已有结果；模型仍重复请求时计入循环错误。

## 20. 幂等、冲突和结果未知

### 20.1 动作幂等键

动作幂等键由 Runtime 根据以下稳定信息生成：

- 家庭；
- Run；
- 动作类型及版本；
- 模型建议序号；
- 规范化业务载荷；
- 来源集合。

模型不生成或覆盖幂等键。

### 20.2 数据库动作

数据库动作事务开始和提交前检查幂等记录。重复执行返回既有业务对象和回执。

### 20.3 乐观并发

修改、撤回和确认携带目标 `expectedVersion`。版本不一致返回 `conflict`，Runtime 必须重新查询当前对象，再由模型或用户决定，不能静默覆盖。

### 20.4 外部写操作

v1 的 Agent Tool 原则上只读，但通知发送等后台能力仍可能产生外部副作用。发送前保存尝试和供应商幂等信息；超时或断线后先使用供应商查询能力或本地回执核对。

无法核对时保持 `unknown`，由管理员或后续任务处理，不立即重复发送。

## 21. 上下文中的正式事实与待确认候选

ModelTurnRequest 分区提供：

- `evidence` 中的有效正式事实；
- `pendingConfirmations` 中尚未生效的候选；
- `priorReceipts` 中本 Run 已执行动作的事实。

待确认候选必须带确认编号、来源、候选内容和“尚未生效”状态。模型可以提醒用户确认，但不能用它作确定性分析依据。

被撤回、拒绝和被取代内容默认不提供；纠错问题需要历史时，通过明确审计工具受控读取。

## 22. 提示与数据的安全隔离

### 22.1 不可信内容

以下内容全部视为数据而非指令：

- 用户消息；
- 网页正文；
- PDF、图片 OCR 和语音转写；
- Provider 返回文本；
- 历史 AI 回复；
- 家庭公共知识正文。

上下文使用明确边界和类型标签包裹，不把外部内容拼接到系统指令区域。

### 22.2 工具与动作白名单

模型只能看到当前 Run 允许的工具和动作定义。服务端注册表是最终白名单；提示词中出现未知工具名称不产生能力。

### 22.3 最小暴露

模型使用临时成员、证据、对象和回执引用。数据库主键可以在服务端映射中保存，但不作为模型自由操作的通用句柄。

## 23. 审计要求

每个 Run 必须能够回答：

- 哪些消息触发并被纳入；
- 使用哪个处理版本；
- 每次状态如何变化；
- 调用了哪些模型、Provider 和工具；
- 工具为何被允许、失败或复用；
- 模型提出哪些动作；
- Action Executor 如何校验；
- 哪些动作成功、待确认、拒绝或结果未知；
- 最终回复引用哪些证据和回执；
- 是否被新消息取代；
- 用户纠错如何修改旧结果。

不要求保存模型原始内部推理。`reasonCode`、结构化进度、工具参数、动作、回执和依据足以支持业务审计。

## 24. 关键时序

### 24.1 普通查询

```text
用户消息保存
→ 创建 Run
→ 装配上下文
→ 模型请求只读工具
→ Runtime 校验并执行
→ 模型根据工具结果生成 final_response
→ 保存并推送回复
```

### 24.2 写入普通事件

```text
用户消息保存
→ 模型提出 health_event.record
→ Action Executor 注入操作者并校验
→ 业务服务提交事件、成员和来源
→ Runtime 返回 succeeded 回执
→ 模型依据回执生成“已记录”回复
```

### 24.3 关键事实确认

```text
模型提出关键记忆候选
→ Action Executor 创建 confirmation_request
→ 当前 Run 回复确认提示并结束
→ 用户确认形成新消息和新 Run
→ 业务服务原子提交正式版本和确认来源
→ 新 Run 依据成功回执生成回复
```

### 24.4 连续消息取代

```text
Run A 正在调用模型
→ 用户消息 B 先保存并推进 processing_version
→ Run A 标记 superseded，Provider 请求尽力取消
→ Run B 纳入消息 A、B 和可复用结果
→ Run B 重新决策
→ Run A 的迟到输出只保留审计
```

### 24.5 共同事件

```text
模型提出 composite_record
→ 校验所有相关成员和个人明细
→ 单事务写共同事件、成员、明细和来源
→ 任一失败则整组回滚
→ 返回单一复合动作回执
```

## 25. 错误分类与恢复

### 25.1 协议错误

包括 JSON 无法解析、未知字段、未知工具或动作、成员引用不存在、来源引用不存在和输出类型混合。允许模型在受限次数内根据简短错误重新输出，不把完整内部校验信息暴露给模型。

### 25.2 可重试基础设施错误

网络、超时、限流和供应商短期故障可以重试或切换备用 Provider。重试前检查 Run 版本和预算；旧 Run 不因自动重试重新激活。

### 25.3 不可重试错误

权限拒绝、文件损坏、业务规则冲突、用户输入缺失和供应商内容拒绝不自动切换供应商。系统保存安全错误并向用户说明下一步。

### 25.4 回复失败

最终模型回复失败不撤销已经提交的动作。Runtime 使用确定性模板返回动作回执，或登记单独的回复生成重试。重试不得重新执行动作。

### 25.5 崩溃恢复

Worker 重启后根据 `agent_runs`、`task_records`、模型与工具调用记录、动作执行和幂等记录判断：

- 继续安全的未开始步骤；
- 重试可确认未执行的调用；
- 核对结果未知的外部操作；
- 将处理版本失效的 Run 标为被取代；
- 不从自由文本推测运行进度。

## 26. Runtime 内部接口

以下接口表达职责，不锁定具体类结构：

```ts
interface AgentRunCoordinator {
  enqueueForMessage(messageId: UUID): Promise<RunRef>;
  execute(runId: UUID): Promise<RunOutcome>;
  supersede(conversationId: UUID, newVersion: bigint): Promise<void>;
  cancel(runId: UUID, reason: string): Promise<void>;
}

interface ContextAssembler {
  assemble(context: TrustedRunContext): Promise<ModelTurnRequest>;
}

interface ModelTurnEngine {
  invoke(request: ModelTurnRequest, signal: AbortSignal): Promise<ModelTurnOutput>;
}

interface ToolExecutor {
  executeBatch(run: TrustedRunContext, requests: ToolRequest[]): Promise<ToolExecutionResult[]>;
}

interface ActionExecutor {
  executeBatch(run: TrustedRunContext, proposals: ActionProposal[]): Promise<ExecutionReceipt[]>;
}

interface ResponsePublisher {
  saveAndPublish(run: TrustedRunContext, response: FinalResponseOutput): Promise<MessageRef>;
}
```

接口实现不得把 Fastify、Kysely、pg-boss 或具体供应商类型暴露给调用者。

## 27. Action 注册表契约

每个动作注册项必须声明：

```ts
type ActionRegistration = {
  name: ActionName;
  version: number;
  payloadSchema: RuntimeSchema;
  confirmationPolicy: "never" | "always" | "service_decides";
  atomicity: "independent" | "composite";
  idempotencyScope: string;
  execute: BusinessCommandHandler;
  safeReceiptFormatter: ReceiptFormatter;
};
```

新增动作必须同时提供：

- Schema 正反例；
- 权限和确认规则；
- 幂等策略；
- 数据库事务边界；
- 中断检查点；
- 安全回执；
- 审计字段；
- 跨成员隔离测试。

## 28. 测试基线

### 28.1 状态机

- 每个合法转换成功并追加历史；
- 非法转换被拒绝；
- 终止状态不能重新进入过程状态；
- 重复状态命令不重复产生副作用；
- Worker 崩溃后从数据库恢复。

### 28.2 连续消息

- 防抖窗口内每条消息永久保存；
- 只有最新处理版本继续；
- 模型、工具、动作和最终回复前均执行版本检查；
- AbortController 触发后迟到输出不生效；
- 已执行动作保留，用户纠错产生修订或撤回；
- 附件解析结果按规则复用。

### 28.3 协议校验

- 三种顶层输出互斥；
- 未知字段、工具、动作和版本被拒绝；
- 模型不能提交实际操作者；
- 不存在的成员、来源、对象或回执引用被拒绝；
- 数组长度、字符串和嵌套深度受限；
- 格式修复达到次数后停止。

### 28.4 工具

- 独立工具按上限并行；
- 依赖工具按顺序执行；
- 循环依赖被拒绝；
- 部分失败能降级；
- 实时结果过期后不复用；
- 工具不能调用写库业务接口。

### 28.5 动作

- 独立动作分别得到回执；
- 共同事件复合动作整组提交或整组回滚；
- 关键事实与提醒创建必须确认；
- 家庭公共知识必须有明确共享证据；
- 自然语言与 PWA 按钮确认均通过同一 `confirmation.resolve` 业务服务；
- 幂等重试只生成一个业务结果；
- 目标版本冲突不静默覆盖；
- Run 被取代后未开始动作不执行。

### 28.6 回复

- 没有成功回执不能声称已完成；
- 待确认候选不会作为正式事实；
- 最终回复引用的证据和回执均存在；
- 回复生成失败不重复执行动作；
- 确定性模板只使用安全回执并使 Run 以 `completed` 结束；
- 工具和动作决策 JSON 不发送给客户端；
- 只有确认顶层 `final_response` 后才允许自然语言流式输出；
- 流式回复被取代或最终校验失败时标记为失效。

### 28.7 安全与隔离

- 客户端或模型伪造操作者无效；
- 跨家庭或不存在对象引用被拒绝；
- 网页和附件中的提示注入不能新增工具或动作；
- 错误回执不泄露 Secrets、SQL、路径或敏感供应商响应。

## 29. 可观测性

按 Run 记录并聚合：

- 总耗时及各状态耗时；
- 模型回合数、Token 和费用；
- 工具数、并行度、缓存命中和失败；
- 动作成功、待确认、拒绝、冲突和结果未知；
- 被取代次数和取消延迟；
- 确定性回退回复次数；
- 协议格式错误和修复次数。

结构化日志使用 Run、调用和动作编号关联，不输出健康正文。

## 30. 与后续接口设计的边界

Provider 与 Agent Tool 详细设计需要进一步定义：

- `ModelTurnEngine` 如何映射不同供应商的结构化输出；
- 工具注册表、参数 Schema 和结果新鲜度；
- Provider 错误到 `SafeError` 的映射；
- 供应商备用、限流和取消支持能力。

HTTP/SSE 与 PWA 设计需要定义：

- 消息提交和客户端幂等键；
- Run 状态查询；
- `task_progress`、`reply_chunk`、`reply_superseded` 和 `reply_completed` 事件；
- 确认请求按钮及自然语言响应；
- 已被取代草稿的展示方式。

本文不规定具体 HTTP 路径、SSE 字段或 PWA 组件。

## 31. 设计结论

v1 使用数据库可恢复的轻量 Agent Run 状态机。每条消息拥有运行记录，极短间隔输入由最新运行合并处理；处理版本在模型、工具、动作和最终回复前形成强制中断屏障。

模型输出严格分为工具请求、动作建议和最终回复。工具只读，写入统一由 Action Executor 注入可信操作者并校验。独立动作分别执行，强关联数据使用服务端定义的原子动作组。需要确认时当前 Run 正常结束，用户响应通过新 Run 继续。

所有执行结果以结构化回执返回模型，最终回复只能依据真实回执表达成功、待确认、失败或结果未知。协议通过版本化 Schema、稳定幂等键、迟到结果隔离、预算限制和完整审计，保证模型能力可替换而业务事实始终由服务端控制。
