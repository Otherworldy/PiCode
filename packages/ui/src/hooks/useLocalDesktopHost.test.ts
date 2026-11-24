import { buildRemoteWorkspaceIdentity } from "@picode/shared";
import { describe, expect, it } from "vitest";
import { resolveLocalDesktopHost } from "./useLocalDesktopHost.js";

/** 远端工作区身份用 shared 的构造工具生成，不在测试里手写格式。 */
const remoteIdentity = buildRemoteWorkspaceIdentity("/srv/app", {
  host: "example-host",
  kind: "ssh",
  port: 22,
  username: "dev",
});

describe("local Desktop Host boundary", () => {
  it("accepts a local workspace on the desktop shell", () => {
    expect(
      resolveLocalDesktopHost({
        hasDesktopPort: true,
        remoteSessionId: null,
        workspaceIdentity: undefined,
      }),
    ).toBe(true);
    expect(
      resolveLocalDesktopHost({ hasDesktopPort: true, workspaceIdentity: "/workspace-a" }),
    ).toBe(true);
  });

  it("rejects phone and Web shells that expose no desktop port", () => {
    // 手机远控复用同一个 Host 的服务，但平台是 Web：成形状授权只能在桌面办理。
    expect(resolveLocalDesktopHost({ hasDesktopPort: false })).toBe(false);
    expect(
      resolveLocalDesktopHost({ hasDesktopPort: false, workspaceIdentity: "/workspace-a" }),
    ).toBe(false);
  });

  it("rejects remote workspaces", () => {
    expect(resolveLocalDesktopHost({ hasDesktopPort: true, remoteSessionId: "session-1" })).toBe(
      false,
    );
    expect(
      resolveLocalDesktopHost({ hasDesktopPort: true, workspaceIdentity: remoteIdentity }),
    ).toBe(false);
  });
});
