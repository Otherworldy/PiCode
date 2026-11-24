import { describe, expect, it } from "vitest";
import {
  PLUGIN_TASK_METADATA_DEFAULT_LIMIT,
  PLUGIN_TASK_METADATA_MAX_LIMIT,
  PluginTaskMetadataError,
} from "../contract.js";
import { parsePluginTaskMetadataListInput, parsePluginTaskMetadataUnreadInput } from "./input.js";

describe("列表载荷", () => {
  it("未指定 limit 时落到有界默认值，并夹到上限", () => {
    // 仓库列表查询把 undefined 当作「不设 limit」，所以适配器必须自带默认值。
    expect(parsePluginTaskMetadataListInput(undefined).limit).toBe(
      PLUGIN_TASK_METADATA_DEFAULT_LIMIT,
    );
    expect(parsePluginTaskMetadataListInput({ limit: 10_000 }).limit).toBe(
      PLUGIN_TASK_METADATA_MAX_LIMIT,
    );
    expect(parsePluginTaskMetadataListInput({ kind: "archived", search: "  会话  " })).toEqual({
      kind: "archived",
      limit: PLUGIN_TASK_METADATA_DEFAULT_LIMIT,
      search: "会话",
    });
  });

  it("非法列表参数直接拒绝，不落到 SQL", () => {
    for (const input of [
      { kind: "all" },
      { sortBy: "title" },
      { limit: 0 },
      { limit: 1.5 },
      { search: "x".repeat(201) },
      { kind: 1 },
      [],
    ]) {
      expect(() => parsePluginTaskMetadataListInput(input)).toThrow(PluginTaskMetadataError);
    }
  });
});

describe("未读载荷", () => {
  it("expectedUnreadAt 只用于清除未读", () => {
    expect(parsePluginTaskMetadataUnreadInput({ expectedUnreadAt: 5, unread: false })).toEqual({
      expectedUnreadAt: 5,
      unread: false,
    });
    expect(() => parsePluginTaskMetadataUnreadInput({ expectedUnreadAt: 5, unread: true })).toThrow(
      /only applies when clearing unread/u,
    );
    expect(() =>
      parsePluginTaskMetadataUnreadInput({ expectedUnreadAt: 0, unread: false }),
    ).toThrow(PluginTaskMetadataError);
    expect(() => parsePluginTaskMetadataUnreadInput({ unread: "no" })).toThrow(
      PluginTaskMetadataError,
    );
  });
});
