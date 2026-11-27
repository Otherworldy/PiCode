import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { IServiceAccessor } from "@picode/services";
import { TID_CHAT_MODE_SELECT_ITEM, testId, type IPlatformService } from "@picode/shared";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import { PlatformProvider } from "@/hooks/usePlatform.js";
import { ServiceProvider } from "@/hooks/useServices.js";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import {
  PluginGuiDirectoryProvider,
  type PluginGuiModeDescriptor,
} from "@/native-plugin-gui/index.js";
import { encodePluginModeSwitch, type ActivePluginModeRef } from "./pluginSessionMode.js";
import { V4ComposerModeSwitch } from "./V4ComposerModeControls.js";

type CapturedCheckboxItem = {
  checked: boolean;
  onCheckedChange?: (checked: boolean) => void;
};

const { capturedCheckboxItems, Pass } = vi.hoisted(() => ({
  capturedCheckboxItems: new Map<string, CapturedCheckboxItem>(),
  Pass: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));

vi.mock("@/components/ui/dropdown-menu.js", () => ({
  DropdownMenu: Pass,
  DropdownMenuTrigger: Pass,
  DropdownMenuContent: Pass,
  DropdownMenuSeparator: () => <hr />,
  DropdownMenuRadioGroup: Pass,
  DropdownMenuRadioItem: (props: { children?: ReactNode; "data-testid"?: string }) => (
    <div data-testid={props["data-testid"]}>{props.children}</div>
  ),
  DropdownMenuCheckboxItem: (props: {
    children?: ReactNode;
    checked?: boolean;
    "data-testid"?: string;
    onCheckedChange?: (checked: boolean) => void;
  }) => {
    if (props["data-testid"]) {
      capturedCheckboxItems.set(props["data-testid"], {
        checked: Boolean(props.checked),
        onCheckedChange: props.onCheckedChange,
      });
    }
    return (
      <button
        type="button"
        role="menuitemcheckbox"
        aria-checked={Boolean(props.checked)}
        data-testid={props["data-testid"]}
      >
        {props.children}
      </button>
    );
  },
}));

const samplePluginMode: PluginGuiModeDescriptor = {
  pluginId: "picode-plan",
  contributionId: "plan-mode",
  modeId: "plan",
  title: "Plan Mode",
  titleI18n: { "zh-CN": "计划模式", "en-US": "Plan Mode" },
  description: "Draft a plan before editing",
  descriptionI18n: { "zh-CN": "先规划方案再动手修改", "en-US": "Draft a plan before editing" },
  icon: "list-checks",
  exclusive: true,
  slashCommand: "plan",
};

function renderModeSwitch(input: {
  initialModes?: PluginGuiModeDescriptor[];
  activePluginMode?: ActivePluginModeRef | null;
  locale?: "zh-CN" | "en-US";
  onSwitchMode?: (value: string) => void;
}) {
  const services = {
    nativePluginGuiService: {
      request: vi.fn(async () => ({
        status: "contributions" as const,
        contributions: [],
        modes: input.initialModes ?? [],
      })),
    },
  } as unknown as IServiceAccessor;
  const platform = {
    getPlatform: () => "win32",
  } as unknown as IPlatformService;

  return renderToStaticMarkup(
    <ZCodeIntlProvider initialLocale={input.locale ?? "zh-CN"}>
      <ServiceProvider services={services}>
        <PlatformProvider platform={platform}>
          <TooltipProvider>
            <PluginGuiDirectoryProvider
              activeSessionId="sess-1"
              initialModes={input.initialModes}
              workspace={{ workspacePath: "/repo" }}
            >
              <V4ComposerModeSwitch
                workspacePath="/repo"
                draftConfig={{ mode: "build" }}
                disabled={false}
                activeConfigPicker="mode"
                onConfigPickerOpenChange={() => {}}
                onSwitchMode={input.onSwitchMode ?? (() => {})}
                activePluginMode={input.activePluginMode ?? null}
              />
            </PluginGuiDirectoryProvider>
          </TooltipProvider>
        </PlatformProvider>
      </ServiceProvider>
    </ZCodeIntlProvider>,
  );
}

describe("V4ComposerModeSwitch plugin session modes", () => {
  beforeEach(() => {
    capturedCheckboxItems.clear();
  });

  it("renders zero plugin mode items when modes is empty", () => {
    const html = renderModeSwitch({ initialModes: [] });
    expect(html).not.toContain(`${TID_CHAT_MODE_SELECT_ITEM}-plugin-`);
    expect(html).not.toContain("v4-composer-plugin-mode-marker-");
    expect(html).not.toContain(`data-testid="${testId(TID_CHAT_MODE_SELECT_ITEM, "ui-design")}"`);
    expect(html).not.toContain(`data-testid="${testId(TID_CHAT_MODE_SELECT_ITEM, "goal")}"`);
  });

  it("renders localized plugin mode checkbox and active marker when initialModes is provided", () => {
    const pluginItemTestId = testId(TID_CHAT_MODE_SELECT_ITEM, "plugin-plan");
    const zhHtml = renderModeSwitch({
      initialModes: [samplePluginMode],
      activePluginMode: { pluginId: "picode-plan", modeId: "plan" },
      locale: "zh-CN",
    });
    expect(zhHtml).toContain(`data-testid="${pluginItemTestId}"`);
    expect(zhHtml).toContain('aria-checked="true"');
    expect(zhHtml).toContain("计划模式");
    expect(zhHtml).toContain("先规划方案再动手修改");
    expect(zhHtml).toContain('title="先规划方案再动手修改"');
    expect(zhHtml).toContain('class="truncate text-ui-sm text-foreground-subtle"');
    expect(zhHtml).toContain('data-testid="v4-composer-plugin-mode-marker-plan"');

    const enHtml = renderModeSwitch({
      initialModes: [samplePluginMode],
      activePluginMode: null,
      locale: "en-US",
    });
    expect(enHtml).toContain("Plan Mode");
    expect(enHtml).toContain("Draft a plan before editing");
    expect(enHtml).not.toContain('data-testid="v4-composer-plugin-mode-marker-plan"');
  });

  it("emits encodePluginModeSwitch payload on plugin mode checkbox click", () => {
    const onSwitchMode = vi.fn();
    renderModeSwitch({
      initialModes: [samplePluginMode],
      activePluginMode: null,
      onSwitchMode,
    });

    const item = capturedCheckboxItems.get(testId(TID_CHAT_MODE_SELECT_ITEM, "plugin-plan"));
    expect(item).toBeDefined();
    expect(item?.checked).toBe(false);

    item?.onCheckedChange?.(true);
    expect(onSwitchMode).toHaveBeenLastCalledWith(
      encodePluginModeSwitch({ pluginId: "picode-plan", modeId: "plan" }),
    );

    item?.onCheckedChange?.(false);
    expect(onSwitchMode).toHaveBeenLastCalledWith(encodePluginModeSwitch(null));
  });
});
