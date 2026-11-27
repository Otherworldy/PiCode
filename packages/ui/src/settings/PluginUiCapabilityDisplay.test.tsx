import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import { PluginInstallReviewDialog } from "./PluginInstallReviewDialog.js";
import { PluginUiCapabilityRow } from "./PluginUiCapabilityRow.js";

vi.mock("@/components/ui/dialog.js", () => {
  const Pass = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    Dialog: Pass,
    DialogContent: Pass,
    DialogDescription: Pass,
    DialogFooter: Pass,
    DialogHeader: Pass,
    DialogTitle: Pass,
  };
});

describe("plugin capability pathPrefixes display", () => {
  it("renders pathPrefixes in PluginUiCapabilityRow for zh-CN and en-US", () => {
    const entry = {
      available: true,
      contributionIds: ["memory-pane"],
      id: "workspace.files.write",
      pathPrefixes: [".pi/memory"],
      required: true,
      scope: "workspace" as const,
      state: "pending" as const,
      version: 1,
    };

    const zh = renderToStaticMarkup(
      <ZCodeIntlProvider initialLocale="zh-CN">
        <ul>
          <PluginUiCapabilityRow busy={null} canGrant entry={entry} onMutate={() => {}} />
        </ul>
      </ZCodeIntlProvider>,
    );
    expect(zh).toContain("写入受限路径的工作区文件");
    expect(zh).toContain("限定路径前缀：.pi/memory");

    const en = renderToStaticMarkup(
      <ZCodeIntlProvider initialLocale="en-US">
        <ul>
          <PluginUiCapabilityRow busy={null} canGrant entry={entry} onMutate={() => {}} />
        </ul>
      </ZCodeIntlProvider>,
    );
    expect(en).toContain("Write scoped workspace files");
    expect(en).toContain("Allowed paths: .pi/memory");
  });

  it("renders pathPrefixes inside PluginInstallReviewDialog", () => {
    const html = renderToStaticMarkup(
      <ZCodeIntlProvider initialLocale="zh-CN">
        <PluginInstallReviewDialog
          committing={false}
          onCancel={() => {}}
          onChoice={() => {}}
          review={{
            reviewed: [
              {
                canAuthorize: true,
                capabilities: [],
                installDigest: "a".repeat(64),
                pluginId: "sample-workspace-plugin@picode-local",
                uiCapabilities: [
                  {
                    available: true,
                    contributionIds: ["sample-pane"],
                    id: "workspace.files.read",
                    pathPrefixes: [".pi/data", ".pi/config.json"],
                    required: true,
                    scope: "workspace",
                    version: 1,
                  },
                ],
              },
            ],
            source: { kind: "local", path: "/tmp/sample-workspace-plugin.zip" },
          }}
        />
      </ZCodeIntlProvider>,
    );
    expect(html).toContain('data-testid="picode-plugin-install-review-ui-capability-path-prefixes"');
    expect(html).toContain("限定路径前缀：.pi/data, .pi/config.json");
  });
});
