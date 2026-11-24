import {
  PLUGIN_SCOPED_PLATFORM_CLIPBOARD_MAX_CHARS,
  type PluginScopedPlatformIntentResult,
} from "@picode/shared";
import type { IServiceAccessor } from "@picode/services";
import {
  resolveNavigatorDeferredClipboard,
  type PluginScopedPlatformDeferredClipboardPort,
} from "@/plugin-host-services/pluginScopedPlatformPort.js";
import type { NativePluginPageCopyTextExecutor } from "../contract.js";
import type { NativePluginPageWorkspace } from "../domain/launchTarget.js";
import type { NativePluginPageOpenedHandle } from "./nativePluginPageSelectFileExecutor.js";

const notGranted = {
  intent: "copy-text",
  reason: "intent-unsupported",
  status: "rejected",
} as const;
const gestureMissing = {
  intent: "copy-text",
  reason: "gesture-missing",
  status: "rejected",
} as const;
const writeFailed = {
  intent: "copy-text",
  reason: "clipboard-write-failed",
  status: "failed",
} as const;
const completed = { intent: "copy-text", status: "completed" } as const;

/**
 * 表示 promise 因授权或实例失效被拒。只用本地标记区分：W3C 规定表示被拒时 `write()` 同样以
 * `NotAllowedError` 失败，因此不能按错误类型把「意图不再成立」当成「平台写入失败」。
 */
class CopyTextIntentRejected extends Error {
  constructor() {
    super("copy-text intent rejected");
    this.name = "CopyTextIntentRejected";
  }
}

/**
 * 活体授权复核的产品实现：走与 `open`/`close` 同一条页面控制面、同一附件与工作区的**只读**操作
 * `recheckCopyText`。
 *
 * 只问「这个已打开的页面实例此刻是否仍然逐目标授予 `app` 作用域的 `platform.copy-text`」：实例身份、
 * 安装代次与逐目标授予都只有 CLI 一份，客户端不缓存结论、也不做第二次判定。
 *
 * 任何非授权回执（未打开/已关闭/已换代/已撤权/目录未开放/协议拒绝/超时/抛错）都是不授权：
 * 调用方因此只会得到「不渲染确认条」或「不交付字节」，而不是「换一条路继续写剪贴板」。
 * 同一个函数在显示确认条前与点击写入时各调用一次，两次都是同一份只读复核，不缓存。
 */
export function buildNativePluginPageCopyTextAuthorizer(input: {
  service: NonNullable<IServiceAccessor["nativePluginPageService"]>;
  instanceId: string;
  workspace: NativePluginPageWorkspace;
}): () => Promise<boolean> {
  return async () => {
    try {
      const result = await input.service.control({
        instanceId: input.instanceId,
        kind: "recheckCopyText",
        workspace: input.workspace,
      });
      return result.status === "copyTextRecheck" && result.authorized === true;
    } catch {
      // 协议拒绝、超时与传输失败对客户端是同一件事：不授权。
      return false;
    }
  };
}

export interface BuildNativePluginPageCopyTextExecutorInput {
  instance: NativePluginPageOpenedHandle;
  /**
   * 显示确认条之前的活体授权复核（撤权、换代、连接失效都要重新问一次）。
   * 缺省时不注入执行器：`open` 投影只是打开那一刻的事实，没有复核端口就不能写剪贴板。
   */
  authorize?: (() => Promise<boolean>) | undefined;
  /**
   * 延迟表示的剪贴板端口覆盖：缺省探测宿主窗口的 `navigator.clipboard.write` 与 `ClipboardItem`；
   * 传 `null` 表示「本环境没有剪贴板」（非安全上下文与非浏览器环境验收用）。
   */
  clipboard?: PluginScopedPlatformDeferredClipboardPort | null | undefined;
}

/**
 * 把 `open` 投影宣告的 `copy-text` 接到客户端剪贴板。
 *
 * 三道门都必须过：
 * 1. 该实例的 `open` 投影宣告了 `copy-text`（目录 `supported`、贡献声明与逐目标授予三件事的结果）；
 * 2. 注入了活体授权复核端口；
 * 3. 本客户端有可用的 `navigator.clipboard.write` **与** `ClipboardItem`。
 *
 * 第 3 条就是安全上下文的判定：两者都只在安全上下文存在，因此配对手机走 LAN HTTP 时没有这个端口，执行器不注入、
 * 请求由宿主结算 `unavailable` / `clipboard-unavailable`。缺任一项都失败关闭：既没有 `writeText` 回退（它无法携带
 * 延迟表示），也不新增 `document.execCommand("copy")` 回退。
 */
export function buildNativePluginPageCopyTextExecutor(
  input: BuildNativePluginPageCopyTextExecutorInput,
): NativePluginPageCopyTextExecutor | undefined {
  if (!input.instance.scopedPlatformIntents?.includes("copy-text"))
    return undefined;
  const { authorize } = input;
  if (!authorize) return undefined;
  const clipboard =
    input.clipboard === null
      ? undefined
      : (input.clipboard ?? resolveNavigatorDeferredClipboard());
  if (!clipboard || typeof clipboard.write !== "function") return undefined;
  const authorizeOnce = async (): Promise<boolean> => {
    try {
      return (await authorize()) === true;
    } catch {
      return false;
    }
  };
  return {
    authorize: authorizeOnce,
    // 同步开始写入：返回 promise 之前必须已经调用 `write`，否则写入不在用户激活的任务里。
    run({
      isCurrent,
      text,
      trusted,
    }): Promise<PluginScopedPlatformIntentResult> {
      if (!trusted || !isCurrent()) return Promise.resolve(gestureMissing);
      // 通道已按共享上限校验过；这里再复核一次，避免把不合格文本交给平台。
      if (
        text.length === 0 ||
        text.length > PLUGIN_SCOPED_PLATFORM_CLIPBOARD_MAX_CHARS
      ) {
        return Promise.resolve(notGranted);
      }
      let intentRejected = false;
      // 表示 promise：字节只在「仍授权且仍是当前项」时交出。确认条显示后撤权或换代时这里拒绝，
      // 平台因此拿不到任何表示，剪贴板保持不变。
      const representation = (async (): Promise<Blob> => {
        const authorized = await authorizeOnce();
        if (!authorized || !isCurrent()) {
          intentRejected = true;
          throw new CopyTextIntentRejected();
        }
        return new Blob([text], { type: "text/plain" });
      })();
      // 平台可能先于表示结算就拒绝写入：始终挂一个处理者，避免留下未处理的拒绝。
      void representation.catch(() => undefined);
      let written: Promise<void>;
      try {
        written = Promise.resolve(
          clipboard.write({ "text/plain": representation }),
        );
      } catch {
        return Promise.resolve(writeFailed);
      }
      return written.then(
        () => completed,
        () => (intentRejected ? notGranted : writeFailed),
      );
    },
  };
}
