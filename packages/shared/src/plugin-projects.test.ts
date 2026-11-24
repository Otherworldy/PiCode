import { describe, expect, it } from "vitest";
import {
  NATIVE_PLUGIN_PROJECTS_LIMITS,
  zcodeNativePluginProjectsPageResultSchema,
  zcodeNativePluginProjectsPageSchema,
  zcodeNativePluginProjectsParamsSchema,
  zcodeNativePluginProjectsResultSchema,
  zcodeNativePluginProjectsSnapshotParamsSchema,
  zcodeNativePluginProjectsViewSchema,
  zcodeProtocolMethods,
} from "./index.js";

/**
 * 私有 stdio 帧 `nativePlugin/readProjects` 的 wire 契约（OpenSpec 3.1 的插件项目目录读面）。
 *
 * 帧是空参数：插件不能自报工作区、附件、成员或路径，读取目标只由 Host 从当前受信附件推导。
 * 投影只含成员 `id` 与类型，不含 `workspacePath` / `workspaceIdentity` / `workspaceKey` / 别名。
 */

const view = {
  revision: 7,
  projects: [
    { memberId: "member-alpha", kind: "local" },
    { memberId: "member-beta", kind: "remote" },
  ],
  truncated: false,
};

describe("nativePlugin/readProjects frame", () => {
  it("is a private CLI→Host method with strictly empty params", () => {
    expect(zcodeProtocolMethods.nativePluginReadProjects).toBe("nativePlugin/readProjects");
    expect(zcodeNativePluginProjectsParamsSchema.parse({})).toEqual({});
    // 省略参数按空对象处理与其它读帧一致，但多一个字段就整帧拒绝。
    for (const params of [
      { workspace: { workspacePath: "/workspace" } },
      { workspacePath: "/workspace" },
      { memberId: "member-alpha" },
      { attachmentId: "attachment-1" },
      { input: {} },
      [],
      null,
      "params",
      1,
    ]) {
      expect(zcodeNativePluginProjectsParamsSchema.safeParse(params).success).toBe(false);
    }
  });

  it("accepts only path-free member references and one revision", () => {
    expect(zcodeNativePluginProjectsViewSchema.parse(view)).toEqual(view);
    expect(
      zcodeNativePluginProjectsViewSchema.parse({
        revision: 1,
        projects: [],
        truncated: false,
      }),
    ).toEqual({ revision: 1, projects: [], truncated: false });

    for (const invalid of [
      // 路径、身份键、别名都不在这份投影里：多一个字段整帧拒绝。
      { ...view, projects: [{ memberId: "m", kind: "local", workspacePath: "/secret" }] },
      { ...view, projects: [{ memberId: "m", kind: "local", workspaceIdentity: "remote:x" }] },
      { ...view, projects: [{ memberId: "m", kind: "local", workspaceKey: "/secret" }] },
      { ...view, projects: [{ memberId: "m", kind: "local", alias: "Private" }] },
      { ...view, projects: [{ memberId: "", kind: "local" }] },
      { ...view, projects: [{ memberId: "m", kind: "ssh" }] },
      { ...view, projects: [{ kind: "local" }] },
      { ...view, revision: 0 },
      { ...view, revision: 1.5 },
      { ...view, revision: undefined },
      { ...view, truncated: "no" },
      { ...view, total: 2 },
    ]) {
      expect(zcodeNativePluginProjectsViewSchema.safeParse(invalid).success).toBe(false);
    }
  });

  it("bounds the delivery by the shared project limit", () => {
    const overflow = {
      revision: 1,
      projects: Array.from(
        { length: NATIVE_PLUGIN_PROJECTS_LIMITS.maxProjects + 1 },
        (_, index) => ({
          memberId: `member-${index}`,
          kind: "local" as const,
        }),
      ),
      truncated: false,
    };
    expect(zcodeNativePluginProjectsViewSchema.safeParse(overflow).success).toBe(false);
    expect(
      zcodeNativePluginProjectsViewSchema.safeParse({
        ...overflow,
        projects: overflow.projects.slice(0, NATIVE_PLUGIN_PROJECTS_LIMITS.maxProjects),
        truncated: true,
      }).success,
    ).toBe(true);
    // 成员 id 上限与所有者动作面的 `memberId` 同口径。
    expect(
      zcodeNativePluginProjectsViewSchema.safeParse({
        revision: 1,
        projects: [
          {
            memberId: "x".repeat(NATIVE_PLUGIN_PROJECTS_LIMITS.maxMemberIdChars + 1),
            kind: "local",
          },
        ],
        truncated: false,
      }).success,
    ).toBe(false);
  });

  it("answers with a bounded view or a bare unavailable", () => {
    expect(zcodeNativePluginProjectsResultSchema.parse({ status: "available", view })).toEqual({
      status: "available",
      view,
    });
    expect(zcodeNativePluginProjectsResultSchema.parse({ status: "unavailable" })).toEqual({
      status: "unavailable",
    });

    for (const invalid of [
      { status: "unavailable", view },
      { status: "available" },
      { status: "available", view, paths: ["/secret"] },
      { status: "failed", code: "read_failed" },
      { status: "ok" },
      null,
    ]) {
      expect(zcodeNativePluginProjectsResultSchema.safeParse(invalid).success).toBe(false);
    }
  });
});

/** 显式分页选择器：`projects.list` 的唯一入参形状。 */
const pageRequest = { revision: 7, offset: 100 };

const pageView = {
  revision: 7,
  projects: [
    { memberId: "member-alpha", kind: "local" },
    { memberId: "member-beta", kind: "remote" },
  ],
  offset: 100,
  hasMore: true,
  nextOffset: 102,
};

describe("nativePlugin/readProjects page opt-in", () => {
  it("keeps the full-snapshot branch on an empty selector", () => {
    expect(zcodeNativePluginProjectsSnapshotParamsSchema.parse({})).toEqual({});
    expect(zcodeNativePluginProjectsParamsSchema.parse({})).toEqual({});
    // 显式分页选择器不能落到整份快照分支。
    for (const params of [{ page: pageRequest }, { page: { revision: 7, offset: 0 } }]) {
      expect(zcodeNativePluginProjectsSnapshotParamsSchema.safeParse(params).success).toBe(false);
    }
  });

  it("accepts only revision, bounded offset and an optional bounded page size", () => {
    expect(zcodeNativePluginProjectsParamsSchema.parse({ page: pageRequest })).toEqual({
      page: pageRequest,
    });
    expect(
      zcodeNativePluginProjectsParamsSchema.parse({
        page: { revision: 1, offset: 0, limit: NATIVE_PLUGIN_PROJECTS_LIMITS.maxPageSize },
      }),
    ).toEqual({
      page: { revision: 1, offset: 0, limit: NATIVE_PLUGIN_PROJECTS_LIMITS.maxPageSize },
    });
    expect(
      zcodeNativePluginProjectsParamsSchema.safeParse({
        page: { revision: 1, offset: 0, limit: NATIVE_PLUGIN_PROJECTS_LIMITS.defaultPageSize },
      }).success,
    ).toBe(true);

    for (const params of [
      // 工作区、附件、成员与路径都不在分页选择器里：多一个字段整帧拒绝。
      { page: { ...pageRequest, workspacePath: "/workspace" } },
      { page: { ...pageRequest, workspaceIdentity: "remote:x" } },
      { page: { ...pageRequest, memberId: "member-alpha" } },
      { page: { ...pageRequest, attachmentId: "attachment-1" } },
      { page: { ...pageRequest }, workspace: {} },
      { page: { ...pageRequest }, workspacePath: "/workspace" },
      // 修订号、偏移与页大小只接受有界非负整数。
      { page: { revision: 0, offset: 0 } },
      { page: { revision: -1, offset: 0 } },
      { page: { revision: 1.5, offset: 0 } },
      { page: { revision: 1 } },
      { page: { revision: 1, offset: -1 } },
      { page: { revision: 1, offset: 1.5 } },
      { page: { revision: 1, offset: NATIVE_PLUGIN_PROJECTS_LIMITS.maxProjects + 1 } },
      { page: { revision: 1, offset: 0, limit: 0 } },
      { page: { revision: 1, offset: 0, limit: NATIVE_PLUGIN_PROJECTS_LIMITS.maxPageSize + 1 } },
      { page: { revision: 1, offset: 0, limit: "10" } },
      { page: {} },
      { page: null },
      { page: [] },
      { pages: [{ revision: 1, offset: 0 }] },
    ]) {
      expect(
        zcodeNativePluginProjectsParamsSchema.safeParse(params).success,
        JSON.stringify(params),
      ).toBe(false);
    }
  });

  it("delivers one self-consistent page without paths", () => {
    expect(zcodeNativePluginProjectsPageSchema.parse(pageView)).toEqual(pageView);
    expect(
      zcodeNativePluginProjectsPageSchema.parse({
        revision: 3,
        projects: [],
        offset: 200,
        hasMore: false,
      }),
    ).toEqual({ revision: 3, projects: [], offset: 200, hasMore: false });

    for (const invalid of [
      { ...pageView, projects: [{ memberId: "m", kind: "local", workspacePath: "/secret" }] },
      { ...pageView, projects: [{ memberId: "m", kind: "local", alias: "Private" }] },
      { ...pageView, projects: [{ memberId: "m", kind: "local", workspaceIdentity: "remote:x" }] },
      { ...pageView, revision: 0 },
      { ...pageView, offset: -1 },
      // 页位置必须与交付的成员自洽：有下一页就带 nextOffset，没有下一页就不带。
      { ...pageView, nextOffset: undefined },
      { ...pageView, hasMore: false },
      { ...pageView, nextOffset: 103 },
      // 空页不能声称还有下一页，否则调用方会原地循环。
      { revision: 7, projects: [], offset: 0, hasMore: true, nextOffset: 0 },
      // 单页与交付窗口都不超过共享上限。
      {
        ...pageView,
        projects: Array.from(
          { length: NATIVE_PLUGIN_PROJECTS_LIMITS.maxPageSize + 1 },
          (_, index) => ({
            memberId: `member-${index}`,
            kind: "local" as const,
          }),
        ),
        hasMore: false,
        nextOffset: undefined,
      },
      {
        ...pageView,
        offset: NATIVE_PLUGIN_PROJECTS_LIMITS.maxProjects,
        hasMore: false,
        nextOffset: undefined,
      },
      { ...pageView, total: 200 },
    ]) {
      expect(
        zcodeNativePluginProjectsPageSchema.safeParse(invalid).success,
        JSON.stringify(invalid),
      ).toBe(false);
    }
  });

  it("answers a page, a stable revision conflict or a bare unavailable", () => {
    expect(zcodeNativePluginProjectsResultSchema.parse({ status: "page", view: pageView })).toEqual(
      {
        status: "page",
        view: pageView,
      },
    );
    expect(
      zcodeNativePluginProjectsPageResultSchema.parse({ status: "page", view: pageView }),
    ).toEqual({
      status: "page",
      view: pageView,
    });
    expect(
      zcodeNativePluginProjectsResultSchema.parse({ status: "failed", code: "revision_conflict" }),
    ).toEqual({ status: "failed", code: "revision_conflict" });
    expect(zcodeNativePluginProjectsPageResultSchema.parse({ status: "unavailable" })).toEqual({
      status: "unavailable",
    });

    for (const invalid of [
      // 分页路径不交付整份快照，整份快照路径也不交付一页。
      { status: "page", view },
      { status: "page" },
      { status: "failed" },
      { status: "failed", code: "revision_conflict", view: pageView },
      { status: "failed", code: "revision_conflict", revision: 8 },
      { status: "failed", code: "stale" },
    ]) {
      expect(
        zcodeNativePluginProjectsPageResultSchema.safeParse(invalid).success,
        JSON.stringify(invalid),
      ).toBe(false);
    }
    // 面向插件的分页结果只有三种终态：整份快照不在其中。
    expect(
      zcodeNativePluginProjectsPageResultSchema.safeParse({ status: "available", view }).success,
    ).toBe(false);
  });
});
