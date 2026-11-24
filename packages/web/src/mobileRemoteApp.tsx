import { useEffect, useState } from "react";
import { AppErrorBoundary, Root, ZCodeIntlProvider } from "@picode/ui";
import type { connectViaWebSocket } from "@picode/client";
import type { IPlatformService } from "@picode/shared";
import type {
  MobileRemoteReconnector,
  MobileRemoteTerminalReason,
} from "./mobileRemoteReconnect.js";
import { WebBootstrapErrorScreen } from "./webBootstrapErrorScreen.js";

/** 配对手机拿到的服务集合（`/ws` + web-remote-replayable）。 */
export type MobileRemoteServices = Awaited<ReturnType<typeof connectViaWebSocket>>;

function copy(zh: string, en: string): string {
  return /^zh\b/i.test(navigator.language) ? zh : en;
}

function terminalMessage(reason: MobileRemoteTerminalReason): string {
  if (reason === "pairing-ended") {
    return copy(
      "手机配对已断开。请在桌面重新打开「手机远程控制」并重新扫码。",
      "The pairing has ended. Reopen Mobile Remote on the desktop and scan the QR code again.",
    );
  }
  if (reason === "superseded") {
    return copy(
      "另一台设备用同一配对接管了连接，这台设备已停止重连。需要继续使用请重新扫码。",
      "Another device took over this pairing, so this device stopped reconnecting. Scan the QR code again to keep using it.",
    );
  }
  return copy(
    "和桌面的连接暂时断开，重试也没能恢复。请确认桌面仍在运行后重新加载。",
    "Could not reconnect to the desktop. Make sure it is still running, then reload.",
  );
}

/**
 * 配对手机的应用根组件。
 *
 * 传输重连只替换 services 引用：React 在同位置更新 Root，因此 tab、草稿等客户端 UI 状态
 * 保持不变；`ServiceProvider`/`StoreProvider`/`HostSharedPreferencesSync` 会按新的 accessor
 * 重新读取 Host 快照并重新订阅，但不会重放任何 RPC 或用户输入。
 */
export function MobileRemoteApp({
  reconnector,
  initialServices,
  platform,
}: {
  reconnector: MobileRemoteReconnector<MobileRemoteServices>;
  initialServices: MobileRemoteServices;
  platform: IPlatformService;
}) {
  const [services, setServices] = useState(initialServices);
  const [terminalReason, setTerminalReason] = useState<MobileRemoteTerminalReason | null>(null);

  useEffect(() => {
    // 先订阅再读当前值：首次连接返回后、组件挂载前发生的换代/终态不能丢。
    const offAttach = reconnector.onAttach(setServices);
    const offTerminal = reconnector.onTerminal(setTerminalReason);
    const attached = reconnector.getCurrent();
    if (attached) setServices(attached);
    const terminal = reconnector.getTerminal();
    if (terminal) setTerminalReason(terminal);
    return () => {
      offAttach();
      offTerminal();
      reconnector.dispose();
    };
  }, [reconnector]);

  if (terminalReason) {
    return (
      <WebBootstrapErrorScreen
        title={copy("连接已断开", "Connection ended")}
        message={terminalMessage(terminalReason)}
        // 只有重试耗尽能靠重新加载恢复；配对结束 / 被接管一旦重新加载会立刻重建 socket，
        // 被 4409 接管或把失效配对再演一遍启动失败，所以不提供重试。
        showRetry={terminalReason === "retry-exhausted"}
      />
    );
  }

  return (
    <AppErrorBoundary>
      <ZCodeIntlProvider
        settingService={services.settingService}
        broadcastService={services.broadcastService}
      >
        <Root
          services={services}
          platform={platform}
          allowOpenWorkspace
          preferDirectoryBrowser
          supportsEmbeddedBrowser={false}
          allowRemoteWorkspace={false}
          restoreSession
          persistSession={false}
        />
      </ZCodeIntlProvider>
    </AppErrorBoundary>
  );
}
