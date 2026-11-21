import { isRecord } from "./helpers.js";

/**
 * 本机导入独占的市场标识。它没有 marketplace 目录，也不来自任何外部来源；
 * 保留这个 id 才能让「本地导入」的来源可被安装记录、授权和发现链路识别，
 * 同时拒绝外部 marketplace 或配置声明同名 id 来伪造来源。
 */
export const PICODE_LOCAL_PLUGIN_MARKETPLACE = "picode-local";

export type LocalPluginSourceKind = "directory" | "zip";

/**
 * 安装记录里的本地来源标记：`kind` 区分当初导入的是目录还是 ZIP，
 * `installDigest` 是 Host 在 staging 目录上算出的安装树摘要。
 *
 * 重导入沿用同一条安装记录，id 与 version 都可能不变，只有这个摘要能区分
 * 「同一份身份、新内容」。早于该字段的旧记录没有摘要，绑定核对按无法证明处理。
 */
export interface LocalPluginSource {
  kind: LocalPluginSourceKind;
  source: "local";
  installDigest?: string;
}

export function isLocalPluginSource(value: unknown): value is LocalPluginSource {
  return (
    isRecord(value) &&
    value.source === "local" &&
    (value.kind === "directory" || value.kind === "zip")
  );
}

/** 只有带摘要的本地来源记录才能证明当前安装内容；伪造/旧记录返回 undefined。 */
export function readLocalPluginInstallDigest(source: unknown): string | undefined {
  if (!isLocalPluginSource(source)) return undefined;
  return typeof source.installDigest === "string" ? source.installDigest : undefined;
}