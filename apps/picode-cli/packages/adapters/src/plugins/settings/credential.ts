/**
 * 敏感字段的凭据端口实现：复用既有 shared credential store（同进程锁 + 原子写 + 既有加密）。
 *
 * 本文件不引入新的加密方案：没有凭据存储时 owner 直接拒绝敏感字段的写入，
 * 不会退回明文配置。`has` 只回答存在性，明文不出这个端口。
 */
import type { SharedZCodeCredentialStore } from "../../auth/shared-credentials.js";
import type { PluginSettingsCredentialPort } from "./contract.js";

export type PluginSettingsCredentialStore = Pick<
  SharedZCodeCredentialStore,
  "delete" | "load" | "save" | "saveMany"
>;

export function createPluginSettingsCredentialPort(
  store: PluginSettingsCredentialStore,
): PluginSettingsCredentialPort {
  return {
    async has(key) {
      // 内部按需解密再立即丢弃，只把布尔结果交给调用方。
      return (await store.load(key)) !== null;
    },
    async save(key, value) {
      await store.save(key, value);
    },
    async saveMany(entries) {
      // 一次既有原子写：同一层待迁移的键要么全落进凭据文件，要么全不落。
      await store.saveMany(entries);
    },
    async delete(key) {
      await store.delete(key);
    },
  };
}
