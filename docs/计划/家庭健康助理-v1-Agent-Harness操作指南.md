# 家庭健康助理 v1 Agent Harness 操作指南

> 文档状态：预发布已部署，配置修改需验证并重启 Worker
> 日期：2026-10-26
> 适用范围：管理员调整中文模型指令、上下文拼接及已安装只读工具策略

## 1. 从哪里改

仓库模板为 `config/examples/harness-profile.json`。实际 Worker 读取环境变量 `HOME_HEALTH_HARNESS_FILE` 指定的 JSON 文件；Compose 默认路径为容器内 `/app/config/harness-profile.json`，对应宿主机受控配置目录 `HOME_HEALTH_CONFIG_ROOT` 中同名文件。

2026-10-26 已完成预发布部署，详情见[预发布验收记录](家庭健康助理-v1-Agent-Harness预发布验收记录.md)。当前宿主机编辑位置为 `/home/washing/services/home-health-agent/preprod/config/harness-profile.json`。只修改本地模板不会改变服务器行为；缺失或无效时新 Worker 启动失败。

| 配置位置 | 可以调整什么 |
| --- | --- |
| `profileVersion` | 每次改动使用新版本名，例如 `family-default-2` |
| `prompts.decision` | 理解本轮问题、记录与查询的中文指令 |
| `prompts.finalResponse` | 最终模型回复的中文指令；写入结果仍由服务端可信回执生成 |
| `context.sections` | 上下文模块顺序，以及各模块预算；删除可选模块即可关闭 |
| `tools.decision` | 决策阶段可选的已安装只读工具名 |
| `tools.maxCalls` | 一次 Run 允许提出的工具请求总数，重试也计入 |
| `limits.maxInputTokens` | 整个模型输入的保守预算，包含系统指令和协议/动作描述 |
| `limits.maxTurns` | 一次 Run 的模型轮数上限，重试不会清零 |

模板支持 `{{protocol}}` 和 `{{phase}}` 两个占位符，不支持表达式、环境变量、读取文件或执行代码。JSON 协议字段名保持英文，中文指令可以直接编辑。配置中不要写 API Key、密码或家庭健康资料。

当前默认 Worker 没有装配营养、天气、地点或网页工具，因此工具名单默认是 `[]`；仅在配置里填写名称不能安装工具。未来接入具体适配器后，配置仍只能从实际注册表中选择。最终回复阶段始终不允许工具请求。

## 2. 修改后先验证和预览

在本地仓库根目录运行：

```sh
pnpm admin harness validate config/examples/harness-profile.json
pnpm admin harness preview config/examples/harness-profile.json --fixture meal
pnpm admin harness preview config/examples/harness-profile.json --fixture meal --phase finalResponse
```

`validate` 返回版本和 SHA-256。`preview` 返回真正发送给模型的两条 system/user 消息、段落裁剪报告、预算和相同的 SHA-256。样本只有仓库内置的虚构午餐；不接受真实对话、外部样本文件或任意路径作为 fixture。

这两个命令不读取数据库凭据，不连接数据库，也不调用付费 Provider。容器内对应命令是 `home-health-admin harness ...`；配置路径改成容器可读路径即可。

预算采用 **UTF-8 字节数作为 token 数的保守上界**，并不是供应商返回的精确 token 数。默认总上界为 64000，当前消息及附件为 16384；实际 token 消耗通常更低。当前消息、成员映射、本轮回执和存在的待确认内容会被完整保留。必需内容放不下时不发送残缺请求；原消息仍在数据库中。

历史、检索和工具结果按完整条目裁剪，报告说明原条数、保留条数和原因；模型请求中的覆盖信息也同步更新，查询回复会提示资料不完整。删除模块或减少预算不会删除数据库里的原始内容。建议先改中文指令，再一次只改一个拼接模块，并比较两次预览。

## 3. 何时生效

部署经过验证的文件后，重启 Worker 才会加载新配置。新 Run 使用新版本；已经开始或等待重试的 Run 使用首次保存的完整配置快照及摘要，不会在同一轮中混用两个版本。

运行日志只记录版本、摘要、段落大小/裁剪数量和 Provider 元数据。完整请求只在显式运行虚构预览时输出，不写入普通日志。

有写入的回复逐项显示服务端确定的内容和结果：已记录、等待确认且尚未生效、未完成、未执行或结果未知。不会因模型只回答旧体重而漏掉刚保存的午餐。目前写入轮优先显示这些确定结果，模型自由生成的建议不保留；后续查询和建议仍由模型组织。

## 4. 怎样退回上一配置

发布前保留上一份 JSON 文件及验证得到的 SHA-256。需要回退时，先验证上一文件，再恢复受控配置目录中的上一版并重启 Worker。新 Run 使用恢复的版本；已有 Run 的冻结快照不改变。

配置回退不撤回已保存的健康记录，不删除消息或附件，也不清空数据库。错误健康记录应使用原有修改或撤回流程。退回 Harness 实现之前的旧镜像涉及严格 Run 进度格式兼容，不能把它当成普通配置回退；应另行制定兼容或前向修复方案。

## 5. 边界

这一版可以调整中文指令、上下文顺序和预算、决策阶段工具名单与次数。任意工作流图、动态安装代码插件、定时触发工具、多模型协作和 PWA 管理后台尚未实现。身份权限、来源校验、确认策略、业务写入和幂等规则始终由服务端控制。
