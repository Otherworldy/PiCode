import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import enUS from "@/i18n/locales/en-US.js";
import { PluginConfigControls } from "./PluginConfigControls.js";
import { PluginInventoryView } from "./PluginInventoryView.js";
import type { PiPluginInventory } from "./PiPluginsSection.js";
import { PluginStoreCard, type PluginStoreActions } from "./PluginStoreCard.js";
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
        registeredSourceCount={0}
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

  it("shows target unavailable instead of catalog loading or empty when ready is false", () => {
    for (const kind of ["picode", "pi"] as const) {
      const text = render({ kind, view: "installed", ready: false });
      expect(text).toContain(enUS["settings.plugins.picode.targetUnavailable"]);
      expect(text).not.toContain(enUS["settings.plugins.marketplace.catalogLoading"]);
    }
  });
});

describe("concurrent plugin install card states", () => {
  it("renders installing state simultaneously on multiple cards while keeping idle cards clickable", () => {
    const pluginA: StorePluginItem = {
      id: "plan@picode-plugins-official",
      name: "plan",
      marketplace: "picode-plugins-official",
      installed: false,
      restorable: false,
      orphaned: false,
    };
    const pluginB: StorePluginItem = {
      id: "memory@picode-plugins-official",
      name: "memory",
      marketplace: "picode-plugins-official",
      installed: false,
      restorable: false,
      orphaned: false,
    };
    const pluginC: StorePluginItem = {
      id: "process@picode-plugins-official",
      name: "process",
      marketplace: "picode-plugins-official",
      installed: false,
      restorable: false,
      orphaned: false,
    };
    const concurrentActions: PluginStoreActions = {
      ...actions,
      operationId: "plugin:install:memory@picode-plugins-official",
      activeOperationIds: [
        "plugin:install:plan@picode-plugins-official",
        "plugin:install:memory@picode-plugins-official",
      ],
    };

    const renderCard = (item: StorePluginItem) =>
      renderToStaticMarkup(
        <ZCodeIntlProvider initialLocale="en-US">
          <PluginStoreCard item={item} actions={concurrentActions} locale="en-US" />
        </ZCodeIntlProvider>,
      );

    const htmlA = renderCard(pluginA);
    const htmlB = renderCard(pluginB);
    const htmlC = renderCard(pluginC);

    expect(htmlA).toContain('aria-busy="true"');
    expect(htmlA).toContain(enUS["settings.plugins.marketplace.installing"]);
    expect(htmlA).toContain("plugin-row-progress");
    expect(htmlA).toMatch(/<button[^>]*data-testid="plugin-store-install"[^>]*\sdisabled(?:=|\s|>)/);

    expect(htmlB).toContain('aria-busy="true"');
    expect(htmlB).toContain(enUS["settings.plugins.marketplace.installing"]);
    expect(htmlB).toContain("plugin-row-progress");
    expect(htmlB).toMatch(/<button[^>]*data-testid="plugin-store-install"[^>]*\sdisabled(?:=|\s|>)/);

    expect(htmlC).not.toContain('aria-busy="true"');
    expect(htmlC).toContain(enUS["settings.plugins.store.install"]);
    expect(htmlC).not.toContain(enUS["settings.plugins.marketplace.installing"]);
    expect(htmlC).not.toMatch(/<button[^>]*data-testid="plugin-store-install"[^>]*\sdisabled(?:=|\s|>)/);
  });

  it("keeps installed plugin update button enabled when another plugin is installing", () => {
    const installedUpdatable: StorePluginItem = {
      id: "ask-me@picode-plugins-official",
      name: "ask-me",
      marketplace: "picode-plugins-official",
      installed: true,
      restorable: false,
      orphaned: false,
      installedMeta: {
        id: "ask-me@picode-plugins-official",
        name: "ask-me",
        marketplace: "picode-plugins-official",
        enabled: true,
        scope: "user",
        version: "0.2.0",
        latestVersion: "0.3.0",
        updateStatus: "update-available",
      },
    };
    const otherBusyActions: PluginStoreActions = {
      ...actions,
      operationId: "plugin:install:plan@picode-plugins-official",
      activeOperationIds: ["plugin:install:plan@picode-plugins-official"],
    };
    const html = renderToStaticMarkup(
      <ZCodeIntlProvider initialLocale="en-US">
        <PluginStoreCard item={installedUpdatable} actions={otherBusyActions} locale="en-US" />
      </ZCodeIntlProvider>,
    );
    const updateBtnMatch = html.match(/<button[^>]*data-testid="plugin-store-card-update"[^>]*>/);
    expect(updateBtnMatch).not.toBeNull();
    expect(updateBtnMatch?.[0]).not.toMatch(/\sdisabled(?:=|\s|>)/);
  });
});

describe("PluginConfigControls localization", () => {
  const memoryPlugin = {
    id: "picode-memory@picode-plugins-official",
    name: "picode-memory",
    enabled: true,
    source: "cache",
    marketplace: "picode-plugins-official",
    skillRootCount: 0,
    commandRootCount: 0,
    mcpServerNames: [],
    rootPath: "/plugins/picode-memory",
    userConfig: {
      enabled: {
        type: "boolean" as const,
        default: false,
        title: "Enable Project Memory",
        titleI18n: {
          "en-US": "Enable Project Memory",
          "zh-CN": "启用项目记忆",
        },
        description: "Default switch for workspace memory.",
        descriptionI18n: {
          "en-US": "Default switch for workspace memory.",
          "zh-CN": "工作区项目记忆默认开关。",
        },
      },
      expiryDays: {
        type: "number" as const,
        default: 90,
        title: "Idle Expiry Days",
      },
    },
  };

  it("renders titleI18n and descriptionI18n matching zh-CN and falls back when absent", () => {
    const htmlZh = renderToStaticMarkup(
      <ZCodeIntlProvider initialLocale="zh-CN">
        <PluginConfigControls
          disabled={false}
          hasChanges={false}
          getValue={(_plugin, _key, option) => option.default ?? ""}
          onSave={vi.fn()}
          onSetDraft={vi.fn()}
          plugin={memoryPlugin}
          scope="user"
        />
      </ZCodeIntlProvider>,
    );
    expect(htmlZh).toContain("启用项目记忆");
    expect(htmlZh).toContain("工作区项目记忆默认开关。");
    expect(htmlZh).toContain("Idle Expiry Days");
    expect(htmlZh).not.toContain("Enable Project Memory");

    const htmlEn = renderToStaticMarkup(
      <ZCodeIntlProvider initialLocale="en-US">
        <PluginConfigControls
          disabled={false}
          hasChanges={false}
          getValue={(_plugin, _key, option) => option.default ?? ""}
          onSave={vi.fn()}
          onSetDraft={vi.fn()}
          plugin={memoryPlugin}
          scope="user"
        />
      </ZCodeIntlProvider>,
    );
    expect(htmlEn).toContain("Enable Project Memory");
    expect(htmlEn).toContain("Default switch for workspace memory.");
    expect(htmlEn).not.toContain("启用项目记忆");
  });
});
