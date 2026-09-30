# 家庭健康助理 v1 HTTP、SSE 与 PWA 交互设计

> 文档状态：详细设计基线（已纳入阶段 18 PWA 视觉交互边界）
> 日期：2026-09-29
> 适用范围：家庭健康助理 v1 PWA 渠道、HTTP 接口、附件上传、SSE 状态推送及移动端交互
> 上位文档：`docs/需求/家庭健康助理-v1-产品需求.md`、`docs/设计/家庭健康助理-v1-总体设计.md`、`docs/设计/家庭健康助理-v1-数据模型与数据库索引设计.md`、`docs/设计/家庭健康助理-v1-Agent运行状态与结构化动作协议.md`、`docs/设计/家庭健康助理-v1-Provider、AgentTool与内部策略接口设计.md`

## 1. 文档目的

本文规定浏览器 PWA 与服务端之间的接口和交互基线，重点回答：

- 设备如何保持可信登录，服务端如何确定实际操作者；
- 文字、语音、图片和 PDF 如何可靠提交；
- 一条消息保存后，处理进度和回复如何展示；
- 网络中断、重复点击、页面刷新和 SSE 断线后如何恢复；
- 新消息如何中止旧回复并保留已经展示的片段；
- 关键事实和普通记忆如何确认、修改与撤回；
- TTS 如何与聊天配合，以及提醒、待办和通知能力关闭时的边界。

本文使用 TypeScript 风格伪类型和 JSON 示例表达契约，不是实现代码。正式实现必须从单一运行时 Schema 源生成或推导 TypeScript 类型、HTTP 校验器和接口文档。

## 2. 范围与非目标

### 2.1 v1 范围

- `/api/v1` 下的 PWA HTTP API；
- 用户名密码登录、安全 Cookie 与多端独立设备会话；
- 单次完整附件上传，默认单文件上限 25 MiB；
- 消息提交、查询和客户端防重复；
- 每个登录设备一条成员级 SSE 连接；
- Run、附件、回复、确认、记忆和 TTS 状态；
- Android 移动优先的聊天和轻量操作卡片；
- 断网输入保留、恢复查询和安全错误提示。

### 2.2 v1 不做

- 分块上传、断点续传和上传会话；
- WebSocket；
- 完整离线聊天或离线执行健康业务动作；
- 后台同步全部历史到浏览器；
- 管理员 Web 后台；
- 实时语音通话；
- 提醒、今日待办、普通清单、日程及主动通知入口；
- 把模型内部工具 JSON、动作 JSON 或思考过程发送给客户端；
- 依赖 SSE 作为唯一业务记录。

## 3. 核心原则

### 3.1 服务端身份为准

浏览器不能通过请求体提交 `operatorMemberId` 决定操作者。服务端只从已验证的设备会话得到家庭、设备和成员身份。请求中的成员编号只可表达“查询谁”或“记录关于谁”，并继续经过业务权限校验。

### 3.2 先保存，再处理

成功发送表示原始消息已经写入数据库，相关附件已经成为正式附件；不表示模型已经完成回答，也不表示任何候选健康事实已经生效。

### 3.3 查询接口恢复真相，SSE 加快更新

数据库是最终状态。SSE 只让页面更快知道变化。页面首次打开、重新联网、SSE 重连失败或事件历史过期时，都通过 HTTP 查询当前状态恢复，不猜测遗漏事件。

### 3.4 用户只看到可理解状态

内部状态可以很细，PWA 只显示“上传中”“已保存”“正在转写”“正在读取”“正在查询资料”“正在整理回复”“等待确认”“失败”等普通语言。不得展示供应商名称、内部栈、数据库编号或模型协议错误。

### 3.5 不假装成功

上传、消息、动作和 TTS 分别有自己的状态。一个步骤成功不能掩盖另一个步骤失败。卡片按钮和回复文案必须依据服务端真实回执显示。

## 4. 接口通用约定

### 4.1 基础路径与格式

- HTTP 基础路径：`/api/v1`；
- 正常结构化请求和响应使用 UTF-8 JSON；
- 文件上传使用 `multipart/form-data`；
- 时间使用带时区的 ISO 8601 UTC 字符串；
- 业务日期由服务端按家庭时区解释；
- 数据库永久编号使用不可推断的 UUIDv7；
- 客户端防重复编号使用 UUIDv4 或等价高随机字符串；
- 金额、精确剂量等不得用二进制浮点作为持久化接口语义。

### 4.2 通用响应

```ts
type ApiSuccess<T> = {
  ok: true;
  data: T;
  requestId: string;
  serverTime: string;
};

type ApiFailure = {
  ok: false;
  error: {
    code: ApiErrorCode;
    message: string;
    fieldErrors?: Array<{ path: string; code: string; message: string }>;
    retryable: boolean;
    retryAfterSeconds?: number;
  };
  requestId: string;
  serverTime: string;
};
```

`message` 是可以直接显示给家庭成员的安全中文提示。原始 Provider 错误、SQL、堆栈、文件路径和敏感正文不得进入响应。

### 4.3 分页

消息和待办列表使用不透明游标：

```ts
type CursorPage<T> = {
  items: T[];
  nextCursor?: string;
  hasMore: boolean;
};
```

游标由服务端签名或使用服务端可验证结构，包含固定查询范围。客户端不能修改游标扩大成员或家庭范围。

### 4.4 请求编号

每个响应包含 `requestId`。客户端可发送 `X-Request-Id` 方便诊断，但服务端不信任其唯一性；缺失或不合法时重新生成。

## 5. 身份、Cookie 与跨站请求保护

### 5.1 设备会话

用户名密码验证成功后，服务端为当前浏览器或 PWA 安装实例创建或绑定设备，并设置长期随机会话凭据。同一成员可在多个客户端分别登录，每个设备会话独立撤销。数据库只保存会话凭据哈希，不保存可直接登录的会话明文。

Cookie 基线：

- `Secure`：仅通过 HTTPS 发送；
- `HttpOnly`：浏览器脚本不能读取；
- `SameSite=Lax`，并配合严格来源检查；
- `Path=/`；
- 不把成员编号、姓名或权限编码为客户端可篡改的身份事实；
- 每次使用更新最近活动时间，但避免每个请求都产生无意义写入。

### 5.2 CSRF 防护

除尚未建立会话的登录请求外，所有会修改状态的请求必须同时满足：

1. 有效设备会话；
2. `Origin` 与部署配置完全匹配；
3. 自定义 CSRF 请求头和服务端签发的令牌匹配；
4. 请求内容类型符合端点约定。

GET 和 SSE 不得修改业务状态。`POST /api/v1/auth/login` 是唯一的例外：登录前没有会话和 CSRF 令牌，因此免验 CSRF 请求头，但必须校验配置允许的 `Origin`、JSON 内容类型，并执行登录专用限流与账号锁定。登录成功时响应建立设备会话并下发首个有效 CSRF 令牌。其他端点不得借用此例外。

### 5.3 会话失效

管理员撤销设备、密码重置级联撤销、会话过期或安全校验失败时返回 `AUTH_SESSION_INVALID`。PWA 清除本地的非敏感会话视图，进入 `LoginView`，并展示“登录已失效，请重新登录”。非用户主动退出造成的失效可以暂存尚未发送的文字草稿，重新登录为同一成员后再询问是否恢复；不得自动尝试其他成员身份。

### 5.4 当前身份接口

`GET /api/v1/session`

返回当前成员称呼、设备显示名、家庭时区、可用功能和 CSRF 令牌。它不返回其他成员的敏感档案，也不把管理员运维权限扩展为 PWA 后台。

## 6. 用户登录与会话建立

### 6.1 登录

`POST /api/v1/auth/login`

请求头必须包含 `Content-Type: application/json` 和部署允许的 `Origin`，不得把用户名或密码放入 URL、查询参数或自定义 Header。

```ts
type LoginRequestV1 = {
  schemaVersion: 1;
  username: string;
  password: string;
  deviceLabel?: string;
};

type LoginResponseV1 = {
  member: { displayName: string };
  device: { displayName: string };
  householdTimezone: string;
  csrfToken: string;
  capabilities: string[];
};
```

`username` 去除首尾空格并把 ASCII 大写转换为小写后，必须匹配 `^[a-z][a-z0-9._-]{2,31}$`；不接受 Unicode 字母、内部空格或控制字符。`password` 对正式账号必须是 8–128 个 Unicode 字符；显式 `development`/`test` 环境的保留账号 `dev` 是唯一允许短于 8 字符的例外。服务端不得对密码做 trim、Unicode 归一化或大小写转换。请求体另有很小的总字节上限，避免超长输入消耗资源。入口 Schema 默认拒绝未知字段。Fastify 日志序列化、错误上下文和追踪在读取请求体的第一层即把 `password` 替换为固定脱敏值。

验证成功后，在一个受控业务流程中清零失败状态，创建或绑定当前设备、创建设备会话和审计记录，设置 `hh_session` Cookie，并返回首个 CSRF 令牌。响应使用 `Cache-Control: no-store`。

用户名不存在、密码错误、成员或凭据不可用、账号处于软锁定期，均返回相同的 HTTP 401：

```json
{
  "ok": false,
  "error": {
    "code": "AUTH_INVALID_CREDENTIALS",
    "message": "用户名或密码不正确，请重试。",
    "retryable": false
  },
  "requestId": "...",
  "serverTime": "..."
}
```

这些分支不得通过响应正文、Header 或明显不同的计算路径泄露用户名是否存在。单来源 IP 超过每分钟 10 次登录尝试时返回 HTTP 429 `RATE_LIMITED`，附安全的 `Retry-After` 与 `retryAfterSeconds`；响应仍不得透露具体账号状态。连续 5 次密码验证失败使账号软锁定 15 分钟，锁定期间仍使用统一 401。

```json
{
  "ok": false,
  "error": {
    "code": "RATE_LIMITED",
    "message": "尝试次数过多，请稍后再试。",
    "retryable": true,
    "retryAfterSeconds": 60
  },
  "requestId": "...",
  "serverTime": "..."
}
```

`retryAfterSeconds` 和 `Retry-After` 取当前限流窗口的实际剩余秒数，示例中的 `60` 不是固定响应值。

### 6.2 注销当前设备

`POST /api/v1/auth/logout`

该端点要求正确 `Origin`；会话仍有效时还要求 CSRF 请求头，请求体只含 `schemaVersion: 1`。认证中间件必须允许带有过期、撤销或未知 `hh_session` 的注销请求到达专用处理器，而不是提前返回 401；这类请求不执行其他业务修改，只清除 Cookie。服务端对有效会话撤销当前 `device_session`、使当前设备的 SSE 连接与受控下载立即失效，并以过期的同名 Cookie 清除浏览器凭据。重复注销不得影响其他设备会话，也不得报出目标是否早已撤销。

成功或确认会话已无效时返回 `204 No Content`。PWA 随后清除内存中的成员与消息状态、SSE 水位、通知订阅的本地引用、敏感缓存以及未发送草稿，再进入 `LoginView`；显式注销不得为下一位使用同一设备的成员保留前一位草稿。

## 7. 对话与消息查询

### 7.1 当前对话

v1 每名可登录成员拥有自己的主要聊天空间。PWA 使用：

- `GET /api/v1/conversations/current`：取得当前对话编号、最新序号和当前处理摘要；
- `GET /api/v1/conversations/current/messages?before=...&limit=...`：向前分页读取消息；
- `GET /api/v1/conversations/current/state`：恢复正在运行的 Run、附件、确认卡片和未完成 TTS 状态。

服务端根据 Cookie 选择对话，客户端不得通过替换对话编号浏览另一成员原始聊天。

### 7.2 消息视图

```ts
type MessageView = {
  id: string;
  sequenceNo: string;
  role: "user" | "assistant" | "system_event";
  createdAt: string;
  content: MessageContentView;
  attachments: AttachmentView[];
  deliveryState: "saved";
  assistantState?: "streaming" | "complete" | "superseded" | "failed";
  runId?: string;
  cards?: InteractionCard[];
};
```

历史接口默认返回完整有效回复和已标记失效的旧片段；模型内部草稿、思考和未向用户发送过的失效片段不返回。

## 8. 附件上传

### 8.1 简化基线

v1 所有文件都一次完整上传，不区分“小文件上传协议”和“大文件上传协议”，不做分块或断点续传。

默认单文件上限为 **25 MiB**，可以在版本化配置中调整。音频时长、PDF 页数、图片像素和允许的媒体类型另有独立上限；文件大小合格不代表其他限制自动合格。

### 8.2 上传接口

`POST /api/v1/attachments`

表单字段：

- `file`：一个文件；
- `clientAttachmentKey`：本次选择文件的客户端防重复编号；
- `purposeHint`：`voice_message`、`image` 或 `document`，只是处理提示，不决定可信媒体类型。

服务端根据有效设备会话注入上传者与家庭。一次请求只接收一个文件，以便错误和重试边界清晰。

Android PWA 录音入口必须支持浏览器 `MediaRecorder` 常见的 `audio/webm`（通常为 Opus 编码，包括带 `codecs=opus` 参数的媒体类型）和 `audio/mp4`（常见扩展名为 `.m4a`）。服务端先按文件签名和实际编码校验，再由 Attachment Processor 在需要时转为 Provider 可接受的标准格式；不能只允许 WAV 或 MP3。

### 8.3 双重检查

客户端在上传前检查已知大小和明显类型，使用户尽早得到反馈；服务端仍必须重新检查：

- 实际接收字节数；
- 配置上限；
- 文件签名与声明媒体类型是否合理；
- 文件名规范化；
- 图片像素、PDF 页数、音频时长等可安全读取的限制；
- 哈希完整性和恶意内容基础防护。

客户端检查不能替代服务端校验。

### 8.4 文件过大提示

客户端已知超限时不发起上传。服务端发现超限时尽早停止接收并返回 HTTP `413` 和稳定错误码 `ATTACHMENT_TOO_LARGE`。

面向用户的提示必须明确，例如：

> 文件过大，无法上传。当前文件为 31 MiB，单个文件最大支持 25 MiB。请压缩文件、减少 PDF 页数或分成多个文件后重新发送。

若浏览器不能可靠得知实际大小，至少显示当前上限。不得只显示“上传失败”或内部状态码。

### 8.5 临时文件到正式附件

服务端边接收边限制字节数并写入随机命名的临时文件，同时计算哈希。只有在完整接收、校验成功、移动到正式位置并提交附件记录后，才返回成功附件编号。

文件本体和数据库无法放入同一个事务，因此必须遵守：

- 数据库成功前不向客户端宣称上传成功；
- 移动或数据库步骤失败时记录可清理状态；
- 定期任务清理过期且无引用的临时文件；
- 已成为正式附件的原件不会因后续解析失败被删除；
- 日志不记录原始文件名中的敏感正文或服务器真实路径。

### 8.6 上传成功响应

```ts
type UploadAttachmentResult = {
  attachmentId: string;
  clientAttachmentKey: string;
  fileName: string;
  mediaType: string;
  sizeBytes: number;
  uploadState: "stored";
  processingState: "not_requested";
};
```

相同会话使用同一 `clientAttachmentKey` 重试时，若首次已经成功，返回同一个附件记录；若键相同但文件哈希或大小不同，返回 `IDEMPOTENCY_CONFLICT`。

### 8.7 上传失败后的界面

- 文件气泡显示明确失败原因和“重试”或“重新选择”；
- 输入框文字、其他已选择文件和录音草稿尽可能保留；
- 该附件没有成功前，“发送”不能把它伪装为消息附件；
- 用户可以移除失败附件后发送剩余内容；
- 页面刷新后不承诺保留未上传的文件二进制，刷新前需提示。

## 9. 消息提交

### 9.1 接口

`POST /api/v1/conversations/current/messages`

```ts
type SubmitMessageRequestV1 = {
  schemaVersion: 1;
  clientMessageKey: string;
  text?: string;
  attachmentIds?: string[];
  replyToConfirmationId?: string;
};
```

文字和附件不能同时为空。附件必须由当前设备会话所属成员上传、尚未绑定到其他已发送消息，并处于 `stored` 状态。`replyToConfirmationId` 只是明确关联，实际确认仍由确认业务服务判断。

### 9.2 保存事务

服务端在一个数据库事务中：

1. 从设备会话确定操作者；
2. 锁定当前对话；
3. 校验并绑定附件；
4. 保存原始用户消息；
5. 增加 `processing_version`；
6. 创建本条消息的 Agent Run；
7. 标记可被取代的旧 Run；
8. 登记后台任务和审计关联。

事务提交后才通知 Worker 和 SSE。外部模型调用不在这个 HTTP 请求中进行。

### 9.3 成功响应

成功通常返回 HTTP `202 Accepted`：

```ts
type SubmitMessageResult = {
  message: MessageView;
  run: {
    id: string;
    status: "queued";
    processingVersion: string;
  };
  supersededRunIds: string[];
};
```

PWA 收到后把本地临时气泡替换为服务端消息，显示“已保存”，随后由 SSE 更新处理阶段。

### 9.4 防止重复发送

`clientMessageKey` 在一次实际点击发送前生成，并在网络重试中保持不变。数据库以设备会话和该键建立唯一约束：

- 首次成功但响应丢失：重试返回原消息和 Run；
- 两次点击使用不同键：视为两条真实消息；
- 同一键载荷不同：返回 `IDEMPOTENCY_CONFLICT`，不覆盖原消息。

## 10. Run 查询与用户状态

### 10.1 单个 Run

`GET /api/v1/agent-runs/:runId`

只允许读取当前成员聊天空间内的 Run，返回用户可理解阶段、终止状态、关联消息和安全错误，不返回 Prompt、工具参数、模型内部输出或外部凭据。

### 10.2 展示阶段映射

| 内部状态 | PWA 默认显示 |
| --- | --- |
| `queued` | 已保存，等待处理 |
| `preparing_inputs` | 正在准备附件 |
| 附件 ASR | 正在转写语音 |
| 附件解析 | 正在读取图片或文档 |
| `assembling_context` | 正在查找相关记录 |
| `calling_model` / `executing_tools` | 正在分析 |
| `validating_actions` / `executing_actions` | 正在核对记录 |
| `composing_response` | 正在整理回复 |
| `completed_needs_confirmation` | 等待你的确认 |
| `failed_retryable` | 暂时未完成，可以重试 |
| `failed_terminal` | 未能处理，显示具体安全原因 |
| `superseded` | 已停止，正在根据你的新消息重新处理 |

阶段文案可以根据附件进度细化，但不得暴露模型的推理文字。

## 11. SSE 连接

### 11.1 连接范围

`GET /api/v1/events`

每个登录设备维持一条成员级 SSE。它推送该成员聊天空间内的消息、Run、附件、确认、TTS 和会话安全状态。它不是按某个 Run 单独建立的连接，避免页面切换和连续消息产生大量连接。

普通成员不会通过 SSE 收到其他成员的原始聊天。跨成员健康查询的最终回答仍出现在操作者自己的对话中。

### 11.2 连接验证

SSE 使用同一安全 Cookie。服务端检查 `Origin` 和 `Accept: text/event-stream`，禁止跨站读取。设备撤销后发送安全的 `session_revoked`（如果连接仍可写）并关闭连接。

### 11.3 事件外壳

每个业务事件都有该成员事件流内单调递增的编号：

```ts
type SseEnvelope<T> = {
  schemaVersion: 1;
  eventId: string;
  eventType: SseEventType;
  occurredAt: string;
  conversationId?: string;
  entityVersion?: string;
  payload: T;
};
```

SSE 帧使用 `id:` 保存 `eventId`，`event:` 保存 `eventType`，`data:` 保存完整 JSON。客户端按事件类型和 Schema 版本严格解析；未知事件类型忽略并记录非敏感诊断，不使整个聊天崩溃。

### 11.4 事件目录

```ts
type SseEventType =
  | "message_saved"
  | "agent_run_progress"
  | "attachment_progress"
  | "reply_started"
  | "reply_chunk"
  | "reply_completed"
  | "reply_superseded"
  | "confirmation_changed"
  | "memory_changed"
  | "tts_changed"
  | "resync_required"
  | "session_revoked";
```

内部 PostgreSQL 通知不是此公共协议；Web 进程收到通知后从数据库读取授权后的最新事件，再发送给对应设备。

### 11.5 心跳

无业务事件时服务端定期发送 SSE 注释行作为心跳，例如 `: heartbeat`。心跳不含健康正文，不占事件编号，也不写数据库。其作用仅是帮助浏览器和代理发现失效连接。

## 12. SSE 断线恢复

### 12.1 最后事件编号

客户端成功应用事件后持久化最后编号。浏览器原生重连可发送 `Last-Event-ID`；必要时也可用受校验的查询参数传递，因为部分环境不能方便设置请求头。

### 12.2 补发

服务端从持久化事件或可重建变更记录补发该编号之后、仍在保留窗口内的事件。补发事件可能重复到达，客户端必须以 `eventId` 去重，并以 `entityVersion` 防止旧状态覆盖新状态。

### 12.3 历史过期

若最后编号不存在、过旧或授权范围已变化，服务端发送 `resync_required` 并关闭或继续空闲连接。客户端调用：

- 当前对话增量消息查询；
- `/conversations/current/state`；
- 当前消息和运行状态查询。

恢复完成后以新的事件水位重新连接。不能因为补发失败而清空已经存在的聊天历史。

### 12.4 多标签页

v1 允许同一设备多个页面连接，但服务端设置合理的单会话连接上限。事件天然可重复，页面各自去重。后续可以用浏览器广播复用连接，不作为 v1 必要条件。

## 13. 回复流式协议

### 13.1 两阶段隔离

工具选择、动作建议和业务校验期间，只发送 `agent_run_progress`。只有 Runtime 已确认模型处于 `compose_final_response` 且输出顶层是 `final_response` 后，才允许发送自然语言。

### 13.2 事件顺序

一次允许流式的回复依次为：

1. `reply_started`：建立临时回复气泡；
2. 一个或多个 `reply_chunk`：追加文字；
3. `reply_completed`：给出永久消息编号、完整文本哈希、卡片和有效状态。

```ts
type ReplyChunkPayload = {
  runId: string;
  streamId: string;
  chunkIndex: number;
  text: string;
};
```

客户端按 `streamId + chunkIndex` 去重和排序。`reply_completed` 中的服务端完整文本是最终版本；若本地拼接不同，以服务端版本替换。

### 13.3 完整校验失败

即使文字已经流出，Runtime 仍需在结束时完成 Schema、动作回执覆盖和证据引用检查。失败时不能发送 `reply_completed`；改发 `reply_superseded` 或安全失败事件，并由新生成的有效回复或确定性模板接替。

## 14. 连续消息与可打断回复

### 14.1 新消息到达

用户在 Agent 思考、调用工具或生成文字时都可以继续发送消息。新消息先正常永久保存，然后提高对话处理版本；旧 Run 在检查点停止，正在进行的 Provider 请求尽力取消。

新 Run 的上下文包括：

- 尚未处理的新消息；
- 旧 Run 已经完成且允许复用的附件处理、工具结果和真实动作回执；
- 用户已经看见的旧回复片段，并明确标记为未完成草稿；
- 不能再执行的旧动作建议。

### 14.2 已经显示部分文字

若旧回复已有片段显示：

- 片段不突然消失；
- 气泡置灰并默认折叠；
- 标记“已停止，正在根据你的新消息重新处理”；
- 用户可以展开查看；
- 不提供 TTS、“已记住”、确认或其他会造成生效错觉的操作；
- 新 Run 的进度和回复显示在新用户消息之后。

该片段永久作为失效的 Assistant 消息或展示记录留存，状态为 `superseded`，不作为以后有效回答引用。

### 14.3 尚未显示文字

若旧 Run 尚未发送 `reply_started` 或任何片段，PWA 不创建空的 AI 气泡；仅结束旧进度指示。后台仍保留 Run、调用和取代关系供审计。

### 14.4 已执行动作

新消息不会回滚已由业务服务成功提交的动作。新 Run 必须得到这些真实回执，向用户说明已经发生什么。尚未确认的旧建议不得因旧 Run 延迟结果而生效；用户明确纠错时走修改、撤回或更正流程。

## 15. 确认交互

### 15.1 确认卡片

药名、剂量、过敏、体检数值等关键事实显示轻量卡片：

- 候选内容的安全摘要；
- 关于哪些成员；
- 来源提示；
- 当前状态；
- “确认”“修改”“不记录”或“取消”按钮。

卡片不能把候选渲染成已经生效的正式事实。

### 15.2 按钮接口

`POST /api/v1/confirmations/:confirmationId/resolve`

```ts
type ResolveConfirmationHttpRequest = {
  schemaVersion: 1;
  clientActionKey: string;
  decision: "approve" | "reject" | "modify";
  modifiedPayload?: unknown;
};
```

按钮端点把请求转换为与 `confirmation.resolve` 相同的内部命令，复用同一锁定、身份、参数、幂等和审计规则。浏览器不能提交操作者字段。`modify` 的具体编辑 UI 按动作 Schema 生成受限字段；复杂修改可转为聊天输入。

### 15.3 自然语言确认

用户说“对”“不要记”“药名改成……”时作为普通新消息保存并创建新 Run。Runtime 只在当前有效待确认集合中解析；有多个可能对象时追问，不猜测。

### 15.4 防重复与状态更新

按钮每次意图使用 `clientActionKey`。重复请求返回既有结果。某设备操作后，所有同一成员设备通过 `confirmation_changed` 得到新状态。卡片一旦确认、拒绝、过期或被取代，按钮禁用并显示真实结果。

## 16. 普通记忆卡片

普通、低风险事实允许自动记录并在回复旁显示“已记住”卡片。卡片至少包含内容摘要、关于谁、记录者和“修改”“撤回”。

- `POST /api/v1/memories/:memoryId/retract`：调用记忆业务服务并留下版本与审计；
- 修改优先通过聊天自然语言完成；若提供简单编辑端点，也必须调用同一业务服务；
- SSE `memory_changed` 更新所有可见卡片；
- 已撤回显示“已撤回”，不得从界面彻底消失造成无法理解历史；
- 模型提取但未成功写入的内容不能显示“已记住”。

## 17. 提醒、待办与通知关闭策略

v1 PWA 不显示提醒、“今日待办”、普通清单、日程、开启通知或通知授权入口，不调用提醒/待办或 Push Subscription API，也不调用 `Notification.requestPermission()` 或创建 Push Subscription。Service Worker 只保留应用壳缓存、升级等必要职责，默认路径不注册或执行 `push`、`notificationclick` 或通知展示逻辑。

服务端不注册用户可访问的提醒、待办和 Push 路由，不向 SSE 或状态恢复响应暴露提醒事件。既有提醒/待办/Push 端点、前端组件和协议类型可以保留在代码中，但不得进入 v1 路由表、PWA 请求路径或客户端状态。完全缺少提醒/通知配置与 VAPID/Push Secret 是正常状态，不影响 Web、Worker、PWA 或健康检查。

历史提醒、实例、订阅和投递尝试只保留用于数据兼容、审计与未来评审，不得在 v1 页面、对话、SSE 或恢复流程中重新出现，也不得触发调度或发送。未来重新启用提醒、待办或通知能力必须经过新的产品需求、交互、安全和架构评审。

## 18. TTS

### 18.1 用户触发

只有状态为 `complete` 的有效 Assistant 回复显示“播放”。失效片段、仍在流式输出的回复、系统进度和候选卡片不能单独冒充完整回复朗读。

`POST /api/v1/messages/:messageId/tts`

请求只指定有效消息和客户端动作键；服务端从已保存的最终文字生成音频，客户端不能借该端点提交任意文本绕过范围控制。

### 18.2 异步结果

已有可复用音频时直接返回；否则返回 `202` 和任务状态，通过 `tts_changed` 通知完成。失败时文字回复仍可用，并提示“暂时无法播放，请稍后重试”。

### 18.3 音频访问

音频通过需要有效设备会话的受控下载接口提供，使用短期引用或逐次鉴权，不暴露服务器真实路径和永久公开 URL。

## 19. PWA 页面结构

### 19.1 首屏状态机与主界面

PWA 启动先请求当前会话：有效会话进入聊天流；无会话或收到 401 时进入 `LoginView`；登录请求进行中禁用重复提交；成功后重新加载当前会话和对话真相，不能仅凭客户端表单状态假定已登录。

`LoginView` 只显示用户名、密码、登录按钮和安全错误提示。它使用标准原生 `<form>` 和提交事件；提交时从表单控件读取当前值，不能只依赖 React `onChange` 后的受控状态来判断按钮可用性，以兼容不会触发该事件的浏览器密码管理器。用户名为 `autocomplete="username"`，密码为 `type="password" autocomplete="current-password"`。不得禁用粘贴，不自行把密码永久保存到 Web Storage，也不在登录失败后清空用户名；密码是否短暂保留由受控组件状态决定，离开页面或成功登录后清除。

登录后以聊天为主界面：

- 顶部仅显示当前成员称呼、连接状态和必要菜单；
- 中部为分页消息流；
- 底部输入区支持文字、录音后发送、拍照、相册和 PDF；
- 确认和记忆卡片嵌入相关回复附近。

不建设复杂仪表盘或要求普通成员理解内部事件类别。

### 19.2 老人友好

- 正文字号和行高可读；
- 主要触摸目标至少约 44×44 CSS 像素；
- 状态不仅靠颜色表达；
- 关键按钮使用动词和明确对象；
- 避免倒计时式催促和难懂技术词；
- 上传、录音和确认均提供可撤销或明确返回路径。

### 19.3 乐观显示边界

用户点击发送后可立即显示本地临时气泡和“正在发送”，但只有服务端响应后才能显示“已保存”。网络失败时标记“未发送”，允许使用同一客户端键重试或编辑后以新键发送。

### 19.4 视觉结构与界面偏好

视觉与组件细节以 `家庭健康助理-v1-PWA视觉与交互设计.md` 为准，HTTP/SSE 状态仍以本文为权威来源。关键边界如下：

- 顶部连接点只是 `connection` 状态的视觉映射，不能替代屏幕阅读器状态、错误提示或 HTTP 恢复；绿色、红色、黄色分别对应在线、离线和正在重连；
- 消息行采用固定左头像列、中间内容列和右头像列；气泡不得进入头像列，头像和显示名不改变服务端可信操作者或事件主体；
- 头像属于界面资产，不复用健康附件上传目的，不进入消息附件、Agent 上下文或记忆提取；头像接口必须独立鉴权、限速、校验类型并返回版本化引用；
- 当前成员的助手头像和字体档位属于个人界面偏好，不改变其他成员数据或家庭公共知识；
- 字体档位至少包含 `system`、`standard`、`large` 和 `extra_large`，客户端必须在 320 CSS 像素下通过重排保持核心操作可用；
- 附件面板、录音、TTS、确认和记忆修改只改变交互呈现，不得把客户端视觉状态当作服务端业务成功依据；
- 简单记忆编辑端点如被实现，必须调用现有记忆修订服务并携带预期版本；复杂修改继续作为新消息进入 Agent Run。

## 20. 断网与本地缓存

### 20.1 允许缓存

Service Worker 可缓存应用外壳、静态资源、最小非敏感 UI 偏好，以及待重试的文字输入。缓存必须有版本和清理策略。

`/api/v1/*` 下的所有请求强制采用 **Network-Only**：Service Worker 不读取、不写入 Cache Storage，也不为失败的 API 请求返回旧缓存；`/api/v1/events` SSE 流同样必须完全绕过缓存。只有带内容哈希或明确版本的静态应用资源可以使用缓存优先策略。

### 20.2 不承诺的能力

v1 不承诺离线查询完整健康历史、离线调用 Agent、离线确认动作或在浏览器永久保存附件。离线时明确显示“当前离线，消息尚未发送”。

### 20.3 敏感数据最小化

- 不把完整聊天历史长期复制到通用浏览器缓存；
- 不把会话 Cookie、CSRF 密钥或 Provider 凭据放入 IndexedDB；
- 页面关闭前的输入草稿应提示其设备本地性质；
- 注销或设备撤销后清除本地消息缓存、事件水位和非必要草稿。

## 21. 错误码与提示

### 21.1 稳定错误码

| 错误码 | HTTP | 用户提示方向 | 可重试 |
| --- | ---: | --- | --- |
| `VALIDATION_ERROR` | 400 | 检查标出的输入 | 否 |
| `AUTH_INVALID_CREDENTIALS` | 401 | 用户名或密码不正确 | 可再次人工输入 |
| `AUTH_SESSION_INVALID` | 401 | 重新登录 | 否 |
| `FORBIDDEN` | 403 | 无权执行该操作 | 否 |
| `NOT_FOUND` | 404 | 内容不存在或已不可用 | 否 |
| `IDEMPOTENCY_CONFLICT` | 409 | 请求与已提交内容不一致 | 否 |
| `STATE_CONFLICT` | 409 | 状态已变化，请刷新查看 | 视情况 |
| `ATTACHMENT_TOO_LARGE` | 413 | 明确当前大小、上限和处理办法 | 否 |
| `ATTACHMENT_TYPE_UNSUPPORTED` | 415 | 改用支持的图片、音频或 PDF | 否 |
| `RATE_LIMITED` | 429 | 稍后重试 | 是 |
| `TEMPORARILY_UNAVAILABLE` | 503 | 内容已保存，处理稍后继续 | 是 |

### 21.2 处理失败不等于消息丢失

消息已经保存、但 Agent 或附件处理失败时，界面继续保留原消息，并在对应 Run 显示重试状态。不得退回“消息未发送”。只有消息保存请求本身未成功时才显示未发送。

### 21.3 网页读取失败

标准提示：

> 未能直接读取该网页内容（可能需要登录或依赖脚本渲染）。建议直接复制页面文字发送，或者截屏、保存为 PDF 后上传。

## 22. 速率、大小与资源保护

需要分别限制登录尝试、会话检查、附件上传、消息发送、SSE 连接、确认按钮、TTS 和受控下载。登录端点至少实施单来源 IP 每分钟 10 次的独立限制；已登录端点以设备、会话和来源网络的组合判断，避免单一家庭成员误操作拖垮服务。

配置至少包括：

- 单文件 25 MiB 默认上限；
- 单条消息附件数量；
- 文字长度；
- 音频时长、PDF 页数和图片像素；
- 每页历史消息数；
- 单设备 SSE 连接数；
- SSE 事件保留窗口；
- TTS 文本长度和并发数。

具体供应商相关限制通过 Provider 能力和部署配置确定，API 响应向 PWA 返回当前有效上限，客户端不写死。

## 23. 运行时 Schema 与版本演进

### 23.1 单一来源

HTTP 请求、响应、SSE 载荷和后台命令从同一版本化运行时 Schema 推导类型。入口默认拒绝未知字段；响应新增可选字段保持向后兼容。

### 23.2 API 版本

不兼容 HTTP 语义通过 `/api/v2` 或明确资源版本升级。SSE 每个事件携带 `schemaVersion`；客户端遇到不支持的关键版本时触发完整刷新，而不是按猜测解析。

### 23.3 实体版本

可变化的 Run、附件和卡片视图携带单调实体版本。客户端只应用更高版本，防止重连补发或多进程乱序使界面倒退。

## 24. 日志、审计与隐私

### 24.1 结构化日志

记录请求编号、设备会话内部引用、端点、状态码、耗时、响应字节、Run/任务编号和安全错误码。默认不记录：

- 消息正文；
- 文件内容和敏感原始文件名；
- Cookie、CSRF 值、用户名和密码；
- TTS 音频和网页正文；
- Provider 请求正文。

### 24.2 审计

登录成功、账号锁定、注销、设备撤销、关键确认、记忆撤回和受控下载按上位数据模型保存审计。失败登录只保存防护所需的脱敏安全元数据，不保存输入用户名原文或密码。普通的 SSE 心跳和每个文字片段不产生独立审计噪音；完整回复及失效状态仍可追溯。

### 24.3 浏览器隐私

通知正文和锁屏预览默认保持克制。PWA 不在 URL 查询参数中放健康正文、成员姓名、附件文件名或会话凭据。

## 25. 关键时序

### 25.1 带附件消息

```text
PWA 选择文件
  → 客户端检查大小
  → POST /attachments
  → 服务端临时接收、校验、哈希并正式保存
  ← attachmentId
  → POST /messages（文字 + attachmentId）
  → 服务端保存消息、推进版本、创建 Run
  ← 已保存 + queued
  → Worker 处理附件和 Agent Run
  → SSE 推送附件/Run 进度
  → SSE 推送有效最终回复
```

### 25.2 发送成功但响应丢失

```text
PWA POST /messages（clientMessageKey=A）
  → 服务端已提交，响应途中断线
PWA 使用同一个 A 重试
  → 唯一约束命中
  ← 返回原 messageId 和 runId，不创建重复消息
```

### 25.3 SSE 漏失

```text
SSE 断开
  → Worker 继续写数据库
PWA 携带 Last-Event-ID 重连
  → 在窗口内：补发并去重
  → 已过期：resync_required
  → PWA 查询当前消息和状态后继续
```

### 25.4 新消息打断旧回复

```text
Run A 正在流式回复
  → 用户发送消息 B，B 先保存
  → processing_version 增加，Run A 失效
  → 已显示 A 片段置灰、折叠、禁用操作
  → Run B 继承允许复用的已执行结果和可见草稿
  → B 后显示新进度和最终有效回复
```

### 25.5 关键事实确认

```text
Run 产生关键事实候选
  → 保存 confirmation_request
  → 显示待确认卡片，旧 Run 正常结束
用户点击确认或发送自然语言
  → 新请求/新消息进入同一 confirmation.resolve 业务服务
  → 锁定、校验、执行、审计
  → SSE 更新卡片，最终回复只依据真实回执
```

## 26. 前端状态模型

PWA 应按对象分别管理状态，不用一个全局“加载中”覆盖所有事情：

```ts
type ChatUiState = {
  connection: "online" | "reconnecting" | "offline" | "session_invalid";
  composer: "idle" | "uploading" | "sending" | "send_failed";
  messages: Record<string, MessageView>;
  runs: Record<string, AgentRunView>;
  transientStreams: Record<string, ReplyStreamView>;
  confirmations: Record<string, ConfirmationCardView>;
  lastAppliedEventId?: string;
};
```

上传失败不应把已保存 Run 标为失败；SSE 重连不应把消息标为未发送；提醒/通知能力关闭不应影响聊天状态恢复。

## 27. 无障碍与系统权限

- 麦克风和相机权限只在用户使用相关功能时请求；
- v1 不请求通知权限，也不显示通知权限入口；
- 录音中明确显示时长、停止和取消；
- 键盘操作和屏幕阅读器可以访问发送、播放、确认和撤回；
- 动态进度使用克制的 `aria-live`，避免每个流式片段都重复朗读；
- 系统减少动态效果时停用不必要动画；
- TTS 播放提供暂停、继续和停止。

## 28. 测试基线

### 28.1 身份与权限

- 请求体伪造操作者字段被拒绝或忽略，实际操作者始终来自会话；
- 普通成员不能通过替换对话、消息、附件或 Run 编号读取其他成员原始聊天；
- 设备撤销后 HTTP、SSE、下载和 TTS 均失效；
- CSRF、Origin 和内容类型校验覆盖修改端点；
- 正确用户名密码可建立相互独立的手机、桌面和 PWA 设备会话；注销一个设备不影响其他设备；
- 不存在用户、错误密码、停用凭据和软锁定返回相同 401，且不存在用户路径执行 Dummy Scrypt；
- 单 IP 每分钟 10 次限流、连续 5 次失败锁定 15 分钟、成功登录清零失败状态均覆盖并发测试；
- 登录无需预先持有 CSRF 令牌，但错误 Origin、错误内容类型和高频尝试被拒绝；登录后的修改请求必须携带新令牌；
- 登录请求、错误、日志、追踪和审计中不出现明文密码；

### 28.2 上传与消息

- 25 MiB 边界值、超一字节、声明大小错误和传输中超限；
- 超限返回 413、稳定错误码及明确大小提示；
- 类型、图片像素、PDF 页数和音频时长分别校验；
- Android 常见 `audio/webm;codecs=opus` 和 `audio/mp4` 录音能够上传并进入受控转码，伪造媒体类型仍被拒绝；
- 临时文件、移动成功但数据库失败、数据库成功前断线的补偿；
- 同一附件键相同内容返回原结果，不同内容冲突；
- 消息响应丢失后同一键重试不重复保存；
- 上传失败不能显示消息已发送，已上传原件不因解析失败丢失。

### 28.3 SSE 与恢复

- 事件按编号去重，实体旧版本不能覆盖新版本；
- 断线窗口内补发；
- 历史过期后完整恢复；
- PostgreSQL 通知丢失后 HTTP 查询仍得到正确状态；
- 心跳不携带业务内容；
- 会话撤销关闭连接；
- 多 Web 进程和多标签页重复事件不破坏状态。

### 28.4 连续消息

- 模型调用、工具调用、动作前、动作后和流式回复期间分别发送新消息；
- 已显示片段置灰折叠且不提供 TTS 或生效操作；
- 未显示片段不产生空气泡；
- 新 Run 获得真实已执行回执，但不执行旧的未确认动作；
- 迟到 Provider 结果不能恢复旧回复或写入事实。

### 28.5 确认、记忆与关闭能力

- 按钮与自然语言确认复用相同业务校验；
- 重复点击只产生一次结果；
- 多候选时自然语言“确认”不会猜测；
- 卡片状态跨设备同步；
- 普通记忆撤回后保留历史标记且不会被摘要重新提取；
- 默认路径不展示提醒、待办或通知入口，不请求通知权限，不调用相关 API，不创建订阅，也不接收提醒 SSE 事件；
- 未配置提醒/通知能力与 VAPID/Push Secret 时启动和健康检查正常，历史提醒数据不出现在页面、对话或状态恢复中；
- 只有完整有效回复允许 TTS。

### 28.6 PWA 故障体验

- 断网发送保留草稿并显示未发送；
- 页面刷新、SSE 重连和应用升级不重复发送消息；
- 缓存升级与注销清理敏感本地数据；
- Service Worker 从不缓存或代理返回旧的 `/api/v1/*` 响应，SSE 不被缓存策略截断；
- 大字号、屏幕阅读器、触摸目标和系统减少动态效果可用；
- 所有安全错误提示为普通语言，不泄露内部错误。

## 29. 配置基线

以下值由版本化配置提供，并通过会话能力或专门限制接口安全返回客户端：

```ts
type PwaLimitsV1 = {
  maxAttachmentBytes: number; // 默认 25 * 1024 * 1024
  maxAttachmentsPerMessage: number;
  maxMessageTextLength: number;
  maxAudioDurationSeconds: number;
  maxPdfPages: number;
  maxImagePixels: number;
  allowedMediaTypes: string[];
};
```

`allowedMediaTypes` 的 v1 音频入口至少包含 `audio/webm` 和 `audio/mp4`，并按规范化后的基础媒体类型匹配带编码参数的声明；实际文件编码仍必须由服务端检查。是否直接接受 MP3、WAV 等其他格式由版本化配置决定。

文件大小采用二进制 MiB 表达，界面可以同时显示易懂的“25 MiB（约 26.2 MB）”，但同一提示中的当前值和上限必须使用同一单位，避免误判。

## 30. 与其他详细设计的边界

### 30.1 本文负责

- PWA 公开 HTTP 路径和外部契约；
- 浏览器会话、CSRF 和渠道身份映射；
- 单次文件上传和消息提交；
- SSE 事件、重连、补发和界面状态；
- 连续消息、卡片、TTS 和错误体验，以及提醒/待办能力不装配的客户端边界。

### 30.2 后续后台任务设计负责

- pg-boss 队列名称、领取、重试和恢复；
- 附件处理各阶段任务拆分；
- 保留提醒/通知任务类型的默认关闭、恢复隔离与历史数据不重放；
- SSE 持久事件的清理与补偿扫描；
- 临时文件和派生文件清理。

### 30.3 后续安全与运维设计负责

- Cookie 凭据轮换周期和 Secrets 来源；
- 反向代理、TLS 和安全响应头；
- Admin CLI 的设备撤销和审计查询；
- 备份中消息、附件和事件流记录的一致性；
- 日志保存期、告警和恢复演练。

## 31. 设计结论

v1 使用普通 HTTP 完成身份、查询、单次附件上传和可靠消息提交，使用成员级 SSE 提供及时状态。默认单文件上限为 25 MiB，超限明确告知当前大小、上限和可行处理方式，不建设分块或断点续传。

消息、附件和动作是否成功均由服务端持久状态决定。客户端防重复键解决响应丢失后的安全重试；SSE 事件编号和 HTTP 重查解决断线恢复。新消息可以使旧 Run 失效，已经显示的旧片段保留、置灰和折叠，但不能触发 TTS、确认或“已记住”等有效操作。

PWA 以聊天为首屏，以轻量确认和记忆卡片补充。它不把复杂技术状态交给家庭成员，也不因流式输出或外部 API 故障制造消息丢失或假成功。提醒、待办和通知入口不属于 v1 界面。
