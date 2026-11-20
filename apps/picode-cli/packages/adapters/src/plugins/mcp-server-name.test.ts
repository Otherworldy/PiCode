import assert from "node:assert/strict";
import test from "node:test";
import { pluginMcpServerName } from "@picode/contracts";
import { ZCODE_CUA_OFFICIAL_MCP_NAMESPACE_NAME } from "@picode/shared";

test("plugin server names stay inside what Pi accepts", () => {
  const names = [
    ["sample", "app"],
    ["Browser Use", "web.app"],
    ["中文插件", "服务"],
    ["a_b", "c"],
    ["a", "b_c"],
  ].map(([pluginName, serverName]) => pluginMcpServerName(pluginName!, serverName!));
  for (const name of names) {
    assert.match(name, /^[A-Za-z0-9_-]+$/, name);
    // Pi 的 mcpNamespace() 会把 `-` 折成 `_`，生成名里出现它就多一个撞名来源。
    assert.equal(name.includes("-"), false, name);
  }
});

test("the suffix keeps names that fold alike apart", () => {
  // `_` 既是分隔符又可能出现在插件名里，只折叠会让这两组撞成同一个连接名。
  assert.notEqual(pluginMcpServerName("a_b", "c"), pluginMcpServerName("a", "b_c"));
  assert.notEqual(pluginMcpServerName("a.b", "c"), pluginMcpServerName("a_b", "c"));
  // 同一个身份必须稳定：连接名变了，tap 与面板都会找不到连接。
  assert.equal(pluginMcpServerName("sample", "app"), pluginMcpServerName("sample", "app"));
});

test("the built-in computer-use constant matches the generator", () => {
  // shared 不能依赖 contracts，常量只能写死；这里锁住两边不漂移。
  assert.equal(
    ZCODE_CUA_OFFICIAL_MCP_NAMESPACE_NAME,
    pluginMcpServerName("computer-use", "computer-use"),
  );
});