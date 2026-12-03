import { useState } from "react";
import { createRoot } from "react-dom/client";
import type { IServiceAccessor } from "@picode/services";
import type { ZCodeNativePluginGuiTarget } from "@picode/shared";
import { ModelConfigSelect } from "@/ModelConfigSelect.js";
import { ServiceProvider } from "@/hooks/useServices.js";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import { encodeCustomModelValue } from "@/lib/picodeCustomModelValue.js";
import {
  PluginGuiDirectoryProvider,
  useOptionalPluginGuiDirectory,
  type PluginGuiContribution,
  type PluginGuiOpenSurfaceRequest,
} from "@/native-plugin-gui/index.js";
import { useComposerModelMenuItems } from "@/v4/composer/useComposerModelMenuItems.js";

const workspacePath = "/model-menu-fixture";
const pluginId = "model-tools@fixture";
const slot = "session.composer.modelMenu";
const action = (
  id: string,
  title: string,
  scope: "workspace" | "session",
): PluginGuiContribution => ({
  pluginId,
  contributionId: id,
  surfaceId: id,
  container: "action",
  renderer: "native",
  actionIds: [`run-${id}`],
  hasBackend: true,
  slot,
  scope,
  title,
});
const entries = [
  action("workspace", "Run workspace action", "workspace"),
  action("session", "Run session action", "session"),
  action("select", "Select Model B", "workspace"),
  action("invalid", "Request unavailable model", "workspace"),
  action("delayed", "Select Model B later", "workspace"),
  { ...action("open", "Open model tools", "workspace"), targetSurfaceId: "model-tools" },
  {
    ...action("model-tools", "Model tools", "workspace"),
    slot: "app.dialog",
    container: "panel",
  },
] satisfies PluginGuiContribution[];
const calls: ZCodeNativePluginGuiTarget[] = [];
const opens: PluginGuiOpenSurfaceRequest[] = [];
let finishSelection: (() => void) | undefined;
let finishRefresh: (() => void) | undefined;
let holdRefresh = false;
Object.assign(window, {
  modelMenuFixture: {
    calls,
    opens,
    finishSelection: () => finishSelection?.(),
    finishRefresh: () => finishRefresh?.(),
  },
});
const services = {
  nativePluginGuiService: {
    async request(operation: ZCodeNativePluginGuiTarget) {
      if (operation.kind === "listContributions") {
        if (holdRefresh) {
          holdRefresh = false;
          await new Promise<void>((resolve) => {
            finishRefresh = resolve;
          });
        }
        return { status: "contributions", contributions: entries };
      }
      if (operation.kind === "call") {
        calls.push(operation);
        if (operation.method === "run-delayed") {
          await new Promise<void>((resolve) => {
            finishSelection = resolve;
          });
        }
        const modelId =
          operation.method === "run-invalid"
            ? "missing"
            : ["run-select", "run-delayed"].includes(operation.method)
              ? "lab/b"
              : undefined;
        return {
          status: "called",
          outcome: "ok",
          commandId: operation.commandId,
          ...(modelId ? { data: { kind: "selectModel", providerId: "fixture", modelId } } : {}),
        };
      }
    },
  },
} as unknown as IServiceAccessor;

const modelGroups = [
  {
    key: "models",
    label: "Models",
    items: [
      { key: "a", value: encodeCustomModelValue("fixture", "lab/a"), name: "Built-in Model A" },
      { key: "b", value: encodeCustomModelValue("fixture", "lab/b"), name: "Built-in Model B" },
    ],
  },
];
const isItemLocked = () => false;

function Picker({ sessionId, workspaceKey }: { sessionId: string | null; workspaceKey: string }) {
  const directory = useOptionalPluginGuiDirectory();
  const [value, setValue] = useState(modelGroups[0]!.items[0]!.value);
  const { items, selectModel } = useComposerModelMenuItems({
    workspaceKey,
    sessionId,
    modelGroups,
    isItemLocked,
    selectedValue: value,
    enabled: true,
    onSelectModel: setValue,
  });
  return (
    <>
      <ModelConfigSelect
        additionalMenuItems={items}
        isItemLocked={isItemLocked}
        lockReasonMessage=""
        modelGroups={modelGroups}
        normalizedValue={value}
        onValueChange={selectModel}
        showManageModelsAction={false}
        showProviderLevel={false}
        triggerLabel="Choose model"
      />
      <button
        onClick={() => {
          holdRefresh = true;
          void directory?.refreshContributions();
        }}
      >
        Refresh plugin directory
      </button>
      <output data-testid="model-menu-directory">{directory?.loading ? "loading" : "ready"}</output>
    </>
  );
}

function Fixture() {
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [workspaceKey, setWorkspaceKey] = useState(workspacePath);
  return (
    <ServiceProvider services={services}>
      <PluginGuiDirectoryProvider
        activeSessionId="other-active-session"
        onOpenSurface={(request) => opens.push(request)}
        workspace={{ workspacePath }}
      >
        <Picker sessionId={sessionId} workspaceKey={workspaceKey} />
        <button
          onClick={() =>
            setSessionId((previous) => (previous === null ? "composer-session" : null))
          }
        >
          Toggle session
        </button>
        <button onClick={() => setWorkspaceKey("other-workspace")}>Switch workspace</button>
      </PluginGuiDirectoryProvider>
    </ServiceProvider>
  );
}

createRoot(document.getElementById("root")!).render(
  <ZCodeIntlProvider initialLocale="en-US">
    <Fixture />
  </ZCodeIntlProvider>,
);
