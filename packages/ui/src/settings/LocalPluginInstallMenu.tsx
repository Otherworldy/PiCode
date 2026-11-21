import { useState } from "react";
import { ChevronDown, FileArchive, FolderInput, FolderOpen, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.js";
import { useOptionalPlatform } from "@/hooks/usePlatform.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";

/**
 * 已安装页的「从本地安装」入口：ZIP 文件或插件目录两种选择。
 * 只有 Desktop 能把原生文件框解析成 Host 可访问的绝对路径（canSelectFilePath），
 * 远端 Desktop、独立 Web 和手机因此没有这个入口。
 * 选择框取消（返回 null）不提交任何请求，库存保持原状；安装失败由库存错误态展示。
 */
export function LocalPluginInstallMenu({
  disabled,
  onInstall,
}: {
  disabled: boolean;
  onInstall: (path: string) => Promise<boolean>;
}) {
  const { intl } = useZCodeIntl();
  const platform = useOptionalPlatform();
  const [picking, setPicking] = useState(false);
  if (!platform?.canSelectFilePath) return null;
  const busy = disabled || picking;
  const pick = async (kind: "file" | "directory") => {
    if (busy) return;
    setPicking(true);
    try {
      const path = kind === "file" ? await platform.selectFile() : await platform.selectDirectory();
      // 取消：不提交、不改动现有安装。
      if (!path) return;
      await onInstall(path);
    } catch {
      // 原生对话框异常只影响本次选择；安装失败的错误由 store 的错误态回传。
    } finally {
      setPicking(false);
    }
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-testid="picode-plugin-install-local"
          disabled={busy}
          aria-label={intl.formatMessage({ id: "settings.plugins.picode.installLocal" })}
        >
          {picking ? (
            <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <FolderInput aria-hidden="true" />
          )}
          {intl.formatMessage({ id: "settings.plugins.picode.installLocal" })}
          <ChevronDown className="size-3.5" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" data-testid="picode-plugin-install-local-menu">
        <DropdownMenuItem
          data-testid="picode-plugin-install-local-file"
          disabled={busy}
          onSelect={() => void pick("file")}
        >
          <FileArchive className="size-4" aria-hidden="true" />
          {intl.formatMessage({ id: "settings.plugins.picode.installLocalFile" })}
        </DropdownMenuItem>
        <DropdownMenuItem
          data-testid="picode-plugin-install-local-directory"
          disabled={busy}
          onSelect={() => void pick("directory")}
        >
          <FolderOpen className="size-4" aria-hidden="true" />
          {intl.formatMessage({ id: "settings.plugins.picode.installLocalDirectory" })}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
