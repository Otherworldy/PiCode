import { useState } from "react";
import type { ZCodePluginInfo, ZCodePluginScope } from "@picode/shared";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { PluginConfigControls } from "./PluginConfigControls.js";
import { buildPluginConfigPatch, type PluginOptionDraftValue } from "./pluginConfigPatch.js";

export function PluginConfigSection({
  plugin,
  operationId,
  scope,
  onSave,
  requireTrustedSave = false,
}: {
  plugin: ZCodePluginInfo;
  operationId: string | null;
  /** 当前设置视图的配置层：User 默认值或该工作区的覆盖；清除入口与来源徽标按它判断。 */
  scope: ZCodePluginScope;
  onSave: (patch: ReturnType<typeof buildPluginConfigPatch>) => Promise<boolean>;
  requireTrustedSave?: boolean;
}) {
  const { intl } = useZCodeIntl();
  const [drafts, setDrafts] = useState<Record<string, PluginOptionDraftValue | undefined>>({});
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [controlsVersion, setControlsVersion] = useState(0);
  const disabled = saving || operationId !== null;
  const patch = buildPluginConfigPatch(plugin, drafts);
  const hasChanges = Object.keys(patch.options).length > 0 || patch.clearOptionKeys.length > 0;

  async function save() {
    if (disabled || !hasChanges) return;
    setFailed(false);
    setSaving(true);
    try {
      if (await onSave(patch)) {
        setDrafts({});
        setControlsVersion((version) => version + 1);
      } else {
        setFailed(true);
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <PluginConfigControls
        key={controlsVersion}
        plugin={plugin}
        scope={scope}
        disabled={disabled}
        hasChanges={hasChanges}
        getValue={(item, key, option) => {
          const draft = drafts[key];
          if (option.sensitive) return draft ?? "";
          return (
            draft ??
            item.configuredOptions?.[key] ??
            option.default ??
            (option.type === "boolean" ? false : "")
          );
        }}
        onSetDraft={(_, key, value) => setDrafts((current) => ({ ...current, [key]: value }))}
        isOptionClearPending={(_, key) => drafts[key] === null}
        onClearOption={(_, key, clear) =>
          setDrafts((current) => ({ ...current, [key]: clear ? null : undefined }))
        }
        onSave={(_, trusted) => {
          if (!requireTrustedSave || trusted) void save();
        }}
      />
      {failed ? (
        <p
          role="alert"
          data-testid="plugin-store-config-error"
          className="text-ui-sm text-destructive"
        >
          {intl.formatMessage({ id: "settings.plugins.config.saveFailed" })}
        </p>
      ) : null}
    </>
  );
}
