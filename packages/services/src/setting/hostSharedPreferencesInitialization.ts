import type { ZCodeAgentV4ClientMode } from "../picode-agent/picodeAgentConnectionScope.js";
import type { ISettingService } from "./setting.js";

export function guardHostSharedPreferencesInitialization(
  owner: ISettingService,
  attachment?: {
    attachmentScopeKind: "local" | "remote";
    clientMode: ZCodeAgentV4ClientMode;
  },
): ISettingService {
  if (attachment?.attachmentScopeKind === "local" && attachment.clientMode === "desktop-continuous") {
    return owner;
  }
  return {
    get: () => owner.get(),
    async update(patch, expectedAccountSettings) {
      // 初始化标记只属于本机桌面；手机可以正常更新偏好，不能抢先写入旧值种子。
      if (patch.hostSharedPreferencesVersion !== undefined) {
        throw new Error("Host shared preferences initialization requires a local Desktop attachment");
      }
      await owner.update(patch, expectedAccountSettings);
    },
    updateDataBaseDir: (path) => owner.updateDataBaseDir(path),
    ensureDefaultProject: (homeDir) => owner.ensureDefaultProject(homeDir),
  };
}
