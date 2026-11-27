import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppSettings, AppUpdateErrorCode, IPlatformService } from "@picode/shared";
import { PlatformProvider } from "@/hooks/usePlatform.js";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import enUS from "@/i18n/locales/en-US.js";
import zhCN from "@/i18n/locales/zh-CN.js";
import {
  AboutSettingsSection,
  resolveAppUpdateErrorMessageId,
  shouldAutoCheckAppUpdateOnMount,
} from "./AboutSettingsSection.js";

const mockUpdate = vi.fn(async (_patch: Partial<AppSettings>) => undefined);
const mockSettingsState: {
  settings: Partial<AppSettings> | null;
  loading: boolean;
} = {
  settings: { autoCheckAppUpdates: true, includePrereleaseUpdates: false },
  loading: false,
};

const capturedSwitches = new Map<
  string,
  { checked?: boolean; onCheckedChange?: (checked: boolean) => void }
>();

vi.mock("@/hooks/useSettingService.js", () => ({
  useSettings: () => ({
    settings: mockSettingsState.settings,
    loading: mockSettingsState.loading,
    error: null,
    update: mockUpdate,
    refresh: vi.fn(async () => undefined),
  }),
}));

vi.mock("@/components/ui/switch.js", () => ({
  Switch: (props: {
    "data-testid"?: string;
    checked?: boolean;
    disabled?: boolean;
    onCheckedChange?: (checked: boolean) => void;
  }) => {
    if (props["data-testid"]) {
      capturedSwitches.set(props["data-testid"], {
        checked: props.checked,
        onCheckedChange: props.onCheckedChange,
      });
    }
    return (
      <input
        type="checkbox"
        data-testid={props["data-testid"]}
        checked={Boolean(props.checked)}
        disabled={props.disabled}
        readOnly
      />
    );
  },
}));

function desktopPlatform(): IPlatformService {
  return {
    getAppUpdateState: vi.fn(async () => ({ phase: "idle", currentVersion: "4.0.0" })),
    checkAppUpdate: vi.fn(async () => ({ phase: "upToDate", currentVersion: "4.0.0" })),
    downloadAppUpdate: vi.fn(async () => ({ phase: "upToDate", currentVersion: "4.0.0" })),
    onAppUpdateStateChanged: vi.fn(() => () => {}),
  } as unknown as IPlatformService;
}

describe("AboutSettingsSection update preferences", () => {
  beforeEach(() => {
    capturedSwitches.clear();
    mockUpdate.mockClear();
    mockSettingsState.settings = { autoCheckAppUpdates: true, includePrereleaseUpdates: false };
    mockSettingsState.loading = false;
  });

  it("renders both independent update switches on desktop and persists toggles", async () => {
    const html = renderToStaticMarkup(
      <PlatformProvider platform={desktopPlatform()}>
        <ZCodeIntlProvider initialLocale="zh-CN">
          <AboutSettingsSection />
        </ZCodeIntlProvider>
      </PlatformProvider>,
    );

    expect(html).toContain("自动检查并下载更新");
    expect(html).toContain("接收测试版本更新");
    expect(capturedSwitches.get("about-auto-check-updates-switch")?.checked).toBe(true);
    expect(capturedSwitches.get("about-include-prerelease-switch")?.checked).toBe(false);

    capturedSwitches.get("about-auto-check-updates-switch")?.onCheckedChange?.(false);
    expect(mockUpdate).toHaveBeenCalledWith({ autoCheckAppUpdates: false });

    // 同一渲染态的 savingPreference 会等待状态更新，分开验证第二项。
    mockUpdate.mockClear();
    capturedSwitches.clear();
    renderToStaticMarkup(
      <PlatformProvider platform={desktopPlatform()}>
        <ZCodeIntlProvider initialLocale="en-US">
          <AboutSettingsSection />
        </ZCodeIntlProvider>
      </PlatformProvider>,
    );
    capturedSwitches.get("about-include-prerelease-switch")?.onCheckedChange?.(true);
    expect(mockUpdate).toHaveBeenCalledWith({ includePrereleaseUpdates: true });
  });

  it("hides desktop update switches when checkAppUpdate is unavailable (Web)", () => {
    const html = renderToStaticMarkup(
      <PlatformProvider platform={{} as IPlatformService}>
        <ZCodeIntlProvider initialLocale="zh-CN">
          <AboutSettingsSection />
        </ZCodeIntlProvider>
      </PlatformProvider>,
    );

    expect(html).not.toContain("about-auto-check-updates-switch");
    expect(html).not.toContain("about-include-prerelease-switch");
  });

  it("gates mount auto-check strictly on autoCheckAppUpdates and active transfer phases", () => {
    expect(shouldAutoCheckAppUpdateOnMount({ autoCheckAppUpdates: false, phase: "idle" })).toBe(
      false,
    );
    expect(shouldAutoCheckAppUpdateOnMount({ autoCheckAppUpdates: true, phase: "idle" })).toBe(
      true,
    );
    expect(
      shouldAutoCheckAppUpdateOnMount({ autoCheckAppUpdates: true, phase: "checking" }),
    ).toBe(false);
    expect(
      shouldAutoCheckAppUpdateOnMount({ autoCheckAppUpdates: true, phase: "downloading" }),
    ).toBe(false);
    expect(
      shouldAutoCheckAppUpdateOnMount({ autoCheckAppUpdates: true, phase: "downloaded" }),
    ).toBe(false);
    expect(
      shouldAutoCheckAppUpdateOnMount({ autoCheckAppUpdates: true, phase: "installing" }),
    ).toBe(false);
  });

  it("maps every AppUpdateErrorCode to an existing zh-CN and en-US message key", () => {
    const codes: AppUpdateErrorCode[] = [
      "no-release",
      "network",
      "no-asset",
      "unpackaged",
      "download-failed",
      "install-failed",
    ];
    for (const code of codes) {
      const id = resolveAppUpdateErrorMessageId(code);
      expect(zhCN[id as keyof typeof zhCN]).toBeTruthy();
      expect(enUS[id as keyof typeof enUS]).toBeTruthy();
    }
  });
});
