import { ChevronDown } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { WorkspaceNativePluginSections } from "@/native-plugin-sections/WorkspaceNativePluginSections.js";
import type { WorkspaceTabState } from "@/store/tabStore.js";

export const TID_PROJECT_CATALOG_MEMBER_MENU = "project-catalog-member-menu";
export const TID_PROJECT_CATALOG_MEMBER_MENU_OPEN = "project-catalog-member-menu-open";
export const TID_PROJECT_CATALOG_MEMBER_MENU_SECTIONS = "project-catalog-member-menu-sections";
export const TID_PROJECT_CATALOG_MEMBER_SECTIONS = "project-catalog-member-sections";

/**
 * 目录行的宿主自有菜单（见 `docs/specs/project-catalog-plugin-menu.md`）。
 *
 * 只在**本端已打开标签的本地成员**上挂载：调用方只在同一身份键标签存在时渲染这里，
 * 因此挂载菜单本身不发 `listSections`，也不会唤醒还没运行的 agent。
 * 条目顺序、分隔、i18n 与焦点都由宿主决定，插件只提供 `project.menu` 贡献的标题与内容。
 *
 * 生命周期：展开时按成员冻结目标（`memberId` + 该标签的工作区）打开区块；收起、行卸载、
 * 目录读取失败与对话框关闭都随卸载关闭实例。展开后焦点交给区块，收起后焦点回到触发器。
 */
export function ProjectCatalogMemberMenu({
  memberId,
  sectionTab,
  disabled = false,
  onOpen,
}: {
  memberId: string;
  sectionTab: WorkspaceTabState;
  disabled?: boolean;
  onOpen(): void;
}) {
  const { intl } = useZCodeIntl();
  const msg = (id: string) => intl.formatMessage({ id });
  const [expanded, setExpanded] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const sectionsRef = useRef<HTMLDivElement>(null);
  // 展开动作把焦点交给区块：菜单关闭时不再把焦点还给触发器。
  const focusingSections = useRef(false);

  return (
    <div className="mt-1 min-w-0 space-y-2">
      <div className="flex min-w-0 justify-end">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              ref={triggerRef}
              aria-label={msg("projectCatalog.menu")}
              data-testid={TID_PROJECT_CATALOG_MEMBER_MENU}
              disabled={disabled}
              size="icon-sm"
              title={msg("projectCatalog.menu")}
              variant="ghost"
            >
              <ChevronDown />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            onCloseAutoFocus={(event) => {
              if (!focusingSections.current) return;
              focusingSections.current = false;
              event.preventDefault();
              sectionsRef.current?.focus();
            }}
          >
            <DropdownMenuItem
              data-testid={TID_PROJECT_CATALOG_MEMBER_MENU_OPEN}
              disabled={disabled}
              onSelect={() => {
                onOpen();
              }}
            >
              {msg("projectCatalog.menuOpen")}
            </DropdownMenuItem>
            <DropdownMenuItem
              aria-expanded={expanded}
              data-testid={TID_PROJECT_CATALOG_MEMBER_MENU_SECTIONS}
              onSelect={() => {
                if (expanded) {
                  setExpanded(false);
                  triggerRef.current?.focus();
                  return;
                }
                focusingSections.current = true;
                setExpanded(true);
              }}
            >
              {msg("projectCatalog.menuPlugins")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {expanded && (
        <div
          ref={sectionsRef}
          aria-label={msg("projectCatalog.menuPlugins")}
          className="min-w-0 outline-none"
          data-testid={TID_PROJECT_CATALOG_MEMBER_SECTIONS}
          tabIndex={-1}
        >
          <ProjectCatalogMemberSections memberId={memberId} sectionTab={sectionTab} />
        </div>
      )}
    </div>
  );
}

/**
 * 成员作用域的 `project.menu` 区块：目标是同一身份键标签的工作区 + 冻结的 `memberId`。
 * 贡献标题与内容仍由既有列举/打开返回，宿主不解释也不改写。
 */
export function ProjectCatalogMemberSections({
  memberId,
  sectionTab,
}: {
  memberId: string;
  sectionTab: WorkspaceTabState;
}) {
  return (
    <WorkspaceNativePluginSections
      memberId={memberId}
      slot="project.menu"
      workspacePath={sectionTab.workspacePath}
      workspaceIdentity={sectionTab.workspaceIdentity}
      workspaceRemoteSessionId={sectionTab.remoteSessionId}
    />
  );
}