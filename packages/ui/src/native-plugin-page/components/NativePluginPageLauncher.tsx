import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AppWindowIcon } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.js";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import { cn } from "@/components/lib/utils.js";
import { useOptionalPlatform } from "@/hooks/usePlatform.js";
import { useServices } from "@/hooks/useServices.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";
import type {
  NativePluginPageBinding,
  NativePluginPageCopyTextExecutor,
  NativePluginPageFrameSource,
  NativePluginPageHostSettingsService,
  NativePluginPageSelectFileExecutor,
} from "../contract.js";
import {
  buildNativePluginPageLaunchScopeKey,
  buildNativePluginPageWorkspace,
  createNativePluginPageLaunchTracker,
  nativePluginPageScopeKey,
  readNativePluginPagePortId,
  type NativePluginPageWorkspace,
} from "../domain/launchTarget.js";
import {
  createNativePluginPageFrameSource,
  readNativePluginPageAppLocation,
  resolveNativePluginPageAppAncestor,
} from "../domain/pageUrl.js";
import { readNativePluginPageHostSettingsService } from "../domain/hostSettings.js";
import { buildNativePluginPageSelectFileExecutor } from "./nativePluginPageSelectFileExecutor.js";
import { buildNativePluginPageWorkspaceFileOpenExecutor } from "./nativePluginPageWorkspaceFileOpenExecutor.js";
import type { NativePluginPageWorkspaceFileOpen } from "./useNativePluginPageWorkspaceFileOpen.js";
import {
  buildNativePluginPageCopyTextAuthorizer,
  buildNativePluginPageCopyTextExecutor,
} from "./nativePluginPageCopyTextExecutor.js";
import {
  IDLE_LIST,
  type ListState,
  type NativePluginPageLauncherNotice,
  NativePluginPageLauncherMenu,
  type PageListItem,
} from "./NativePluginPageLauncherMenu.js";
import { NativePluginPageView } from "./NativePluginPageView.js";

export interface NativePluginPageLauncherProps {
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
  className?: string;
}

/** 已打开的全内容视图：句柄、帧来源与一次性释放都随本次 `open` 冻结。 */
interface OpenedPage {
  title: string;
  binding: NativePluginPageBinding;
  source: NativePluginPageFrameSource;
  channelToken: string;
  appAncestor: string;
  release: () => void;
  /** 打开时冻结的设置事件面；宿主未提供时为 null，展示行为不变。 */
  settingsService: NativePluginPageHostSettingsService | null;
  /** `open` 投影宣告 `select-file` 时才注入；否则页面请求按不可用结算。 */
  selectFile: NativePluginPageSelectFileExecutor | undefined;
  /** `open` 投影宣告 `copy-text`、有活体复核端口且有安全上下文剪贴板时才注入。 */
  copyText: NativePluginPageCopyTextExecutor | undefined;
  openWorkspaceFile: NativePluginPageWorkspaceFileOpen | undefined;
}

/** 释放句柄：捕获打开它的端口与工作区，恰好提交一次 `close`，不重试。 */
function createRelease(input: {
  service: NonNullable<ReturnType<typeof useServices>["nativePluginPageService"]>;
  workspace: NativePluginPageWorkspace;
  instanceId: string;
}): () => void {
  let released = false;
  return () => {
    if (released) return;
    released = true;
    input.service
      .control({ instanceId: input.instanceId, kind: "close", workspace: input.workspace })
      .catch((error: unknown) => {
        logger.warn("[native-plugin-page] 释放页面实例失败", {
          error: error instanceof Error ? error.message : String(error),
          instanceId: input.instanceId,
        });
      });
  };
}

/**
 * `app.page` 的产品入口：图标按钮 + 下拉菜单，打开后挂载全内容隔离视图。
 *
 * 请求全部由事件处理器发起（打开菜单才列举、选中条目才打开），没有挂载即请求的 effect。
 * 作用域（工作区 + 连接端口）变化或卸载时，已打开的实例与在途 `open` 的迟到回执都会按
 * 打开时的目标释放一次，不在新连接上渲染旧页面。
 */
export function NativePluginPageLauncher({
  className,
  remoteSessionId,
  workspaceIdentity,
  workspacePath,
}: NativePluginPageLauncherProps) {
  const services = useServices();
  const platform = useOptionalPlatform();
  const { intl } = useZCodeIntl();
  const service = services.nativePluginPageService;
  const resolveOrigin = platform?.resolveNativePluginPageOrigin;
  const settingsService = useMemo(
    () => readNativePluginPageHostSettingsService(service),
    [service],
  );

  const workspace = useMemo(
    () => buildNativePluginPageWorkspace({ remoteSessionId, workspaceIdentity, workspacePath }),
    [remoteSessionId, workspaceIdentity, workspacePath],
  );
  const scopeKey = useMemo(
    () =>
      buildNativePluginPageLaunchScopeKey({
        portId: readNativePluginPagePortId(services),
        workspaceKey: workspace ? nativePluginPageScopeKey(workspace) : "",
        workspacePath,
      }),
    [services, workspace, workspacePath],
  );

  const [listState, setListState] = useState<ListState>(IDLE_LIST);
  const [notice, setNotice] = useState<NativePluginPageLauncherNotice>(null);
  const [opened, setOpened] = useState<OpenedPage | null>(null);
  const openedRef = useRef<OpenedPage | null>(null);
  const listTracker = useRef(createNativePluginPageLaunchTracker());
  const openTracker = useRef(createNativePluginPageLaunchTracker());
  const openingRef = useRef(false);
  const scopeRef = useRef(scopeKey);
  const capabilityRef = useRef({
    platform,
    resolveOrigin,
    selectionService: services.nativePluginPlatformSelectionService,
    service,
    settingsService,
    workspace,
  });
  capabilityRef.current = {
    platform,
    resolveOrigin,
    selectionService: services.nativePluginPlatformSelectionService,
    service,
    settingsService,
    workspace,
  };

  const commitOpened = useCallback((page: OpenedPage | null) => {
    openedRef.current = page;
    setOpened(page);
  }, []);

  useLayoutEffect(() => {
    if (scopeRef.current === scopeKey) return;
    scopeRef.current = scopeKey;
    // 旧作用域的在途请求与已打开实例都属于旧工作区/旧连接。
    listTracker.current.invalidate();
    openTracker.current.invalidate();
    setListState(IDLE_LIST);
    setNotice(null);
    const previous = openedRef.current;
    if (previous) {
      commitOpened(null);
      previous.release();
    }
  }, [commitOpened, scopeKey]);

  useLayoutEffect(
    () => () => {
      // 卸载时也淘汰在途回执；若宿主已创建实例，由原请求的闭包交还。
      listTracker.current.invalidate();
      openTracker.current.invalidate();
      const previous = openedRef.current;
      openedRef.current = null;
      previous?.release();
    },
    [],
  );

  const handleMenuOpenChange = useCallback((open: boolean) => {
    const { service: currentService, workspace: currentWorkspace } = capabilityRef.current;
    if (!open || !currentService || !currentWorkspace) return;
    const token = listTracker.current.begin();
    setListState({ pages: [], status: "loading" });
    setNotice(null);
    currentService
      .control({ kind: "list", workspace: currentWorkspace })
      .then((result) => {
        if (!listTracker.current.isCurrent(token)) return;
        setListState(
          result.status === "listed"
            ? { pages: [...result.pages], status: "ready" }
            : { pages: [], status: "failed" },
        );
      })
      .catch(() => {
        // 宿主拒绝与读取失败对用户是同一件事：中性说明，不重试、不显示错误码。
        if (!listTracker.current.isCurrent(token)) return;
        setListState({ pages: [], status: "failed" });
      });
  }, []);

  const handleSelect = useCallback(
    (item: PageListItem) => {
      const {
        platform: currentPlatform,
        resolveOrigin: currentResolve,
        selectionService: currentSelectionService,
        service: currentService,
        settingsService: currentSettingsService,
        workspace: currentWorkspace,
      } = capabilityRef.current;
      if (!currentResolve || !currentService || !currentWorkspace) return;
      if (openingRef.current || openedRef.current) return;
      const appAncestor = resolveNativePluginPageAppAncestor(readNativePluginPageAppLocation());
      if (!appAncestor) {
        setNotice("unavailable");
        return;
      }
      openingRef.current = true;
      const token = openTracker.current.begin();
      setNotice(null);

      void (async () => {
        try {
          // origin 只取平台指派值：拿不到就不打开，不退回应用 origin。
          const origin = await currentResolve();
          if (!openTracker.current.isCurrent(token)) return;
          if (!origin) {
            setNotice("unavailable");
            return;
          }
          const result = await currentService.control({
            contributionId: item.contributionId,
            kind: "open",
            pluginId: item.pluginId,
            workspace: currentWorkspace,
          });
          const instance = result.status === "opened" ? result.instance : null;
          const stale = !openTracker.current.isCurrent(token);
          const identityMatches =
            instance?.pluginId === item.pluginId &&
            instance?.contributionId === item.contributionId;
          const release = instance
            ? createRelease({
                instanceId: instance.instanceId,
                service: currentService,
                workspace: currentWorkspace,
              })
            : null;
          if (!instance || !identityMatches) {
            // 回执对不上本次目标：句柄（若有）不可用，立即交还。
            release?.();
            if (!stale) setNotice("failed");
            return;
          }
          if (stale) {
            // 工作区或连接已换代：句柄不能渲染到新作用域，也不留无人回收的实例。
            release?.();
            return;
          }
          const source = createNativePluginPageFrameSource({
            appAncestor,
            instance,
            origin,
          });
          if (!source || !release) {
            release?.();
            setNotice("failed");
            return;
          }
          commitOpened({
            appAncestor,
            binding: {
              contributionId: instance.contributionId,
              installGeneration: instance.generation,
              instanceId: instance.instanceId,
              pluginId: instance.pluginId,
              scopeKey: nativePluginPageScopeKey(currentWorkspace),
            },
            channelToken: instance.token,
            release,
            openWorkspaceFile: buildNativePluginPageWorkspaceFileOpenExecutor({
              instance,
              platform: currentPlatform,
              selectionService: currentSelectionService,
              workspace: currentWorkspace,
            }),
            selectFile: buildNativePluginPageSelectFileExecutor({
              instance,
              platform: currentPlatform,
              selectionService: currentSelectionService,
              workspace: currentWorkspace,
            }),
            // 复制写入只发生在客户端设备：只在投影宣告、复核端口与本机剪贴板都齐备时注入。
            copyText: buildNativePluginPageCopyTextExecutor({
              authorize: buildNativePluginPageCopyTextAuthorizer({
                instanceId: instance.instanceId,
                service: currentService,
                workspace: currentWorkspace,
              }),
              instance,
            }),
            settingsService: currentSettingsService,
            source,
            title: item.title,
          });
        } catch (error: unknown) {
          logger.warn("[native-plugin-page] 打开插件页面失败", {
            contributionId: item.contributionId,
            error: error instanceof Error ? error.message : String(error),
            pluginId: item.pluginId,
          });
          if (openTracker.current.isCurrent(token)) setNotice("failed");
        } finally {
          openingRef.current = false;
        }
      })();
    },
    [commitOpened],
  );

  const handleCloseView = useCallback(() => {
    const previous = openedRef.current;
    if (!previous) return;
    commitOpened(null);
    previous.release();
  }, [commitOpened]);

  if (!service || !resolveOrigin || !workspace) return null;

  const label = intl.formatMessage({ id: "nativePluginPage.launcher" });
  const overlay = opened ? (
    <NativePluginPageView
      appAncestor={opened.appAncestor}
      binding={opened.binding}
      channelToken={opened.channelToken}
      copyText={opened.copyText}
      onClose={handleCloseView}
      openWorkspaceFile={opened.openWorkspaceFile}
      selectFile={opened.selectFile}
      settingsService={opened.settingsService}
      source={opened.source}
      title={opened.title}
    />
  ) : null;
  const portalTarget = typeof document === "undefined" ? null : document.body;

  return (
    <>
      <DropdownMenu onOpenChange={handleMenuOpenChange}>
        <ControlHintTooltip title={label} side="bottom">
          <DropdownMenuTrigger asChild>
            <Button
              aria-label={label}
              className={cn(
                "text-foreground hover:bg-hover hover:text-foreground [app-region:no-drag]",
                className,
              )}
              data-testid="native-plugin-page-launcher"
              size="icon-md"
              type="button"
              variant="ghost"
            >
              <AppWindowIcon className="size-4" />
            </Button>
          </DropdownMenuTrigger>
        </ControlHintTooltip>
        <DropdownMenuContent
          align="end"
          className="min-w-0 w-max max-w-[min(20rem,80vw)] [&_[data-slot=dropdown-menu-item]]:pr-6"
          data-testid="native-plugin-page-menu"
        >
          <DropdownMenuLabel>{label}</DropdownMenuLabel>
          <NativePluginPageLauncherMenu
            listState={listState}
            notice={notice}
            onSelect={handleSelect}
          />
        </DropdownMenuContent>
      </DropdownMenu>
      {overlay ? (portalTarget ? createPortal(overlay, portalTarget) : overlay) : null}
    </>
  );
}
