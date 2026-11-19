/** 夹具里的 Pi 会话服务：返回安装列表、目录与可延后的检查更新请求。 */
export function createPiSessionFixture(state: {
  deferPiCheck: boolean;
  releasePiCheck: () => void;
  deferPiInstall: boolean;
  releasePiInstall: () => void;
}) {
  return {
    mutatePiPlugins: async ({
      action,
      query = "",
      remoteSessionId,
    }: {
      action: string;
      query?: string;
      remoteSessionId?: string;
    }) => {
      // 安装过程可以被测试扣住，用来观察「安装中」的行状态。
      if (action === "install" && state.deferPiInstall) {
        state.deferPiInstall = false;
        return new Promise((resolve) => {
          state.releasePiInstall = () => resolve({ plugins: [], tools: { npm: true, git: true } });
        });
      }
      if (action === "checkUpdates" && state.deferPiCheck) {
        state.deferPiCheck = false;
        return new Promise((resolve) => {
          state.releasePiCheck = () => resolve({ plugins: [] });
        });
      }
      const packages = [
        {
          name: "pi-market-fixture",
          description: "A Pi registry package",
          source: "npm:pi-market-fixture",
          version: "1.0.0",
        },
      ].filter((item) => item.name.includes(query));
      return {
        plugins: [
          {
            id: "pi-notes",
            name: "pi-notes",
            detail: "npm:pi-notes",
            kind: "package",
            scope: "user",
            enabled: true,
          },
          {
            id: "project-notes",
            name: remoteSessionId === "attachment-b-reconnected" ? "Reconnected Pi" : "Project Pi",
            detail: "npm:project-notes",
            kind: "package",
            scope: "project",
            enabled: true,
          },
          // 足够多的项目级插件，用来验证已安装列表内部滚动而页面不滚。
          ...Array.from({ length: 10 }, (_, index) => ({
            id: `pi-extra-${index + 1}`,
            name: `pi-extra-${index + 1}`,
            detail: `npm:pi-extra-${index + 1}`,
            kind: "package",
            scope: "project",
            enabled: index % 3 !== 0,
          })),
        ],
        tools: { npm: true, git: true },
        ...(action === "search" ? { catalog: { packages, from: 0, total: packages.length } } : {}),
      };
    },
  };
}
