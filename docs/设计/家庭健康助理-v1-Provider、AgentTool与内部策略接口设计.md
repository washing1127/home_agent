# 家庭健康助理 v1 Provider、Agent Tool 与内部策略接口设计

> 文档状态：详细设计基线（定稿版）
> 日期：2026-09-28
> 适用范围：家庭健康助理 v1 外部能力适配、只读 Agent Tool、附件编排与内部可替换策略  
> 上位文档：`docs/需求/家庭健康助理-v1-产品需求.md`、`docs/设计/家庭健康助理-v1-总体设计.md`、`docs/设计/家庭健康助理-v1-数据模型与数据库索引设计.md`、`docs/设计/家庭健康助理-v1-Agent运行状态与结构化动作协议.md`

## 1. 文档目的

本文定义：

- Provider 的公共调用、能力声明、错误、取消、重试和备用切换接口；
- 模型、语音、TTS、图片与文档、通知、营养、天气和地点能力的专用契约；
- Agent Tool 的注册、校验、权限、分页、证据和新鲜度契约；
- v1 只读工具目录及两级检索方式；
- Attachment Processor 与外部 Provider 的边界；
- Provider 路由、缓存、摘要、检索和 Token 预算等内部策略接口；
- 配置、Secrets、审计、测试和版本演进要求。

本文不选择具体 API 供应商，不包含供应商 API Key，不连接远程服务器，也不实现适配器代码。

`ChannelAdapter` 不属于外部能力 Provider。PWA 渠道的 HTTP、SSE、上传和身份映射将在后续接口设计中定义；它只能调用应用服务，不能复用 Agent Tool 绕过渠道权限。

## 2. 核心原则

### 2.1 统一业务语义，不追求最低能力交集

核心模块只依赖项目定义的统一接口。每个 Provider 通过能力声明说明是否支持原生 JSON Schema、流式输出、取消、多模态输入、供应商幂等和结果查询等特性。

缺少能力时由适配器执行受控降级，不能把供应商专有判断扩散到 Agent Runtime 和业务服务。

### 2.2 Provider 不接触核心业务写入

Provider 只完成外部能力调用。它不能直接修改成员、健康事件、记忆或家庭公共知识，也不能自行扩大向供应商发送的数据范围。提醒/通知 Provider 在 v1 不装配。

### 2.3 Agent Tool 原则上只读

工具查询业务服务提供的只读视图，或调用只读外部 Provider。所有业务写入统一通过结构化 Action 和 Action Executor。

### 2.4 策略可替换，不建设动态代码平台

Provider、工具和内部策略均通过代码注册并随版本发布。配置可以启用、停用和排序已有实现，但不能下载或加载任意第三方代码。

### 2.5 边界运行时校验

Provider、工具、模型输出、任务载荷和配置均由版本化运行时 Schema 校验。TypeScript 静态类型不能替代运行时校验。

## 3. 公共标识与类型

本文伪类型使用：

```ts
type UUID = string;
type Instant = string;
type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
type SchemaVersion = number;

type ProviderType =
  | "model"
  | "speech_to_text"
  | "text_to_speech"
  | "vision"
  | "document"
  | "notification"
  | "nutrition"
  | "weather"
  | "place";
```

业务内部使用 UUIDv7。模型只看到 Run 内临时引用，不把数据库 UUID 作为可自由操作句柄。

## 4. Provider 公共调用契约

### 4.1 调用上下文

```ts
type ProviderCallContext = {
  providerCallId: UUID;
  purpose: string;
  runId?: UUID;
  taskRecordId?: UUID;
  householdId: UUID;
  configSnapshotId: string;
  idempotencyKey?: string;
  deadlineAt: Instant;
  signal: AbortSignal;
  trace: {
    requestId: string;
    parentCallId?: UUID;
  };
};
```

`householdId` 只用于本地审计和策略，不自动发送给供应商。适配器根据专用请求类型选择最小必要输入。

### 4.2 调用元数据

```ts
type ProviderCallMetadata = {
  providerType: ProviderType;
  providerInstance: string;
  serviceOrModel: string;
  providerRequestId?: string;
  startedAt: Instant;
  finishedAt: Instant;
  latencyMs: number;
  usage?: ProviderUsage;
  estimatedCost?: {
    amount: string;
    currency: string;
    pricingVersion: string;
  };
  cache?: {
    cacheable: boolean;
    validUntil?: Instant;
  };
};
```

### 4.3 统一结果

```ts
type ProviderResult<T> =
  | { ok: true; value: T; metadata: ProviderCallMetadata }
  | { ok: false; error: ProviderError; metadata: ProviderCallMetadata };
```

适配器不通过抛出供应商专有异常表达正常失败。程序错误可以抛出，但 Provider 边界必须捕获、分类并记录。

### 4.4 用量

```ts
type ProviderUsage = {
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
  audioSeconds?: number;
  imageCount?: number;
  documentPages?: number;
  characters?: number;
  providerReportedCost?: string;
};
```

供应商不提供的字段保持缺省，不能伪造为零。估算费用使用版本化价格配置计算，并与供应商报告费用分开保存。

## 5. 能力声明

### 5.1 公共能力

```ts
type ProviderCapabilities = {
  supportsAbort: boolean;
  supportsProviderIdempotency: boolean;
  supportsResultLookup: boolean;
  reportsUsage: boolean;
  reportsCost: boolean;
  maxRequestBytes?: number;
  maxConcurrency?: number;
};
```

### 5.2 模型能力

```ts
type ModelCapabilities = ProviderCapabilities & {
  supportsNativeJsonSchema: boolean;
  supportsStructuredStreaming: boolean;
  supportsTextStreaming: boolean;
  supportsImages: boolean;
  supportsAudio: boolean;
  supportsPdf: boolean;
  maxInputTokens: number;
  maxOutputTokens: number;
};

type SpeechToTextCapabilities = ProviderCapabilities & {
  acceptedMediaTypes: string[];
  maxAudioSeconds: number;
  supportsSegmentTimestamps: boolean;
  supportsWordTimestamps: boolean;
  supportsSpeakerDiarization: boolean;
  supportedLanguages: string[];
  supportedDialects?: string[];
};

type TextToSpeechCapabilities = ProviderCapabilities & {
  maxCharacters: number;
  supportedLanguages: string[];
  supportedVoices: string[];
  outputMediaTypes: string[];
  supportsAudioStreaming: boolean;
};

type DocumentCapabilities = ProviderCapabilities & {
  acceptedMediaTypes: string[];
  maxPages?: number;
  supportsTextLocations: boolean;
  supportsStructuredExtraction: boolean;
};

type NotificationCapabilities = ProviderCapabilities & {
  supportsWebPush: boolean;
  supportsDeliveryLookup: boolean;
  maxPayloadBytes: number;
};
```

能力由适配器与配置共同给出，并在启动时校验。不能只相信供应商营销名称；上线前通过合约测试确认。

### 5.3 能力不是授权

Provider 声明支持图片，不表示当前 Run 可以发送任意图片。数据选择仍由附件策略、权限和最小发送规则决定。

## 6. Provider 错误模型

### 6.1 错误类别

```ts
type ProviderErrorCategory =
  | "network"
  | "timeout"
  | "rate_limited"
  | "service_unavailable"
  | "invalid_request"
  | "authentication"
  | "quota_exhausted"
  | "content_rejected"
  | "invalid_response"
  | "cancelled"
  | "result_unknown"
  | "internal_adapter_error";

type ProviderError = {
  category: ProviderErrorCategory;
  code: string;
  retryable: boolean;
  switchProviderAllowed: boolean;
  retryAfterMs?: number;
  safeMessage: string;
  providerStatus?: number;
};
```

`safeMessage` 不包含请求正文、API Key、内部 URL、堆栈或供应商敏感响应。

### 6.2 错误到行为的基线映射

| 类别 | 同 Provider 重试 | 切换备用 | 说明 |
| --- | --- | --- | --- |
| `network` | 是 | 是 | 受剩余预算和次数限制 |
| `timeout` | 是 | 是 | 先确认 Run 仍有效 |
| `rate_limited` | 按 `retryAfter` | 是 | 不进行紧密循环 |
| `service_unavailable` | 是 | 是 | 可触发暂时停用 |
| `invalid_request` | 否 | 否 | 适配器或请求问题 |
| `authentication` | 否 | 否 | 配置错误，通知管理员 |
| `quota_exhausted` | 否 | 否 | 配额和预算问题通知管理员，不由请求临时绕过 |
| `content_rejected` | 否 | 否 | 不通过换供应商绕过安全拒绝 |
| `invalid_response` | 有限修复 | 否 | 结构化解析失败单独处理，不自动换供应商 |
| `cancelled` | 否 | 否 | Run 失效或用户取消 |
| `result_unknown` | 先核对 | 否 | 禁止直接重复外部写入 |
| `internal_adapter_error` | 否 | 否 | 代码问题，进入诊断 |

### 6.3 HTTP 映射只是输入

HTTP 408、429、5xx 等可以帮助分类，但不能仅按状态码决定。适配器需要结合供应商错误码、是否收到完整响应、取消原因和操作类型生成统一错误。

## 7. Provider 注册、配置与路由

### 7.1 注册表

```ts
type ProviderRegistration<TProvider> = {
  providerType: ProviderType;
  adapterName: string;
  adapterVersion: string;
  configSchema: RuntimeSchema;
  create(config: ValidatedConfig, secrets: SecretResolver): TProvider;
};
```

注册表由代码构建。配置只能引用已注册 `adapterName`。

### 7.2 实例配置

```ts
type ProviderInstanceConfig = {
  instanceName: string;
  providerType: ProviderType;
  adapterName: string;
  enabled: boolean;
  endpoint?: string;
  serviceOrModel: string;
  secretRefs: Record<string, string>;
  capabilities: JsonValue;
  limits: JsonValue;
  pricingRef?: string;
};
```

普通配置保存 Secret 引用，不保存 Secret 值。配置快照生成不可变编号，每次调用记录实际快照。

### 7.3 路由策略

```ts
interface ProviderRouter {
  select(request: ProviderSelectionRequest): Promise<ProviderSelection>;
  report(result: ProviderAttemptSummary): Promise<void>;
}
```

选择输入包括能力要求、首选实例、备用顺序、数据类型、预算、剩余时间和近期健康状态。路由器不能根据健康正文做未经设计的供应商选择。

### 7.4 暂时停用

某实例连续出现可重试服务故障达到配置阈值后，路由策略在冷却期内跳过它。认证、配额和适配器错误直接标记需要管理员处理，不通过高频探测恢复。

暂时停用只影响新调用。进行中的调用保留原实例记录。冷却结束后允许少量探测请求，成功后恢复，失败则延长冷却。

v1 可以在 Worker 进程内维护短期停用状态，并以 `provider_calls` 做事后观测；不为此引入分布式熔断组件。多 Worker 扩展后再评估共享状态。

### 7.5 备用选择

每次备用尝试创建独立 `provider_calls`。切换前重新检查 Run、截止时间、Token 和费用预算。已被取代的 Run 不因备用逻辑继续调用。

## 8. ModelProvider

### 8.1 接口

```ts
interface ModelProvider {
  readonly capabilities: ModelCapabilities;

  decideNextStep(
    context: ProviderCallContext,
    request: StructuredDecisionRequest,
  ): Promise<ProviderResult<StructuredDecisionResult>>;

  composeFinalResponse(
    context: ProviderCallContext,
    request: FinalResponseRequest,
  ): Promise<ProviderResult<FinalResponseResult>>;
}
```

`decideNextStep` 只产生 `tool_requests` 或 `action_proposals`，也可以在无需动作时产生完整 `final_response`。只要是结构化决策，其原始 Token 不发送给客户端。

`composeFinalResponse` 的用途已经被 Runtime 锁定，只允许返回最终自然语言回复结构。

### 8.2 结构化决策请求

```ts
type StructuredDecisionRequest = {
  protocol: "home-health-agent/model-turn/v1";
  messages: ModelContextMessage[];
  tools: ModelToolDefinition[];
  actions: ModelActionDefinition[];
  outputSchema: JsonSchema;
  maxOutputTokens: number;
  temperature?: number;
};
```

适配器不得把供应商私有会话记忆当作业务上下文。每次请求由本系统提供完整必要上下文。

### 8.3 原生 Schema 路径

供应商支持严格 JSON Schema 时，适配器使用原生结构化输出，并在收到完整结果后再次执行本地运行时校验。供应商声称已校验不能替代本地验证。

### 8.4 降级解析路径

不支持原生 Schema 时：

1. 适配器通过系统提示明确只返回 JSON；
2. 完整缓冲结构化决策响应，不向客户端流式展示；
3. 提取唯一 JSON 对象；
4. 运行严格 Schema 校验；
5. 失败时使用精简校验错误进行有限次数修复；
6. 仍失败则返回 `invalid_response`。

修复调用是新的 Provider 调用尝试，记录 Token 和费用。禁止使用正则拼凑缺字段后默默接受。

### 8.5 最终回复流

```ts
type FinalResponseResult =
  | { mode: "complete"; output: FinalResponseOutput }
  | {
      mode: "stream";
      header: ValidatedFinalResponseHeader;
      chunks: AsyncIterable<TextChunk>;
      completed: Promise<FinalResponseOutput>;
    };
```

只有适配器已经确认调用用途和顶层结果是 `final_response` 后，Runtime 才能转发文本块。结束时仍需得到完整结构并执行回执全覆盖、证据引用和长度校验。

供应商不支持安全结构化流时，适配器使用 `complete`，由 Web 层一次发送完整回复。

### 8.6 取消

适配器把 `AbortSignal` 映射到供应商 SDK 或 HTTP 客户端。若 SDK 不支持可靠取消，能力声明为 false；Runtime 仍停止等待迟到结果，但不能宣称已终止供应商处理。

## 9. SpeechToTextProvider

### 9.1 接口

```ts
interface SpeechToTextProvider {
  readonly capabilities: SpeechToTextCapabilities;
  transcribe(
    context: ProviderCallContext,
    request: TranscriptionRequest,
  ): Promise<ProviderResult<TranscriptionResult>>;
}
```

### 9.2 请求

```ts
type TranscriptionRequest = {
  audio: ProviderFileInput;
  languageHints: string[];
  dialectHints?: string[];
  speakerHints?: string[];
  timestamps: "none" | "segment" | "word";
  contextTerms?: string[];
};
```

方言提示和家庭称呼只发送完成转写所需的最小集合。不得把完整健康档案作为 ASR 提示。

### 9.3 结果

```ts
type TranscriptionResult = {
  text: string;
  detectedLanguage?: string;
  detectedDialect?: string;
  segments: Array<{
    startMs: number;
    endMs: number;
    text: string;
    confidence?: number;
    speakerLabel?: string;
  }>;
  warnings: string[];
};
```

置信度缺失时保持缺省。药名、剂量等关键内容无论置信度高低都按业务规则确认。

### 9.4 能力与限制

声明支持的音频格式、最大时长、最大字节、时间戳粒度、说话人分离和方言。Attachment Processor 在调用前决定是否转码或分段；Provider 不自行访问服务器任意文件路径。

## 10. TextToSpeechProvider

### 10.1 接口

```ts
interface TextToSpeechProvider {
  readonly capabilities: TextToSpeechCapabilities;
  synthesize(
    context: ProviderCallContext,
    request: SpeechSynthesisRequest,
  ): Promise<ProviderResult<SpeechSynthesisResult>>;
}
```

### 10.2 请求与结果

请求包含已经保存的 AI 回复文本、语言、声音配置引用、语速和输出格式。不得让 TTS Provider 重新改写回复。

结果包含音频流或受控临时文件、媒体类型、字节数、时长和供应商元数据。Attachment Processor 校验后写入派生文件存储。

同一回复文本、声音配置和 Provider 版本可以按内容指纹缓存。文字回复永久保存，TTS 缓存可以清理和重建。

## 11. DocumentProvider 与 VisionProvider

### 11.1 边界

图片理解和文档理解可以由同一家供应商提供，但接口按输入语义区分。适配器可以同时实现两个接口。

```ts
interface VisionProvider {
  readonly capabilities: DocumentCapabilities;
  analyzeImage(
    context: ProviderCallContext,
    request: ImageAnalysisRequest,
  ): Promise<ProviderResult<ImageAnalysisResult>>;
}

interface DocumentProvider {
  readonly capabilities: DocumentCapabilities;
  analyzeDocument(
    context: ProviderCallContext,
    request: DocumentAnalysisRequest,
  ): Promise<ProviderResult<DocumentAnalysisResult>>;
}
```

### 11.2 请求

请求只包含已验证文件输入、任务类型、允许提取的字段 Schema、页码范围、语言提示和最大输出大小。

任务类型包括：

- 饮食图片初步识别；
- 体检报告字段提取；
- 药盒或处方图片读取；
- 通用 PDF 正文及布局提取；
- 公开清单或医疗文档读取。

### 11.3 结果

结果包含：

- 页面或图像区域；
- 文字块及位置；
- 按请求 Schema 提取的候选字段；
- 无法辨认、缺页、模糊和截断警告；
- Provider 给出的置信信息；
- 对应原件哈希和处理版本。

Provider 结果是候选派生数据，不自动成为健康事实。关键字段仍经 Action Executor 和确认流程。

### 11.4 文件传递

适配器通过受控文件流、短期签名地址或供应商上传接口传递文件。不能向供应商暴露服务器真实文件路径或永久公开 URL。临时远端文件如可删除，应记录并按策略清理。

## 12. NotificationProvider

> v1 状态：提醒与通知能力整体取消；本接口仅作为未装配的未来扩展保留。

### 12.1 接口

```ts
interface NotificationProvider {
  readonly capabilities: NotificationCapabilities;
  send(
    context: ProviderCallContext,
    request: NotificationRequest,
  ): Promise<ProviderResult<NotificationSendResult>>;
  lookupResult?(
    context: ProviderCallContext,
    providerRequestId: string,
  ): Promise<ProviderResult<NotificationSendResult>>;
}
```

仓库可以保留 Web Push 适配器，但 v1 默认配置不装配 `NotificationProvider`。Web/Worker 启动和健康检查不得要求通知 Provider 存在。默认关闭时不应使用一个伪造成功的 No-op Provider；应在装配边界直接省略该能力。若未来确需 No-op 诊断实现，只能明确返回 `disabled`，不得伪造 `accepted`，也不得计入 Provider 故障。

### 12.2 结果

仅在未来经过新评审并显式启用通知能力时，返回已接受、明确失败或结果未知。HTTP 接受只代表推送服务接收，不代表手机一定展示。

### 12.3 外部写入安全

仅在通知能力显式启用并实际准备发送时，才持久化 `push_attempts`。默认关闭时不得新增 Push Subscription、Push Attempt、`notification.push/v1`、`notification.reconcile_unknown/v1`、失败重试、unknown 记录或相关错误告警。未来发送结果未知时优先查询；供应商不支持查询时保持未知并按通知专用规则处理，不把通用网络重试直接等同于再次推送。

## 13. NutritionProvider

```ts
interface NutritionProvider {
  readonly capabilities: ProviderCapabilities;
  searchFoods(
    context: ProviderCallContext,
    request: FoodSearchRequest,
  ): Promise<ProviderResult<FoodSearchResult>>;
  getFoodDetails(
    context: ProviderCallContext,
    request: FoodDetailsRequest,
  ): Promise<ProviderResult<FoodDetailsResult>>;
}
```

搜索输入包括规范化食物名、地区或品牌提示和分页；结果返回供应商食物引用、名称、标准份量、可用营养字段和数据版本。

详情输入使用供应商适配器持有的受控食物引用，输出包含每标准份量营养数据、单位、来源和更新时间。Agent Tool 再根据用户实际摄入估算，不能让 Provider 结果自动等同个人实际摄入。

## 14. WeatherProvider

```ts
interface WeatherProvider {
  readonly capabilities: ProviderCapabilities;
  getCurrent(
    context: ProviderCallContext,
    request: WeatherRequest,
  ): Promise<ProviderResult<CurrentWeather>>;
  getForecast(
    context: ProviderCallContext,
    request: WeatherForecastRequest,
  ): Promise<ProviderResult<WeatherForecast>>;
  getAlerts(
    context: ProviderCallContext,
    request: WeatherRequest,
  ): Promise<ProviderResult<WeatherAlerts>>;
}
```

请求使用 PlaceProvider 解析后的规范地点或经用户授权的坐标，不把自由文本直接拼入供应商 URL。结果保存观测或预报时间、时区、单位、来源和有效期。

`WeatherRequest` 包含规范地点引用或坐标、单位制和语言；`WeatherForecastRequest` 另包含起止时间及允许的最大预报点数。结果类型分别包含当前观测、带时间点的预报数组或有效预警数组，均要求来源时间和时区。

外部 API 不可用时返回缺失，不使用缓存冒充实时数据。过期数据只能带明确时间用于历史说明。

## 15. PlaceProvider

```ts
interface PlaceProvider {
  readonly capabilities: ProviderCapabilities;
  searchPlaces(
    context: ProviderCallContext,
    request: PlaceSearchRequest,
  ): Promise<ProviderResult<PlaceSearchResult>>;
  getPlaceDetails(
    context: ProviderCallContext,
    request: PlaceDetailsRequest,
  ): Promise<ProviderResult<PlaceDetails>>;
}
```

结果包含受控地点引用、名称、地址、坐标、类别、更新时间和供应商来源。地点描述不足时模型不能自行补造属性。

`PlaceSearchRequest` 包含查询文字、可选区域、类别、语言和数量上限；`PlaceDetailsRequest` 只接受前一步返回并由适配器验证的供应商地点引用。

地点搜索和详情是两级接口，搜索结果限制数量。供应商地点引用不直接成为系统永久业务标识；缓存记录携带 Provider 实例和版本。

## 16. Attachment Processor

### 16.1 定位

`AttachmentProcessor` 是应用内部编排器，不是外部 Provider。它负责根据附件类型、大小、任务目的和 Provider 能力选择处理路线。

```ts
interface AttachmentProcessor {
  plan(attachmentId: UUID, purpose: AttachmentPurpose): Promise<AttachmentPlan>;
  execute(plan: AttachmentPlan, context: TaskContext): Promise<AttachmentProcessingResult>;
  cancel(attachmentId: UUID, reason: string): Promise<void>;
}
```

`TaskContext` 显式提供受控进度报告器：

```ts
type TaskProgress = {
  schemaVersion: 1;
  stage: "validating" | "transcoding" | "transcribing" | "parsing" | "extracting" | "comparing" | "finalizing";
  completedUnits?: number;
  totalUnits?: number;
  percent?: number;
  userMessageKey: string;
};

type TaskContext = {
  taskRecordId: UUID;
  signal: AbortSignal;
  reportProgress(progress: TaskProgress): Promise<void>;
};
```

`userMessageKey` 引用客户端可本地化的安全文案，不接受 Provider 返回的任意健康正文。进度先持久化到任务记录，再通过 PostgreSQL 通知唤醒 Web 进程并发送 SSE。实现需要合并高频分段进度，限制写库和通知频率；百分比只有在总工作量可靠时才提供，不能伪造精度。

### 16.2 处理步骤

可组合：

- 文件类型和限制校验；
- 音频转码与分段；
- ASR；
- 图片缩放或分块；
- PDF 分页；
- OCR、布局和字段提取；
- 多页结果合并；
- 质量检查；
- 派生结果保存和来源位置映射。

### 16.3 可复用结果

复用键至少包含原件哈希、处理目的、处理器版本、Provider 实例、模型或服务版本、请求 Schema 版本和关键参数。

Run 被取代不自动取消安全、可复用的基础处理。用户明确取消时，停止尚可停止的步骤；已经完成的派生结果保留并标明未被后续业务采用。

### 16.4 大文件

超限文件在调用 Provider 前拒绝或按明确能力分段。分段结果保留页码和时间偏移，合并失败不删除已成功分段及原件。

### 16.5 质量门槛

模糊、缺页、无法识别或结构不完整时返回警告，不用模型补猜。Action Executor 根据字段重要性决定追问、确认或只保留候选。

## 17. Agent Tool 公共接口

### 17.1 工具接口

```ts
interface AgentTool<TInput, TOutput> {
  readonly definition: AgentToolDefinition<TInput, TOutput>;
  execute(
    context: ToolExecutionContext,
    input: TInput,
  ): Promise<ToolResult<TOutput>>;
}
```

### 17.2 工具定义

```ts
type AgentToolDefinition<TInput, TOutput> = {
  name: string;
  version: number;
  description: string;
  inputSchema: RuntimeSchema<TInput>;
  outputSchema: RuntimeSchema<TOutput>;
  accessPolicy: string;
  dataClass: "household" | "health" | "external_public";
  freshnessPolicy: FreshnessPolicy;
  pagination: "none" | "cursor";
  maxResultItems: number;
  maxResultBytes: number;
  timeoutMs: number;
  cachePolicy: CachePolicy;
};
```

工具描述只说明何时使用和返回什么，不包含权限绕过提示或供应商 Secret。

### 17.3 执行上下文

```ts
type ToolExecutionContext = {
  runId: UUID;
  householdId: UUID;
  operatorMemberId: UUID;
  processingVersion: bigint;
  memberRefs: ReadonlyMap<string, UUID>;
  evidenceRefs: ReadonlySet<string>;
  deadlineAt: Instant;
  signal: AbortSignal;
  budget: ToolBudget;
};
```

工具内部可以使用真实编号，但模型输入输出只使用临时引用。

### 17.4 工具结果

```ts
type ToolResult<T> = {
  status: "succeeded" | "failed" | "timed_out" | "cancelled";
  data?: T;
  evidence: ToolEvidence[];
  page?: {
    nextCursor?: string;
    hasMore: boolean;
  };
  retrievedAt: Instant;
  validUntil?: Instant;
  warnings: string[];
  error?: SafeError;
};
```

Runtime 在返回模型前把内部来源转换为本 Run 的 `evidenceRef` 和对象引用。

### 17.5 分页游标

游标由服务端签名或使用不可篡改的编码，包含稳定排序位置、查询指纹和过期时间。模型不能通过修改游标扩大成员或时间范围。

每次翻页仍重新执行权限、Run 版本和预算检查。

## 18. 两级检索模式

### 18.1 第一级：搜索和筛选

搜索工具只返回有限候选：

- 临时对象引用；
- 标题或短摘要；
- 相关成员引用；
- 时间范围；
- 正式或待确认状态；
- 来源类型；
- 是否存在更多详情。

不得在搜索结果中返回整份报告、长对话或全量附件文本。

### 18.2 第二级：详情和证据展开

详情工具接收第一级返回的临时引用，并返回必要的结构化内容、原始片段、附件页或来源链。Runtime 验证该引用属于当前 Run 的候选集合。

### 18.3 多轮限制

模型可以多轮缩小成员、时间、类别和关键词，但受以下限制：

- 搜索轮数；
- 每页结果数；
- 展开对象数；
- 总返回字节；
- Token、时间和费用；
- 重复查询指纹。

## 19. 家庭健康只读工具

### 19.1 `health_history.search/v1`

输入：

```ts
type HealthHistorySearchInput = {
  relatedMemberRefs: string[];
  eventKinds?: string[];
  timeRange?: { from?: string; to?: string };
  keywords?: string[];
  includeCommonEvents?: boolean;
  status: "effective" | "effective_and_pending";
  cursor?: string;
  limit: number;
};
```

输出候选事件引用、类别、时间、短摘要、相关成员、确认状态、记录者类型和来源类型。`effective_and_pending` 把待确认项放在独立数组并明确未生效。

### 19.2 `health_event.get/v1`

输入一个或少量 `eventRef`，输出当前有效版本、共同事件成员、个人明细、来源摘要和关联事件。默认不返回撤回历史；纠错场景使用专门审计读取权限。

### 19.3 `examination.search/v1`

按成员、报告日期、项目代码、异常状态和关键词搜索报告及指标，返回有限候选和数据覆盖范围。

### 19.4 `examination.get/v1`

展开报告或指标，返回原始项目名、规范编码、结果、单位、参考范围、确认状态以及具体图片或 PDF 页来源引用。

### 19.5 `memory.search/v1`

按相关成员、记忆类别、有效时间和关键词搜索当前有效记忆。可选返回独立待确认候选区块，不把它们混作正式事实。

### 19.6 `memory.get/v1`

展开当前版本、陈述性质、确认状态、来源和最后更新时间。普通查询不返回全部历史版本。

## 20. 对话与证据工具

### 20.1 `conversation.search/v1`

按当前成员聊天空间、相关成员、时间、话题和关键词搜索消息片段、处理批次摘要和话题摘要。

跨成员健康查询不能借此任意浏览其他成员完整原始聊天；应优先使用健康事件和记忆工具。只有当前回答确需原始证据且访问规则允许时，才返回受限片段。

### 20.2 `evidence.get/v1`

根据当前 Run 已获得的 `evidenceRef` 展开：

- 原始消息局部文本；
- 转写时间段；
- 图片区域；
- PDF 页面和文本位置；
- 工具结果来源；
- 用户确认消息。

单次展开限制数量和字节。附件二进制本体不直接交给文本模型；需要多模态时由 Context Assembler 和 ModelProvider 按最小范围传递。

## 21. 提醒、待办与日程工具关闭

`reminder.list/v1`、`reminder.get/v1` 及其他提醒、待办、普通清单或日程工具不注册到 v1 `ToolRegistry`，不出现在模型工具 Schema 中，也不得由 Context Assembler 旁路读取。历史工具实现可以留在代码库，但调用必须因未注册而被拒绝。未来重新启用须经过新的产品需求、交互、安全和架构评审并发布新的工具目录版本。

## 22. 外部数据工具

### 22.1 `nutrition.search/v1`

调用 NutritionProvider 搜索食物，返回有限候选、标准份量、数据来源和更新时间。结果使用临时 `foodRef`。

### 22.2 `nutrition.get/v1`

根据 `foodRef` 取得营养详情，并可接收规范份量用于确定性换算。工具必须把标准数据、用户份量假设和计算结果分开返回。

所有数值乘除、单位归一和营养合计由 Agent Tool 中经过测试的确定性代码完成。模型只提供经 Schema 校验的份量、重量或倍数候选，不能负责心算营养数值。换算过程返回原始标准值、规范单位、份量假设、公式版本和计算结果；mg、g、kcal 与 kJ 等换算使用固定单位表和明确舍入规则。

### 22.3 `weather.get/v1`

输入规范地点引用、所需时间范围和类型：当前、预报或预警。返回观测或预报时间、时区、单位、来源和有效期。

### 22.4 `place.search/v1`

输入地点文字、可选区域和类别，返回有限 `placeRef` 候选。不能接受任意供应商 URL。

### 22.5 `place.get/v1`

根据 `placeRef` 返回地址、坐标、类别、基础详情、来源和更新时间。不存在的信息保持缺失。

### 22.6 `web_page.fetch/v1`

只接受用户消息中已经出现并由 Runtime 建立临时引用的公开 HTTP/HTTPS URL，不接受模型自由构造任意 URL。

执行受总体设计规定的 SSRF 防护：实际 Socket 地址校验、IPv4/IPv6 非公网地址拒绝、受控逐跳重定向、响应大小和超时限制。

结果返回标题、正文片段、规范 URL、抓取时间、内容类型、截断和可信度警告。网页内容始终标记为不可信外部数据。

登录要求、脚本渲染、付费限制、内容类型不支持或抓取失败时，工具通过 `SafeError.userMessageHint` 返回由服务端错误代码映射的标准提示，不依赖模型自由发挥：

> 未能直接读取该网页内容（可能需要登录或依赖脚本渲染）。建议直接复制页面文字发送，或者截屏、保存为 PDF 后上传。

具体措辞可以本地化，但错误代码与可行动选项必须稳定；提示不得包含目标内网地址、解析 IP 或底层安全拦截细节。

## 23. Tool 注册与暴露

### 23.1 注册表

```ts
interface AgentToolRegistry {
  register(tool: AgentTool<unknown, unknown>): void;
  get(name: string, version: number): AgentTool<unknown, unknown>;
  listForRun(policy: ToolExposurePolicy): ModelToolDefinition[];
}
```

重复名称和版本在启动时失败。工具实现与 Schema 版本一同注册。

### 23.2 每 Run 最小暴露

Context Assembler 根据消息类型、启用能力、权限和预算只向模型展示可能需要的工具。例如没有用户 URL 时不暴露 `web_page.fetch`，没有地点需求时可以不暴露地点详情工具。

模型未看到的工具即使存在于注册表也不能调用。

### 23.3 工具升级

不兼容输入输出创建新版本。旧版本只在仍有未完成 Run 或重试任务时保留；模型定义默认只暴露当前版本。

## 24. 缓存与新鲜度

### 24.1 缓存不是业务事实

缓存保存 Provider 或工具结果，不能代替健康事件、营养估算和正式来源。回答实际使用缓存时仍记录原始 Provider、获取时间和有效期。

### 24.2 新鲜度策略

```ts
type FreshnessPolicy =
  | { kind: "immutable_by_content" }
  | { kind: "ttl"; ttlMs: number }
  | { kind: "provider_versioned" }
  | { kind: "never_cache" };
```

基线：

- 原件哈希对应的附件解析：按内容和处理版本复用；
- 营养标准条目：按 Provider 数据版本或较长 TTL；
- 当前天气和预警：短 TTL；
- 地点基础详情：中等 TTL；
- 网页正文：短 TTL，回答时显示抓取时间；
- 健康业务查询：依赖业务版本，通常不跨 Run 缓存完整结果。

### 24.3 缓存键

包含工具或 Provider 名称、版本、规范化参数、来源版本、配置快照和权限相关范围。不能只用用户原始字符串作为键。

## 25. 内部策略接口

### 25.1 Provider 选择

```ts
interface ProviderSelectionStrategy {
  select(input: ProviderSelectionInput): ProviderCandidate[];
}
```

按能力、启用状态、首选与备用顺序、暂时停用、预算和数据限制返回候选。策略不读取健康正文。

### 25.2 重试与备用

```ts
interface ProviderRetryStrategy {
  next(input: RetryDecisionInput):
    | { kind: "retry_same"; delayMs: number }
    | { kind: "switch_provider"; providerInstance: string }
    | { kind: "stop" };
}
```

决策输入包含统一错误、尝试次数、剩余时间、费用和 Run 状态。

### 25.3 工具结果新鲜度

```ts
interface FreshnessStrategy {
  evaluate(candidate: CachedResult, now: Instant): "fresh" | "stale_usable" | "expired";
}
```

`stale_usable` 只能用于明确标注历史时间的回答，不能冒充当前事实。

### 25.4 对话批次切分

```ts
interface ConversationBatchingStrategy {
  decide(input: ConversationBatchingInput):
    | { kind: "wait" }
    | { kind: "close_batch"; endSequenceNo: bigint; reason: string };
}
```

默认考虑一小时空闲、消息数量、Token 数和每日补漏。时间切片不等于话题。

### 25.5 摘要策略

```ts
interface SummaryStrategy {
  plan(input: SummaryPlanningInput): SummaryJobPlan[];
  validate(output: SummaryCandidate): SummaryValidationResult;
}
```

策略决定批次、话题和成员时期摘要何时生成或重建。摘要永远引用来源，不直接写正式健康事实。

### 25.6 检索策略

```ts
interface RetrievalStrategy {
  plan(input: RetrievalIntent): RetrievalPlan;
  rank(input: RetrievalCandidates): RankedCandidates;
}
```

先执行成员、时间、类别和状态过滤，再用关键词、`pg_trgm`、摘要和模型有限筛选。策略不得绕过正式事实与待确认候选分区。

### 25.7 Token 预算策略

```ts
interface ContextBudgetStrategy {
  allocate(input: ContextBudgetInput): ContextAllocation;
}
```

优先保留当前消息、成员归属、关键事实、必要原始证据和有效工具结果。256k 是可配置上限，不是填充目标。

### 25.8 附件路线策略

```ts
interface AttachmentRoutingStrategy {
  plan(input: AttachmentRoutingInput): AttachmentPlan;
}
```

根据媒体类型、大小、页数、任务目的、Provider 能力、隐私和费用决定处理步骤。它不能跳过原件保存和质量检查。

## 26. 配置结构

### 26.1 顶层配置

```ts
type ExternalCapabilitiesConfig = {
  providers: ProviderInstanceConfig[];
  routes: Record<ProviderType, ProviderRouteConfig>;
  tools: ToolEnablementConfig[];
  strategies: StrategyConfig;
  budgets: BudgetConfig;
};
```

### 26.2 路由配置

```ts
type ProviderRouteConfig = {
  preferred: string;
  fallbacks: string[];
  retry: {
    maxAttemptsPerProvider: number;
    baseDelayMs: number;
    maxDelayMs: number;
  };
  circuit: {
    failureThreshold: number;
    cooldownMs: number;
    probeLimit: number;
  };
};
```

启动时验证实例存在、类型匹配、能力满足、备用无重复和 Secret 引用可解析。生产配置错误应阻止相关能力启用，而不是运行到用户请求时才发现。

### 26.3 配置快照

应用启动或热加载受控配置时生成快照编号和内容哈希。每个任务与 Provider 调用记录使用的快照。Secret 值不进入快照，只保存 Secret 名称和不可逆版本标识。

v1 可以要求重启后应用配置，不必须实现复杂热加载。更换供应商不迁移健康业务数据。

## 27. SecretResolver

```ts
interface SecretResolver {
  resolve(ref: string): Promise<SecretValue>;
}
```

`SecretValue` 只允许在 Provider 工厂和调用适配器的最小作用域内使用，禁止序列化、打印或放入错误对象。测试使用假的 SecretResolver。

客户端、模型、Agent Tool 和普通业务服务永远不能访问 SecretResolver。

## 28. Provider 文件输入

```ts
type ProviderFileInput = {
  mediaType: string;
  byteSize: number;
  contentHash: string;
  openStream: () => AsyncIterable<Uint8Array>;
};
```

接口不给 Provider 任意本地路径读取能力。适配器只能读取 Attachment Processor 明确提供的文件流。

需要临时签名 URL 时，由专用短期文件出口生成，限制单文件、用途、有效期和访问次数，不产生永久公网附件地址。

## 29. 安全边界

### 29.1 数据最小化

每个 Provider 方法定义允许发送的数据字段。适配器不得为了“提高效果”自动附加完整成员档案或全部历史。

### 29.2 Prompt Injection

网页、附件、工具结果和历史 AI 回复以数据块传递。它们不能新增工具、动作、Provider 或权限。工具注册表与动作注册表是唯一能力来源。

### 29.3 SSRF

`web_page.fetch` 只能使用 Runtime 从用户消息建立的 URL 引用。网络客户端在实际 Socket 连接层校验解析地址，拒绝 IPv4/IPv6 非公网地址，并对每次重定向重复校验。

### 29.4 日志

日志记录 Provider 实例、调用编号、工具名、状态、耗时、计量和错误类别。默认不记录请求正文、工具完整结果、健康数值、文件内容或 Secret。

## 30. 审计与计量

每次 Provider 调用记录：

- 调用目的和关联 Run 或任务；
- 配置快照；
- 实例、服务或模型；
- 能力路径和是否使用降级；
- 尝试、重试、备用和暂时停用；
- 耗时、用量和费用；
- 取消请求及最终可观测结果；
- 统一错误分类。

每次工具调用记录：

- 工具及版本；
- 参数指纹和查询范围摘要；
- 权限决策；
- 缓存命中和新鲜度；
- 返回项目数、字节和来源；
- 失败、取消和是否提供给模型。

## 31. 测试基线

### 31.1 Provider 合约测试

每个适配器必须通过同一套合约：

- 能力声明与实际行为一致；
- 输入输出运行时校验；
- 超时和取消；
- 用量、费用和请求编号映射；
- 所有供应商错误映射到统一类别；
- 响应正文不进入普通日志；
- Secret 不被序列化；
- 文件大小和类型限制。

### 31.2 模型 Provider

- 原生 JSON Schema 结果仍做本地校验；
- 非原生路径完整缓冲并有限修复；
- 工具和动作 JSON 不流向 PWA；
- 只有最终回复文本允许安全流式；
- 流结束执行完整回执和证据校验；
- AbortSignal 触发后迟到结果不生效；
- 备用尝试分别计量。

### 31.3 错误与路由

- 网络、超时、限流和服务不可用按策略重试或切换；
- 内容拒绝和参数错误不切换；
- 认证错误进入管理员诊断；
- 连续临时故障触发冷却；
- 冷却探测成功和失败路径；
- Run 失效后不启动备用调用。

### 31.4 Agent Tool

- 所有工具只读；
- 临时成员和对象引用不能伪造；
- 搜索结果数量、字节和分页受限；
- 游标不能扩大查询范围；
- 正式事实与待确认候选分区；
- 搜索后才能展开详情；
- 跨成员原始聊天不能被任意浏览；
- 过期实时结果不冒充当前数据；
- 工具失败支持部分降级。

### 31.5 附件处理

- 原件先保存；
- Provider 只得到受控文件流；
- 分段结果保留页码和时间偏移；
- Run 被取代后可复用任务继续；
- 用户明确取消停止可取消步骤；
- 模糊、缺页和截断不被猜测补全；
- 进度先持久化再通知，断线后可恢复；
- 高频分段进度被合并，未知总量不伪造百分比。

### 31.6 外部工具安全

- URL 只能来自用户消息引用；
- IPv4、IPv6、DNS 重绑定和重定向绕过被拒绝；
- 网页提示注入不能改变工具或动作白名单；
- 地点和天气缺失字段不被编造；
- 推送结果未知不直接重复发送；
- 网页抓取失败按错误代码返回标准行动提示；
- 营养乘除、单位换算和舍入完全由确定性代码执行。

### 31.7 配置与 Secrets

- 未注册适配器启动失败；
- 缺失 Secret 阻止对应实例启用；
- 错误类型的备用实例被拒绝；
- 配置快照可追溯且不含 Secret 值；
- 供应商切换不修改健康业务记录。

## 32. 与后续设计的接口

HTTP/SSE 设计需要承接：

- 工具和动作决策只显示进度，不暴露内部 JSON；
- 最终回复流与取消事件；
- Provider 错误的用户安全表达；
- URL、附件和确认对象的临时引用。

后台任务设计需要承接：

- Provider 调用超时、重试、备用和冷却；
- Attachment Processor 分段任务；
- 结果未知核对任务；
- 缓存过期和清理；
- Provider 配置快照固定。

安全与 CLI 设计需要承接：

- SecretResolver 的实际来源；
- Provider 配置验证和启停命令；
- 用量、费用、错误和冷却状态查询；
- 敏感审计内容访问控制。

## 33. 待实施验证项

- 候选模型供应商对 JSON Schema、流式和 AbortSignal 的真实支持；
- 方言 ASR 的准确率、分段和关键药名表现；
- 图片与 PDF Provider 的页数、大小和位置映射能力；
- 若未来重新启用通知能力，再验证 Web Push 或原生通知渠道的结果语义和查询能力；
- 营养、天气和地点 API 的稳定标识、限额和更新时间；
- `pg_trgm` 候选搜索与模型二次筛选的真实效果；
- 家庭可接受的 Provider 调用预算和冷却阈值。

这些验证在供应商确定和实施阶段进行，不在设计阶段连接远程服务器。

## 34. 设计结论

v1 采用“统一语义、能力声明、适配器降级”的 Provider 体系。Agent Core 不感知供应商专有请求、错误和鉴权；每次调用都有配置快照、取消、计量、费用、错误和备用记录。

Agent Tool 使用严格只读、两级检索和 Run 内临时引用。搜索先返回有限候选，详情工具再展开结构化数据和原始证据；正式事实、待确认候选和不可信外部数据始终分区。

Attachment Processor 负责组合语音、图片和文档 Provider，内部策略负责路由、缓存、摘要、检索和预算。所有实现随代码发布并通过运行时 Schema、白名单、最小数据发送、完整审计和合约测试约束，不建设动态插件平台。
