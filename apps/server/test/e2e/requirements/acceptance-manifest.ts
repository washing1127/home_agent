export type AcceptanceStatus = 'automated_pass' | 'partial' | 'manual_pending' | 'uncovered';
export type AcceptanceEvidence = Readonly<{ file: string; testName: string }>;
export type AcceptanceScenario = Readonly<{
  id: number;
  title: string;
  status: AcceptanceStatus;
  automatedEvidence: readonly AcceptanceEvidence[];
  manualProcedure?: string;
  requiredEvidence?: readonly string[];
  gap?: string;
}>;

const evidence = (file: string, testName: string): AcceptanceEvidence => ({ file, testName });
const automated = (id: number, title: string, ...automatedEvidence: AcceptanceEvidence[]): AcceptanceScenario => ({ id, title, status: 'automated_pass', automatedEvidence });
const partial = (id: number, title: string, ...automatedEvidence: AcceptanceEvidence[]): AcceptanceScenario => ({ id, title, status: 'partial', automatedEvidence });
const manual = (id: number, title: string, manualProcedure: string, requiredEvidence: readonly string[]): AcceptanceScenario => ({ id, title, status: 'manual_pending', automatedEvidence: [], manualProcedure, requiredEvidence });

export const V1_ACCEPTANCE_SCENARIOS: readonly AcceptanceScenario[] = [
  partial(1, 'CLI 创建管理员、可登录成员和受管理儿童', evidence('apps/server/test/cli/admin-cli.test.ts', 'admin CLI safety boundary'), evidence('packages/application/test/members.test.ts', '管理员创建受管理成员，不同时创建登录凭证')),
  manual(2, '多台 Android 邀请登录、撤销旧设备并重新邀请', '在至少两台真实 Android 设备上分别通过一次性邀请或二维码登录，使用管理 CLI 撤销其中一台，确认旧会话立即失效，再生成邀请完成重新登录。', ['设备型号与 Android/浏览器版本', '邀请、撤销、重邀时间与结果', '不包含令牌正文的 CLI 审计编号']),
  manual(3, '文字、方言语音、饮食照片和体检 PDF 均能获得回复', '使用真实 Android 浏览器与受控测试账号依次发送虚构文字、家庭常用方言录音、合成饮食照片和合成体检 PDF，核对回复、原件保留和处理状态。', ['设备和浏览器版本', '供应商实例与模型版本', '四种输入的脱敏结果和任务编号']),
  partial(4, '半份米饭按实际摄入而非整份记录', evidence('packages/application/test/health-insights.test.ts', '场景4：图片识别整份后按用户报告的一半记录实际摄入'), evidence('apps/server/test/integration/message-ingress.test.ts', '完成的附件派生文本以独立来源进入Agent输入')),
  automated(5, '记忆修改或撤回后不再引用旧内容', evidence('packages/application/test/memories-confirmations.test.ts', '修订保留旧版本，撤回抑制同来源重提取且不误伤其他成员'), evidence('apps/server/test/integration/agent-worker.test.ts', 'I3 真实Worker重试时剔除已撤回检索项并保持存活引用稳定')),
  automated(6, '代儿童记录体温时主体与记录人分离', evidence('packages/application/test/health-events.test.ts', '代儿童记录保留真实操作者，主体与来源独立保存')),
  partial(7, '查询其他成员近况并说明数据截止时间', evidence('packages/application/test/retrieval-budget.test.ts', '中文当前问题规划可信目标成员、时间、类别和主题词，不用全家整句盲查')),
  partial(8, '比较两份不同日期体检报告的相同指标', evidence('packages/application/test/health-insights.test.ts', '场景8：只比较同指标同单位并保留两次检查日期'), evidence('apps/server/test/integration/message-ingress.test.ts', '带附件消息原子登记prepare任务，派生完成前Agent输入可重试等待')),
  partial(9, '依据历史和异常记录推荐体检项目并说明原因', evidence('packages/application/test/retrieval-budget.test.ts', '体检建议同时检索医疗、测量和症状历史')),
  manual(10, '吃药提醒在 Android 通知并支持完整操作', '在真实 Android 授予通知权限，创建虚构提醒并等待到期，验证系统通知、今日待办、完成、延后、修改和取消，同时断开 Push 验证 PWA 回退。', ['设备和浏览器版本', '通知权限与送达时间', '完成、延后、修改、取消的审计编号']),
  partial(11, '明确家庭共享后其他成员可以查询', evidence('apps/server/test/integration/application-services.test.ts', '真实Repository：明确家庭共享写入版本与来源'), evidence('apps/server/test/integration/retrieval.test.ts', '正式记忆按成员检索，明确家庭知识按家庭适用且不跨家庭')),
  partial(12, 'Model、ASR、TTS 或 PDF 临时失败不丢消息附件', evidence('apps/server/test/integration/agent-worker.test.ts', 'I1 实际任务尝试失败后重新发布，以新租约重试模型并完成同一Run'), evidence('apps/server/test/integration/attachment-pipeline.test.ts', 'PDF部分成功仅补失败页，派生与来源原子且原件保留')),
  automated(13, '失败任务重试不重复写入记忆或提醒', evidence('packages/application/test/action-security.test.ts', '动作调用真实业务服务，可信身份与来源由运行注入，重放不产生重复事件'), evidence('packages/application/test/task-runtime.test.ts', 'redelivery after committed success only acknowledges without executing business handler'), evidence('apps/server/test/integration/process-crash-recovery.test.ts', 'Worker子进程在业务提交后任务终态前被SIGKILL，租约回收重试不重复业务写入'), evidence('apps/server/test/integration/process-crash-recovery.test.ts', 'Worker子进程在任务终态提交后、pg-boss确认前被SIGKILL，重投只确认且不重执行')),
  partial(14, 'CLI 追溯来源、审计和模型用量', evidence('apps/server/test/cli/admin-cli.test.ts', 'admin CLI safety boundary'), evidence('apps/server/test/integration/provider-calls.test.ts', '真实 PostgreSQL 为同实例重试和备用切换分别持久化费用审计')),
  automated(15, '数据库与附件加密备份恢复演练', evidence('scripts/fault-injection/run-backup-restore-drill.sh', '真实 pg_dump、restic 加密快照、空 PostgreSQL 恢复与附件 SHA-256 核对'), evidence('apps/server/test/e2e/requirements/fault-scripts.test.ts', '备份恢复演练拒绝缺少明确本地测试数据库的运行')),
  partial(16, '全流程无操作者、主体和查询成员串人', evidence('packages/application/test/identity-boundary.test.ts', 'MessageIngress 根据可信Actor构造命令；客户端姓名不成为身份'), evidence('apps/server/test/integration/database-constraints.test.ts', 'rejects an event whose household and recorder belong to different households')),
  partial(17, '一句话的睡眠、体重、早餐分别记录并综合建议', evidence('apps/server/test/e2e/requirements/core-health-scenarios.test.ts', '场景17：一句话可以形成睡眠、体重和早餐三个独立动作'), evidence('apps/server/test/integration/agent-worker.test.ts', '场景17：真实Worker把一句话的睡眠、体重和早餐分别落库并渲染全部回执')),
  partial(18, '训练动作与组数重量可结合历史分析', evidence('packages/application/test/health-insights.test.ts', '场景18：训练量由动作重量组数次数确定性计算')),
  partial(19, '头疼时检索近期睡眠并说明可能关联', evidence('packages/application/test/retrieval-budget.test.ts', '症状关联问题同时检索近期症状、睡眠、饮食和日常健康，但不表述为因果')),
  partial(20, '多成员相似症状关联共同饮食或家庭事件', evidence('packages/application/test/health-events.test.ts', '共同事件原子保存相关成员和各自明细，明细可仅覆盖子集'), evidence('packages/application/test/retrieval-budget.test.ts', '成员、时间、类别、共同事件和正式/待确认分区由元数据先过滤，记录者不等于主体')),
  partial(21, '代儿童记录多类健康事件并按时间查询', evidence('packages/application/test/health-events.test.ts', '代儿童记录保留真实操作者，主体与来源独立保存'), evidence('packages/application/test/retrieval-budget.test.ts', '中文当前问题规划可信目标成员、时间、类别和主题词，不用全家整句盲查')),
  partial(22, '餐前计划与餐后实际摄入不会混淆', evidence('packages/application/test/health-insights.test.ts', '场景22：餐前计划不会作为餐后实际摄入参与合计'), evidence('apps/server/test/integration/message-ingress.test.ts', '完成的附件派生文本以独立来源进入Agent输入')),
  partial(23, '体检清单或链接结合个人历史筛选', evidence('apps/server/test/e2e/requirements/core-health-scenarios.test.ts', '场景23：清单结合个人历史的回复必须引用用户清单和历史来源并声明覆盖时间')),
  partial(24, '医嘱录音保留原音并确认关键药名剂量', evidence('packages/application/test/attachment-processing.test.ts', '受控原件流经过媒体分段后由Provider实际消费，且无路径能力'), evidence('packages/application/test/memories-confirmations.test.ts', '普通事实立即生效并保存来源，关键事实即使被模型标普通也只成为候选')),
  automated(25, '天气或出行问题按需调用天气与地点 API', evidence('packages/application/test/external-data-tools.test.ts', '地点候选先规范化，再按受控引用查询天气并保留来源与有效期'), evidence('apps/server/test/integration/agent-worker.test.ts', '真实Worker执行天气、营养与用户URL只读工具，结果成为可引用持久来源')),
  automated(26, '饮食分析调用营养 API 并保存来源', evidence('packages/application/test/external-data-tools.test.ts', '营养换算由确定性代码按实际摄入克数完成并分开返回标准值与假设'), evidence('apps/server/test/integration/agent-worker.test.ts', '真实Worker执行天气、营养与用户URL只读工具，结果成为可引用持久来源')),
  automated(27, '公开网页读取和失败降级提示', evidence('packages/infrastructure/test/safe-public-web-reader.test.ts', '每次重定向重新解析并阻止跳转到内网'), evidence('packages/application/test/external-data-tools.test.ts', '网页工具只接受运行时建立的临时URL引用，失败返回稳定行动提示'), evidence('apps/server/test/integration/agent-worker.test.ts', '真实Worker执行天气、营养与用户URL只读工具，结果成为可引用持久来源')),
  partial(28, '长录音和大 PDF 显示阶段状态且原件不丢', evidence('packages/application/test/attachment-processing.test.ts', 'prepare登记所有分片子任务'), evidence('apps/server/test/integration/conversation-query.test.ts', 'state prioritizes newest unfinished attachments and excludes completed history beyond the cap')),
  partial(29, 'Push 不可用时今日提醒仍可见', evidence('apps/pwa/src/features/todos/TodoPanel.test.tsx', 'today todos expose clear complete and snooze actions with accessible names'), evidence('apps/server/test/integration/reminder-scheduler.test.ts', '今日待办仅返回可信收件人，完成和延后按动作键幂等')),
  partial(30, '上下文预算可配置且截断不静默遗漏依据', evidence('packages/application/test/retrieval-budget.test.ts', '序列化协议开销计入预算并显式报告截断原因和覆盖范围')),
  partial(31, '通过配置、Secrets、CLI 和日志完成运维', evidence('apps/server/test/config.test.ts', 'loads the checked-in non-secret example with ordered provider fallbacks'), evidence('apps/server/test/logging-redaction.test.ts', 'recursively whitelists operational fields and redacts secrets, bodies and paths')),
  partial(32, '纠正主体的新消息停止旧回复并重新处理', evidence('apps/server/test/integration/agent-interruption.test.ts', 'PostgreSQL新消息持久推进版本，正在模型调用的旧运行取消且不能保存迟到回复'), evidence('apps/pwa/e2e/interrupt.spec.ts', 'a superseded reply is visibly de-emphasized and has no actions')),
  partial(33, '连续补充时重新综合并复用有效附件结果', evidence('packages/application/test/attachment-processing.test.ts', '同家庭同原件完整身份可跨attachment复用，Provider或服务变化不误复用'), evidence('packages/application/test/tool-executor.test.ts', '每个工具开始前检查版本，首个工具期间失效后不启动后续工具')),
  automated(34, '已提交旧事件不重复写入且纠正关系保留', evidence('apps/server/test/integration/agent-interruption.test.ts', '业务动作和回执同事务提交，后续新消息保留已提交动作且禁止旧运行再次写入'), evidence('apps/server/test/integration/agent-interruption.test.ts', 'I8 新Run以旧回执临时对象更正同一事件主体，不新增重复事件')),
  partial(35, '失效的待确认提醒候选不会自动创建', evidence('packages/application/test/reminders.test.ts', '创建永远先待确认，适用成员可为儿童但收件人仍是操作者'), evidence('apps/server/test/integration/agent-interruption.test.ts', 'C1 真实数据库部分确认崩溃恢复固定A/B/C映射，只批准原计划A和B')),
  automated(36, '共同症状事件保存每名成员不同明细', evidence('packages/application/test/health-events.test.ts', '共同事件原子保存相关成员和各自明细，明细可仅覆盖子集'), evidence('apps/server/test/integration/application-services.test.ts', '真实Repository：共同事件第二条明细失败整组回滚，同命令重试成功')),
  automated(37,'统一认证失败、防爆破与脱敏边界',evidence('apps/server/test/integration/auth.test.ts','returns one response for unknown, wrong, locked and inactive identities and rate limits attempt eleven'),evidence('apps/server/test/password-auth.test.ts','unknown users still execute the dummy scrypt verifier')),
  automated(38,'管理员重置密码撤销该成员全部旧会话',evidence('apps/server/test/integration/auth.test.ts','password reset revokes every old session and permits only the new password')),
  automated(39,'认证迁移废弃未消费邀请并保留既有会话',evidence('apps/server/test/integration/public-version-migrations.test.ts','all migrations support upgrade schema and preserve old complete replies while introducing monotonic public versions'),evidence('apps/server/test/integration/auth.test.ts','session rotation remains compatible with password-created sessions')),
  partial(40,'停用成员立即撤销访问且禁止再次登录',evidence('apps/server/test/integration/auth.test.ts','returns one response for unknown, wrong, locked and inactive identities and rate limits attempt eleven'),evidence('apps/server/test/integration/device-revocation.test.ts','device revocation publishes one private session event with no credentials')),
];
