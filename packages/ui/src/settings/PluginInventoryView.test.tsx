import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import enUS from "@/i18n/locales/en-US.js";
import { PluginInventoryView } from "./PluginInventoryView.js";
import type { PiPluginInventory } from "./PiPluginsSection.js";
import type { PluginStoreActions } from "./PluginStoreCard.js";
import type { StorePluginItem } from "./pluginStoreListing.js";

const actions: PluginStoreActions = {
  onOpenDetail: vi.fn(),
  onInstall: vi.fn(),
  onUninstall: vi.fn(),
  onUpdate: vi.fn(),
  operationId: null,
  togglingPluginId: null,
};

/** overview 失败后由 list 回退给出的已安装行：没有目录元数据，但有运行时信息。 */
const fallbackInstalled: StorePluginItem = {
  id: "notes@removed",
  name: "notes",
  marketplace: "removed",
  installed: true,
  restorable: false,
  orphaned: false,
};

function piInventory(overrides: Partial<PiPluginInventory> = {}): PiPluginInventory {
  return {
    cards: null,
    check: null,
    market: () => null,
    openSource: () => {},
    count: 0,
    total: 0,
    updateCount: 0,
    notice: null,
    loading: false,
    ...overrides,
  };
}

function render(overrides: Partial<Parameters<typeof PluginInventoryView>[0]> = {}): string {
  const markup = renderToStaticMarkup(
    <ZCodeIntlProvider initialLocale="en-US">
      <PluginInventoryView
        view="installed"
        kind="picode"
        onKindChange={() => {}}
        onViewChange={() => {}}
        pi={piInventory()}
        items={[]}
        query=""
        sources={[]}
        actions={actions}
        nativeLoading={false}
        catalogKnown
        catalogUnavailable={false}
        ready
        error={null}
        onRefresh={() => {}}
        {...overrides}
      />
    </ZCodeIntlProvider>,
  );
  // 断言只看可见文本，避免被 class 名里的数字干扰；同时还原 SSR 转义的实体。
  return markup
    .replace(/<[^>]+>/g, "")
    .replaceAll("&#x27;", "'")
    .replaceAll("&quot;", '"')
    .replaceAll("&amp;", "&");
}

describe("PiCode installed count", () => {
  it("shows the count of rows the list fallback still knows after an overview failure", () => {
    const text = render({ items: [fallbackInstalled], catalogKnown: false });
    expect(text).toContain(`${enUS["settings.plugins.picode.inlineTitle"]}1`);
    expect(text).toContain(`${enUS["settings.plugins.store.installedStrip"]}1`);
  });

  it("treats a zero fallback as unknown instead of rendering a fake zero", () => {
    const text = render({ items: [], catalogKnown: false, catalogUnavailable: true });
    expect(text).toContain(enUS["settings.plugins.picode.inventoryUnknown"]);
    expect(text).not.toContain(enUS["settings.plugins.picode.manageEmpty"]);
    // 维度与状态标签上都不能带计数：PiCode 标签后直接是 Pi 标签，Installed 后直接是 Available。
    expect(text).toContain(
      `${enUS["settings.plugins.picode.inlineTitle"]}${enUS["settings.plugins.pi.title"]}`,
    );
    expect(text).toContain(
      `${enUS["settings.plugins.store.installedStrip"]}${enUS["settings.plugins.picode.availableTab"]}`,
    );
  });
});

describe("PiCode catalog failure", () => {
  it("offers an explicit retry instead of a blank marketplace or a fake empty state", () => {
    const text = render({
      view: "marketplace",
      catalogKnown: false,
      catalogUnavailable: true,
      sources: [],
    });
    expect(text).toContain(enUS["settings.plugins.picode.catalogFailed"]);
    expect(text).toContain(enUS["common.retry"]);
    expect(text).not.toContain(enUS["settings.plugins.picode.emptySources"]);
  });
});

describe("Pi availability", () => {
  it("keeps the Pi empty state independent from PiCode loading", () => {
    const text = render({ kind: "pi", view: "installed", nativeLoading: true });
    expect(text).toContain(enUS["settings.plugins.pi.empty"]);
    expect(text).not.toContain(enUS["settings.plugins.marketplace.catalogLoading"]);
  });
});
