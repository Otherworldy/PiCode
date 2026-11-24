import { resolve } from "node:path";

/**
 * 已安装插件事务锁：安装、更新、卸载、恢复与安装视图捕获共用同一条串行链。
 *
 * 存在的理由：市场安装与本地导入都是「先激活同路径缓存、再写安装记录」两步，
 * 中途的状态是「旧记录 + 新内容」。安装视图若在这个窗口里建立副本，就会把新内容
 * 标成旧安装身份（市场记录没有来源摘要标记，只有代次能区分）。因此捕获必须与
 * 写入安装记录同一个串行边界，不能各自读一版。
 *
 * 作用域是「单个 Host 进程内、同一插件存储根」：Desktop 只与一个 app-server 进程通信，
 * 进程内的 promise 链足以阻止对 installed_plugins.json / 缓存目录的读写交错。
 * 跨进程（CLI 与 Desktop 同时安装）由既有的原子目录事务标记兜底：激活期间读到的
 * 安装根会解析成上一代快照，写入进程退出后由事务恢复决定保留哪一代。
 */
const chains = new Map<string, Promise<unknown>>();

export async function withPluginStorageLock<T>(
  storageRoot: string,
  operation: () => Promise<T>,
): Promise<T> {
  const key = resolve(storageRoot);
  const previous = chains.get(key) ?? Promise.resolve();
  // 无论上一次结果如何都继续排队；只借它的完成信号，不传播错误。
  const gate = previous.then(
    () => undefined,
    () => undefined,
  );
  const run = gate.then(() => operation());
  // 链本身不能因为一次失败而断掉后续排队。
  chains.set(
    key,
    run.then(
      () => undefined,
      () => undefined,
    ),
  );
  return run;
}