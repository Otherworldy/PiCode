import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import type { PluginUiCollapsibleVariant } from "@picode/plugin-sdk";
import { readSafeLocalStorage, writeSafeLocalStorage } from "@/lib/browserEnvironment.js";
import { cn } from "@/components/lib/utils.js";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible.js";

/**
 * 原生插件可折叠容器原语：
 * - `section`：对齐状态胶囊分区头（可点击折叠/展开，标题行与宿主 StatusSectionHeader 同高度）。
 * - `composerDrawer`：对齐输入框上方圆角贴合抽屉（收起一行，展开显示完整列表）。
 */
export function NativePluginUiCollapsible({
  body,
  defaultOpen,
  header,
  storageKey,
  variant = "section",
}: {
  variant?: PluginUiCollapsibleVariant;
  defaultOpen?: boolean;
  storageKey?: string;
  header: ReactNode;
  body: ReactNode;
}) {
  const [open, setOpen] = useState(() => {
    const stored = storageKey ? readSafeLocalStorage(storageKey) : null;
    return stored === "true" ? true : stored === "false" ? false : (defaultOpen ?? variant === "section");
  });

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (storageKey) writeSafeLocalStorage(storageKey, String(nextOpen));
  };

  if (variant === "composerDrawer") {
    return (
      <Collapsible
        open={open}
        onOpenChange={handleOpenChange}
        data-plugin-ui-collapsible="composerDrawer"
        data-open={open ? "true" : "false"}
        // `--color-surface` 在浅/深色主题里仅约 3% 不透明度，会透出下方消息流导致叠字；
        // 使用非透明底色令牌叠加高强度毛玻璃，确保抽屉在浅/深色下都清晰遮挡背后内容。
        className="relative z-0 -mb-7 w-full overflow-hidden rounded-t-2xl border border-border bg-background-win-alt/90 p-1 pb-7 backdrop-blur-xl"
      >
        <CollapsibleTrigger
          type="button"
          className="flex w-full cursor-pointer items-center gap-2 rounded-xl px-1.5 py-1 pr-1 text-left transition-colors hover:bg-hover/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-input-border-focused"
        >
          <ChevronRightIcon
            className={cn(
              "size-4 shrink-0 text-foreground-subtlest transition-transform duration-300 ease-in-out motion-reduce:transition-none",
              open && "rotate-90",
            )}
          />
          <div className="flex min-w-0 flex-1 items-center gap-2">{header}</div>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div className="max-h-52 space-y-0.5 overflow-y-auto pt-0.5">{body}</div>
        </CollapsibleContent>
      </Collapsible>
    );
  }

  return (
    <Collapsible
      open={open}
      onOpenChange={handleOpenChange}
      data-plugin-ui-collapsible="section"
      data-open={open ? "true" : "false"}
      className="flex min-w-0 flex-col"
    >
      <CollapsibleTrigger
        type="button"
        className="group mb-0.5 flex h-8 w-full min-w-0 cursor-pointer items-center gap-1 rounded-lg px-2 text-left transition-colors hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-input-border-focused"
      >
        <div className="flex min-w-0 flex-1 items-center justify-between gap-2">{header}</div>
        <ChevronDownIcon
          className={cn(
            "size-3.5 shrink-0 text-foreground-subtlest transition-transform duration-150",
            !open && "-rotate-90",
          )}
        />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="max-h-80 overflow-y-auto">{body}</div>
      </CollapsibleContent>
    </Collapsible>
  );
}
