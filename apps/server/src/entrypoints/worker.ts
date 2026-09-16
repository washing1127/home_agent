// 阶段 0 不连接数据库或领取任务；只验证独立进程生命周期。
const keepAlive = setInterval(() => {}, 60_000);
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => { clearInterval(keepAlive); });
}
