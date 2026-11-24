import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { IServiceAccessor } from "@picode/services";
import type { ZCodeNativePluginPageControlResult } from "@picode/shared";
import { Button } from "@/components/ui/button.js";
import { useOptionalPlatform } from "@/hooks/usePlatform.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import {
  createNativePluginPageFrameSource,
  createNativePluginPageRelease,
  NativePluginPageFrame,
  nativePluginPageScopeKey,
  readNativePluginPageAppLocation,
  resolveNativePluginPageAppAncestor,
  NATIVE_PLUGIN_PAGE_ALLOWED_FRAME_SCHEMES,
  type NativePluginPageFrameSource,
  type NativePluginPageWorkspace,
} from "@/native-plugin-page/index.js";
import type { PluginConfigPageTarget } from "@/store/pluginManagementStore.js";

type Page = Extract<
  ZCodeNativePluginPageControlResult,
  { status: "listedSettingsPages" }
>["pages"][number];
type Instance = Extract<
  ZCodeNativePluginPageControlResult,
  { status: "openedSettingsPage" }
>["instance"];

export function InstalledPluginSettingsPage({
  service,
  workspace,
  pluginId,
  contextGeneration,
  busy,
  renderConfig,
}: {
  service: NonNullable<IServiceAccessor["nativePluginPageService"]>;
  workspace: NativePluginPageWorkspace;
  pluginId: string;
  contextGeneration: number;
  busy: boolean;
  renderConfig: (page?: PluginConfigPageTarget) => ReactNode;
}) {
  const { intl } = useZCodeIntl();
  const resolveOrigin = useOptionalPlatform()?.resolveNativePluginPageOrigin;
  const [pages, setPages] = useState<Page[]>([]);
  const [opening, setOpening] = useState(false);
  const [failed, setFailed] = useState(false);
  const [opened, setOpened] = useState<{
    instance: Instance;
    title: string;
    ancestor: string;
    source: NativePluginPageFrameSource;
  } | null>(null);
  const frame = useMemo(
    () =>
      opened && {
        binding: {
          contributionId: opened.instance.contributionId,
          installGeneration: opened.instance.generation,
          instanceId: opened.instance.instanceId,
          pluginId,
          scopeKey: nativePluginPageScopeKey(workspace),
        },
        createFrameSource: () => opened.source,
      },
    [opened, pluginId, workspace],
  );
  const epoch = useRef(0);
  const pending = useRef(false);
  const release = useRef<(() => void) | null>(null);

  useLayoutEffect(() => {
    const current = ++epoch.current;
    setPages([]);
    setOpened(null);
    setOpening(false);
    setFailed(false);
    if (resolveOrigin) {
      void service
        .control({ kind: "listSettingsPages", workspace, installedPluginId: pluginId })
        .then((result) => {
          if (epoch.current === current && result.status === "listedSettingsPages") {
            setPages(result.pages.filter((page) => page.pluginId === pluginId));
          }
        })
        .catch(() => {}); // 旧 Host 不支持专用请求时，详情保留已有配置入口。
    }
    return () => {
      ++epoch.current;
      pending.current = false;
      release.current?.();
      release.current = null;
    };
  }, [contextGeneration, pluginId, resolveOrigin, service, workspace]);

  async function open(page: Page) {
    if (!resolveOrigin || pending.current || release.current || busy) return;
    pending.current = true;
    setOpening(true);
    setFailed(false);
    const current = epoch.current;
    try {
      const ancestor = resolveNativePluginPageAppAncestor(readNativePluginPageAppLocation());
      const origin = await resolveOrigin();
      if (current !== epoch.current) return;
      if (!origin || !ancestor) throw new Error("Plugin page origin unavailable");
      const result = await service.control({
        kind: "openSettingsPage",
        workspace,
        installedPluginId: pluginId,
        contributionId: page.contributionId,
        viewId: page.viewId,
      });
      if (result.status !== "openedSettingsPage")
        throw new Error("Plugin settings page unavailable");
      const { instance } = result;
      const close = createNativePluginPageRelease({
        service,
        workspace,
        instanceId: instance.instanceId,
      });
      if (epoch.current !== current) {
        close();
        return;
      }
      const source = createNativePluginPageFrameSource({ appAncestor: ancestor, instance, origin });
      if (
        !source ||
        instance.pluginId !== pluginId ||
        instance.contributionId !== page.contributionId ||
        instance.viewId !== page.viewId
      ) {
        close();
        throw new Error("Plugin settings page target changed");
      }
      release.current = close;
      setOpened({ instance, title: page.title, ancestor, source });
    } catch {
      if (current === epoch.current) setFailed(true);
    } finally {
      if (current === epoch.current) {
        pending.current = false;
        setOpening(false);
      }
    }
  }

  function close() {
    release.current?.();
    release.current = null;
    setOpened(null);
  }

  return (
    <>
      {opened && frame ? (
        <section className="space-y-2" data-testid="installed-plugin-settings-page">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-ui-base font-medium">{opened.title}</h3>
            <Button variant="outline" size="sm" onClick={close}>
              {intl.formatMessage({ id: "nativePluginPage.close" })}
            </Button>
          </div>
          <div className="h-64 overflow-hidden rounded-md border border-border">
            <NativePluginPageFrame
              key={opened.instance.instanceId}
              title={opened.title}
              appOrigin={opened.ancestor}
              allowedSchemes={NATIVE_PLUGIN_PAGE_ALLOWED_FRAME_SCHEMES}
              {...frame}
              channelToken={opened.instance.token}
              onClose={close}
            />
          </div>
        </section>
      ) : pages.length > 0 ? (
        <div className="flex flex-wrap gap-2" data-testid="installed-plugin-settings-page-entries">
          {pages.map((page) => (
            <Button
              key={page.contributionId}
              variant="outline"
              size="sm"
              disabled={busy || opening}
              onClick={(event) => {
                if (event.nativeEvent.isTrusted) void open(page);
              }}
            >
              {page.title}
            </Button>
          ))}
        </div>
      ) : null}
      {failed ? (
        <p role="alert" className="text-ui-sm text-destructive">
          {intl.formatMessage({ id: "nativePluginPage.openFailed" })}
        </p>
      ) : null}
      {renderConfig(
        opened
          ? {
              service,
              contextGeneration,
              target: { instanceId: opened.instance.instanceId, workspace },
            }
          : undefined,
      )}
    </>
  );
}
