import { useId, useState } from "react";
import { Button } from "@/components/ui/button.js";
import { Checkbox } from "@/components/ui/checkbox.js";
import { Input } from "@/components/ui/input.js";
import { Label } from "@/components/ui/label.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import type { NativePluginUiNode } from "../contract.js";
import { resolveBindableString } from "../domain/binding.js";
import {
  normalizeFormValues,
  readInitialFormDraft,
  setFormDraftValue,
} from "../domain/formValues.js";
import { isTrustedGesture } from "../domain/gesture.js";
import { blockedActionMessageId } from "./NativePluginUiButton.js";
import type { NativePluginUiRuntime } from "./nativePluginUiRuntime.js";

type FormNode = Extract<NativePluginUiNode, { type: "form" }>;

/**
 * 表单草稿只存在于当前客户端，提交时按声明字段归一后交给宿主的显式调用回调。
 * 在途期间禁用全部字段与提交，避免同一表单被提交两次。
 */
export function NativePluginUiForm({
  node,
  runtime,
}: {
  node: FormNode;
  runtime: NativePluginUiRuntime;
}) {
  const { intl, locale } = useZCodeIntl();
  const [draft, setDraft] = useState(() => readInitialFormDraft(node.fields));
  const idPrefix = useId();
  const availability = runtime.resolve(node.submitAction);
  const blockedMessageId = blockedActionMessageId(availability);
  return (
    <form
      className="flex min-w-0 flex-col gap-2"
      data-testid="native-plugin-ui-form"
      onSubmit={(event) => event.preventDefault()}
    >
      {node.fields.map((field) => {
        const fieldId = `${idPrefix}-${field.id}`;
        const fieldTitle = resolveBindableString(field.title, {}, locale);
        const fieldPlaceholder = field.placeholder
          ? resolveBindableString(field.placeholder, {}, locale)
          : undefined;
        if (field.type === "boolean") {
          return (
            <div className="flex min-w-0 items-center gap-2" key={field.id}>
              <Checkbox
                checked={draft[field.id] === true}
                disabled={!availability.available}
                id={fieldId}
                onCheckedChange={(checked) => {
                  setDraft((current) => setFormDraftValue(current, field.id, checked === true));
                }}
              />
              <Label className="text-ui-base font-medium text-foreground-subtle" htmlFor={fieldId}>
                {fieldTitle}
              </Label>
            </div>
          );
        }
        const raw = draft[field.id];
        return (
          <div className="flex min-w-0 flex-col gap-1" key={field.id}>
            <Label className="text-ui-base font-medium text-foreground-subtle" htmlFor={fieldId}>
              {fieldTitle}
            </Label>
            <Input
              disabled={!availability.available}
              id={fieldId}
              // 数字字段不用原生 number 控件：避免本地化解析与步进器差异，仍保留数字键盘。
              inputMode={field.type === "number" ? "decimal" : undefined}
              onChange={(event) => {
                const value = event.currentTarget.value;
                setDraft((current) => setFormDraftValue(current, field.id, value));
              }}
              placeholder={fieldPlaceholder}
              size="lg"
              type="text"
              value={typeof raw === "string" ? raw : ""}
            />
          </div>
        );
      })}
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Button
          disabled={!availability.available}
          onClick={(event) => {
            event.preventDefault();
            // 脚本触发的表单提交也可能收到浏览器生成的可信 submit。用按钮的原生点击证明手势。
            if (!availability.available || !isTrustedGesture(event)) return;
            runtime.invoke(node.submitAction, {
              input: normalizeFormValues(node.fields, draft),
              trusted: true,
            });
          }}
          size="lg"
          type="submit"
        >
          {node.submitTitle
            ? resolveBindableString(node.submitTitle, {}, locale)
            : intl.formatMessage({ id: "pluginUi.native.submit" })}
        </Button>
        {blockedMessageId ? (
          <span
            className="text-ui-xs text-foreground-subtlest"
            data-testid="native-plugin-ui-form-blocked"
          >
            {intl.formatMessage({ id: blockedMessageId })}
          </span>
        ) : null}
      </div>
    </form>
  );
}
