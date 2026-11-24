import { parsePluginUiView, type PluginUiNode } from "@picode/plugin-sdk";
import type { IServiceAccessor } from "@picode/services";
import {
  zcodeNativePluginPageTargetSchema,
  type PluginHostPreferencesSnapshot,
  type ZCodeNativePluginPageControlResult,
  type ZCodeNativePluginPageTarget,
  type ZCodeNativePluginWorkspaceSectionSlot,
} from "@picode/shared";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import {
  sectionActionReceiptFeedback,
  type SectionActionReceiptMessageId,
} from "@/native-plugin-sections/receipt.js";
import { sectionRenewalRequired } from "@/native-plugin-sections/renewal.js";
import {
  installedPluginSections,
  sectionListTarget,
  sectionOpenTarget,
} from "@/native-plugin-sections/sectionTargets.js";
import { NativePluginUiView, type NativePluginUiInvokeHandler } from "@/native-plugin-ui/index.js";

type Service = NonNullable<IServiceAccessor["nativePluginPageService"]>;
type Workspace = ZCodeNativePluginPageTarget["workspace"];
type Section = Extract<
  ZCodeNativePluginPageControlResult,
  { status: "listedSections" }
>["sections"][number];
type Opened = Extract<ZCodeNativePluginPageControlResult, { status: "openedSection" }>["instance"];

type SectionTarget =
  | { pluginId: string; slot?: never; installedPluginId?: never }
  | {
      slot: Exclude<ZCodeNativePluginWorkspaceSectionSlot, "plugins.detail">;
      pluginId?: never;
      installedPluginId?: never;
    }
  | { slot: "plugins.detail"; pluginId?: never; installedPluginId: string };

export function NativePluginSections({
  service,
  workspace,
  pluginId,
  slot,
  installedPluginId,
  sessionId,
  memberId,
  onRefresh,
}: {
  service: Service;
  workspace: Workspace;
  /** 被查看的已安装插件：只在 `plugins.detail` 上给出，列举与打开都按它隔离。 */
  installedPluginId?: string | undefined;
  /** 选中会话：只由实际挂载 `session.row` 的那一行给出，打开时冻结进实例。 */
  sessionId?: string | undefined;
  /** 选中项目成员：只由实际挂载 `project.menu` 的那一行给出，打开时冻结进实例。 */
  memberId?: string | undefined;
  /**
   * 回执未确认（`stale`/`unknown`）时请列表所有者重读一次本工作区。
   * 只有知道该列表归属的挂载点才提供；缺省时只展示提示文案。
   */
  onRefresh?: (() => void) | undefined;
} & SectionTarget) {
  const { intl } = useZCodeIntl();
  const [sections, setSections] = useState<Section[]>([]);
  const [expanded, setExpanded] = useState<string>();
  useEffect(() => {
    let active = true;
    const target = sectionListTarget({ installedPluginId, pluginId, slot, workspace });
    if (!target) {
      setSections([]);
      return;
    }
    void service
      .control(target)
      .then((response) => {
        if (active && response.status === "listedSections") {
          setSections(installedPluginSections(response.sections, installedPluginId));
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [installedPluginId, pluginId, service, slot, workspace]);

  if (sections.length === 0) return null;
  return (
    <div className={slot ? "max-h-[40%] shrink-0 space-y-2 overflow-auto px-3 pb-3" : "space-y-2"}>
      {sections.map((section) => {
        const key = JSON.stringify([section.pluginId, section.contributionId]);
        return (
          <section
            key={key}
            className="min-w-0 space-y-2"
            data-testid={
              slot ? "native-plugin-workspace-section" : "native-plugin-settings-section"
            }
          >
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-expanded={expanded === key}
              className="h-auto min-h-8 max-w-full whitespace-normal text-start [overflow-wrap:anywhere]"
              onClick={() => setExpanded((id) => (id === key ? undefined : key))}
            >
              {section.title}
            </Button>
            {expanded === key && (
              <OpenedSection
                section={section}
                service={service}
                workspace={workspace}
                slot={slot}
                installedPluginId={installedPluginId}
                sessionId={sessionId}
                memberId={memberId}
                onRefresh={onRefresh}
                retryLabel={intl.formatMessage({ id: "pluginUi.retry" })}
                unavailable={intl.formatMessage({ id: "nativePluginPage.openFailed" })}
              />
            )}
          </section>
        );
      })}
    </div>
  );
}

function OpenedSection({
  section,
  service,
  workspace,
  slot,
  installedPluginId,
  sessionId,
  memberId,
  onRefresh,
  unavailable,
  retryLabel,
}: {
  section: Section;
  retryLabel: string;
  service: Service;
  workspace: Workspace;
  slot: ZCodeNativePluginWorkspaceSectionSlot | undefined;
  installedPluginId: string | undefined;
  sessionId: string | undefined;
  memberId: string | undefined;
  onRefresh: (() => void) | undefined;
  unavailable: string;
}) {
  const { intl } = useZCodeIntl();
  const [opened, setOpened] = useState<Opened>();
  const [failed, setFailed] = useState(false);
  const [snapshot, setSnapshot] = useState<PluginHostPreferencesSnapshot>();
  // 有界回执提示：只保存固定文案键，不保存回执里的会话数据或次数。
  const [receiptMessageId, setReceiptMessageId] = useState<SectionActionReceiptMessageId>();
  // 额度用尽只按实例记录：旧实例的迟到回执不会把重开后的新实例判成只读。
  const [renewalReceipt, setRenewalReceipt] = useState<string>();
  const [reopening, setReopening] = useState(false);
  // 显式重开要等旧实例摘除后再打开，否则宿主会返回同一个额度用尽的实例。
  const [attempt, setAttempt] = useState(0);
  // 关闭同一个实例只发一次：显式重开的 close 与卸载清理共用这份记录。
  const closedInstance = useRef<string | undefined>(undefined);
  const closeInstance = async (instanceId: string) => {
    if (closedInstance.current === instanceId) return;
    closedInstance.current = instanceId;
    await service.control({ kind: "close", instanceId, workspace }).catch(() => {});
  };
  useEffect(() => {
    let active = true;
    let close: (() => void) | undefined;
    // 展开实例的副作用从事件后的任务开始，Strict Mode 的同步探测不会发送两次 open。
    queueMicrotask(() => {
      if (!active) return;
      // 会话与项目成员目标只随本次打开送出：动作帧与输入仍不含目标，实例在打开时冻结。
      void service
        .control(
          sectionOpenTarget({
            contributionId: section.contributionId,
            pluginId: section.pluginId,
            installedPluginId,
            sessionId,
            memberId,
            slot,
            workspace,
          }),
        )
        .then((response) => {
          if (response.status !== "openedSection") throw new Error("Section unavailable");
          const { instance } = response;
          const { instanceId } = instance;
          const release = () => void closeInstance(instanceId);
          if (!active) {
            release();
            return;
          }
          close = release;
          setOpened(instance);
          if (!instance.settingsEvents || !service.onHostSettings || !service.requestSettings)
            return;
          const send = service.requestSettings.bind(service);
          const subscription = service.onHostSettings(instanceId)((event) => {
            if (!active || closedInstance.current === instanceId) return;
            if (event.status === "closed") {
              setSnapshot(undefined);
              setFailed(true);
              close?.();
              return;
            }
            setSnapshot(event.payload);
            void send({ action: "ack", instanceId, sequence: event.sequence }).catch(() => {
              if (active) setSnapshot(undefined);
            });
          });
          close = () => {
            subscription.dispose();
            release();
          };
          if (closedInstance.current === instanceId) {
            subscription.dispose();
            return;
          }
          return send({ action: "subscribe", instanceId });
        })
        .catch(() => {
          if (active) setFailed(true);
        });
    });
    return () => {
      active = false;
      close?.();
    };
  }, [attempt, installedPluginId, memberId, section, service, sessionId, slot, workspace]);

  /**
   * 显式重开：先按现有 close 路由摘除旧实例并等它完成，再打开得到新实例 ID。
   * 不自动重试——只有用户点这一次才续期，旧实例的命令在新实例上不会执行。
   */
  const renew = async () => {
    if (!opened || reopening) return;
    setReopening(true);
    await closeInstance(opened.instanceId);
    setReopening(false);
    setOpened(undefined);
    setRenewalReceipt(undefined);
    setSnapshot(undefined);
    setFailed(false);
    setAttempt((value) => value + 1);
  };

  const view = opened && parsePluginUiView(opened.view, opened.actionIds);
  if (failed || (opened && !view)) return <p role="status">{unavailable}</p>;
  if (!view || !opened) return null;
  return (
    <OpenedSectionBody
      allowedActions={opened.allowedActions}
      onInvoke={async ({ actionId, input }) => {
        const target = zcodeNativePluginPageTargetSchema.safeParse({
          kind: "invokeSection",
          instanceId: opened.instanceId,
          workspace,
          actionId,
          commandId: Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
            byte.toString(16).padStart(2, "0"),
          ).join(""),
          input,
        });
        if (!target.success) return { status: "rejected" };
        const result = await service.control(target.data);
        if (result.status !== "sectionAction") return { status: "rejected" };
        // 回执只对发起它的实例生效：这里记的是本次调用的实例 ID。
        if (result.renewRequired) setRenewalReceipt(opened.instanceId);
        // 未确认的回执只换成一条固定提示并按既有列表所有者路径重读一次，不重试动作。
        const feedback = sectionActionReceiptFeedback(result.receipt);
        if (feedback) {
          setReceiptMessageId(feedback.messageId ?? undefined);
          if (feedback.refresh) onRefresh?.();
        }
        return { status: result.outcome };
      }}
      onRenew={() => void renew()}
      receiptMessage={receiptMessageId ? intl.formatMessage({ id: receiptMessageId }) : undefined}
      renewalRequired={sectionRenewalRequired({
        instanceId: opened.instanceId,
        receiptInstanceId: renewalReceipt,
        renewRequired: opened.renewRequired,
      })}
      renewing={reopening}
      retryLabel={retryLabel}
      {...(snapshot ? { snapshot } : {})}
      view={view}
    />
  );
}

/**
 * 已打开区块的展示部分。续期态由打开快照或本实例回执决定：用尽额度的实例动作全部不可触发，
 * 只留一个由现有 i18n 文案标注的显式重新加载，客户端不自己重试也不再发旧命令。
 */
export function OpenedSectionBody({
  allowedActions,
  onInvoke,
  onRenew,
  receiptMessage,
  renewalRequired,
  renewing,
  retryLabel,
  snapshot,
  view,
}: {
  allowedActions: readonly string[];
  onInvoke: NativePluginUiInvokeHandler;
  onRenew: () => void;
  /** 本实例最近一次未确认回执的有界提示；`undefined` 表示不提示。 */
  receiptMessage?: string | undefined;
  renewalRequired: boolean;
  renewing: boolean;
  retryLabel: string;
  snapshot?: PluginHostPreferencesSnapshot | undefined;
  view: PluginUiNode;
}) {
  return (
    <div className="space-y-3">
      {/* 动作保留可见文案与不可用原因，但用尽额度后一律不可触发。 */}
      <NativePluginUiView
        allowedActions={renewalRequired ? [] : allowedActions}
        onInvoke={onInvoke}
        view={view}
      />
      {/* 未确认的写只播报固定文案：渲染器不猜领域结果，也不提供重试。 */}
      {receiptMessage ? (
        <p
          className="text-ui-sm text-foreground-subtle"
          data-testid="native-plugin-section-receipt"
          role="status"
        >
          {receiptMessage}
        </p>
      ) : null}
      {renewalRequired ? (
        <Button disabled={renewing} onClick={onRenew} size="sm" type="button" variant="outline">
          {retryLabel}
        </Button>
      ) : null}
      {snapshot && <SettingsPreferenceValues values={snapshot.values} />}
    </div>
  );
}

function SettingsPreferenceValues({ values }: { values: PluginHostPreferencesSnapshot["values"] }) {
  const { intl } = useZCodeIntl();
  const labels = {
    "appearance.theme": "settings.themeMode",
    "appearance.locale": "settings.locale",
    "notifications.task.enabled": "nativePluginSettings.taskNotifications",
    "notifications.task.soundEnabled": "nativePluginSettings.taskNotificationSound",
  } as const;
  return (
    <dl
      className="grid grid-cols-2 gap-x-2 gap-y-1 text-ui-sm"
      data-testid="native-plugin-settings-host-preferences"
    >
      {Object.entries(labels).map(([key, label]) => {
        const value = values[key as keyof typeof values];
        const display =
          typeof value === "boolean"
            ? intl.formatMessage({
                id: value ? "nativePluginSettings.on" : "nativePluginSettings.off",
              })
            : intl.formatMessage({
                id:
                  key === "appearance.theme"
                    ? `settings.themeMode.${value}`
                    : value === "system"
                      ? "sidebar.settings.systemDefault"
                      : `sidebar.settings.locale.${value}`,
              });
        return (
          <div className="contents" key={key}>
            <dt>{intl.formatMessage({ id: label })}</dt>
            <dd>{display}</dd>
          </div>
        );
      })}
    </dl>
  );
}
