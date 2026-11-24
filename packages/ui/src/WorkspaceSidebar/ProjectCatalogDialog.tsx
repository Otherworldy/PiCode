import { useLayoutEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Pencil, Trash2 } from "lucide-react";
import type { IProjectCatalogActionsService, ProjectCatalogSnapshot } from "@picode/services";
import { resolveWorkspaceKey } from "@picode/shared";
import { Button } from "@/components/ui/button.js";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog.js";
import { Input } from "@/components/ui/input.js";
import { useConfirmDialog } from "@/hooks/useConfirmDialog.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { WorkspaceNativePluginSections } from "@/native-plugin-sections/WorkspaceNativePluginSections.js";
import type { WorkspaceTabState } from "@/store/tabStore.js";
import { ProjectCatalogMemberMenu } from "./ProjectCatalogMemberMenu.js";
import { planProjectCatalogMemberOpen } from "./projectCatalogOpen.js";

export function ProjectCatalogDialog({
  actions,
  snapshot,
  readFailed,
  tabs,
  activateTab,
  openLocal,
  refresh,
  close,
  restoreFocus,
}: {
  actions: IProjectCatalogActionsService;
  snapshot?: ProjectCatalogSnapshot;
  readFailed: boolean;
  tabs: WorkspaceTabState[];
  activateTab(tabId: string): void;
  openLocal?: (path: string) => Promise<void>;
  refresh(): void;
  close(): void;
  restoreFocus(): void;
}) {
  const { intl } = useZCodeIntl();
  const msg = (id: string) => intl.formatMessage({ id });
  const confirm = useConfirmDialog();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [rename, setRename] = useState<{ id: string; value: string }>();
  const operation = useRef<{ cancelled: boolean } | undefined>(undefined);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const focusHeading = () => headingRef.current?.focus();
  useLayoutEffect(
    () => () => {
      if (operation.current) operation.current.cancelled = true;
      operation.current = undefined;
    },
    [actions],
  );

  async function run(action: (ticket: { cancelled: boolean }) => Promise<void>) {
    if (operation.current || readFailed) return;
    const ticket = { cancelled: false };
    operation.current = ticket;
    setPending(true);
    setError(undefined);
    try {
      await action(ticket);
    } catch (cause) {
      if (ticket.cancelled) return;
      const conflict =
        cause instanceof Error &&
        "code" in cause &&
        (cause.code === "revision-conflict" || cause.code === "member-not-found");
      setError(msg(conflict ? "projectCatalog.conflict" : "projectCatalog.failure"));
      refresh();
    } finally {
      if (operation.current === ticket) {
        operation.current = undefined;
        setPending(false);
      }
    }
  }

  // 「打开/聚焦」：宿主用既有算法执行，命中本端标签就激活，未命中时只开本地成员。
  const openMember = (memberId: string) =>
    run(async (ticket) => {
      const target = await actions.resolveOpenTarget(memberId);
      if (ticket.cancelled) return;
      const plan = planProjectCatalogMemberOpen({ target, tabs });
      if (plan.kind === "activateTab") activateTab(plan.tabId);
      else if (plan.kind === "openLocal" && openLocal) await openLocal(plan.workspacePath);
      else return;
      if (!ticket.cancelled) close();
    });

  const tabByKey = new Map(tabs.map((tab) => [resolveWorkspaceKey(tab), tab]));
  const memberKeys = new Set(snapshot?.members.map((member) => member.workspaceKey));
  const available = !snapshot
    ? []
    : tabs.filter(
        (tab) =>
          !memberKeys.has(resolveWorkspaceKey(tab)) &&
          (!(tab.workspaceIdentity || tab.remoteTarget) || tab.remoteSessionId),
      );

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent
        aria-describedby={undefined}
        className="sm:max-w-lg"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          restoreFocus();
        }}
      >
        <DialogHeader>
          <DialogTitle ref={headingRef} tabIndex={-1}>
            {msg("projectCatalog.title")}
          </DialogTitle>
        </DialogHeader>
        {readFailed ? (
          <div className="flex items-center justify-between gap-2">
            <p role="alert" className="text-ui-caption text-destructive">
              {msg("projectCatalog.readFailed")}
            </p>
            <Button variant="secondary" size="sm" onClick={refresh}>
              {msg("common.retry")}
            </Button>
          </div>
        ) : !snapshot ? (
          <p role="status">{msg("common.loading")}</p>
        ) : null}
        {error && (
          <p role="alert" className="text-ui-caption text-destructive">
            {error}
          </p>
        )}
        <fieldset disabled={readFailed} className="min-w-0 max-h-[65dvh] overflow-y-auto">
          {snapshot?.members.length === 0 && (
            <p className="text-ui-caption text-muted-foreground">{msg("projectCatalog.empty")}</p>
          )}
          <ul className="divide-y divide-border" data-testid="project-catalog-members">
            {snapshot?.members.map((member, index) => {
              const label = member.alias ?? member.workspacePath;
              const canOpen =
                tabByKey.has(member.workspaceKey) ||
                (member.kind === "local" && Boolean(openLocal));
              // 读取失败时旧快照只用于展示目录。有效行从同身份键的标签取区块目标。
              const sectionTab =
                !readFailed && member.kind === "local"
                  ? tabByKey.get(member.workspaceKey)
                  : undefined;
              return (
                <li key={member.id} className="py-2">
                  <div className="flex min-w-0 flex-wrap items-center justify-between gap-1">
                    <span className="min-w-0 flex-1 basis-24 truncate" title={member.workspacePath}>
                      {label}
                    </span>
                    <div className="flex items-center gap-0.5">
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={pending || !canOpen}
                        title={!canOpen ? msg("projectCatalog.openUnavailable") : undefined}
                        onClick={() => void openMember(member.id)}
                      >
                        {msg("common.open")}
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={msg("workspaceSidebar.rename")}
                        aria-expanded={rename?.id === member.id}
                        title={msg("workspaceSidebar.rename")}
                        disabled={pending}
                        onClick={() => setRename({ id: member.id, value: member.alias ?? "" })}
                      >
                        <Pencil />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={msg("projectCatalog.up")}
                        title={msg("projectCatalog.up")}
                        disabled={pending || index === 0}
                        onClick={() =>
                          void run(async () => {
                            await actions.reorderMember({
                              memberId: member.id,
                              toIndex: index - 1,
                              expectedRevision: snapshot.revision,
                            });
                          })
                        }
                      >
                        <ArrowUp />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={msg("projectCatalog.down")}
                        title={msg("projectCatalog.down")}
                        disabled={pending || index === snapshot.members.length - 1}
                        onClick={() =>
                          void run(async () => {
                            await actions.reorderMember({
                              memberId: member.id,
                              toIndex: index + 1,
                              expectedRevision: snapshot.revision,
                            });
                          })
                        }
                      >
                        <ArrowDown />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={msg("projectCatalog.remove")}
                        title={msg("projectCatalog.remove")}
                        disabled={pending}
                        onClick={() =>
                          void run(async (ticket) => {
                            if (
                              !(await confirm({
                                title: msg("projectCatalog.remove"),
                                description: msg("projectCatalog.removeDescription"),
                                confirmLabel: msg("projectCatalog.remove"),
                              })) ||
                              ticket.cancelled
                            )
                              return;
                            await actions.removeMember({ memberId: member.id });
                            if (!ticket.cancelled) focusHeading();
                          })
                        }
                      >
                        <Trash2 />
                      </Button>
                    </div>
                  </div>
                  {sectionTab && (
                    <ProjectCatalogMemberMenu
                      disabled={pending}
                      memberId={member.id}
                      onOpen={() => void openMember(member.id)}
                      sectionTab={sectionTab}
                    />
                  )}
                  {rename?.id === member.id && (
                    <form
                      className="mt-2 flex gap-2"
                      onSubmit={(event) => {
                        event.preventDefault();
                        void run(async (ticket) => {
                          await actions.setMemberAlias({
                            memberId: member.id,
                            alias: rename.value,
                          });
                          if (!ticket.cancelled) {
                            setRename(undefined);
                            focusHeading();
                          }
                        });
                      }}
                    >
                      <Input
                        autoFocus
                        aria-label={msg("projectCatalog.alias")}
                        value={rename.value}
                        disabled={pending}
                        maxLength={512}
                        onChange={(event) =>
                          setRename({ id: member.id, value: event.target.value })
                        }
                      />
                      <Button type="submit" disabled={pending}>
                        {msg("common.save")}
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        disabled={pending}
                        onClick={() => {
                          setRename(undefined);
                          focusHeading();
                        }}
                      >
                        {msg("common.cancel")}
                      </Button>
                    </form>
                  )}
                  {sectionTab && (
                    <WorkspaceNativePluginSections
                      slot="project.row"
                      workspacePath={sectionTab.workspacePath}
                      workspaceIdentity={sectionTab.workspaceIdentity}
                      workspaceRemoteSessionId={sectionTab.remoteSessionId}
                    />
                  )}
                </li>
              );
            })}
          </ul>
          {available.length > 0 && (
            <ul className="mt-3 border-t border-border" aria-label={msg("projectCatalog.add")}>
              {available.map((tab) => (
                <li key={tab.id} className="flex min-w-0 items-center justify-between gap-2 py-2">
                  <span className="truncate" title={tab.workspacePath}>
                    {tab.displayName || tab.label || tab.workspacePath}
                  </span>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={pending}
                    aria-label={`${msg("projectCatalog.add")}: ${tab.displayName || tab.label || tab.workspacePath}`}
                    onClick={() =>
                      void run(async () => {
                        await actions.registerMember({
                          kind: tab.workspaceIdentity ? "remote" : "local",
                          workspacePath: tab.workspacePath,
                          workspaceIdentity: tab.workspaceIdentity,
                        });
                      })
                    }
                  >
                    {msg("projectCatalog.add")}
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </fieldset>
      </DialogContent>
    </Dialog>
  );
}
