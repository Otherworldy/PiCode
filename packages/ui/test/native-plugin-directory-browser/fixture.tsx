import type { INativePluginGuiService, IServiceAccessor } from "@picode/services";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { ServiceProvider } from "@/hooks/useServices.js";
import {
  PluginGuiDirectoryProvider,
  useOptionalPluginGuiDirectory,
} from "@/native-plugin-gui/index.js";

type DirectoryResult = Extract<Awaited<ReturnType<INativePluginGuiService["request"]>>, {
  status: "contributions";
}>;

const pending: Array<{
  workspaceKey: string;
  connection: number;
  resolve(result: DirectoryResult): void;
}> = [];

const calls: string[] = [];
const services = [1, 2].map((connection) => ({
  nativePluginGuiService: {
    request(target) {
      if (target.kind === "call") {
        calls.push(target.commandId);
        return Promise.resolve({ status: "called", outcome: "ok", commandId: target.commandId });
      }
      return new Promise((resolve) => {
        pending.push({
          workspaceKey: target.workspace.workspaceIdentity ?? target.workspace.workspacePath,
          connection,
          resolve,
        });
      });
    },
  } satisfies INativePluginGuiService,
} as IServiceAccessor));

Object.assign(window, {
  directoryFixture: {
    calls,
    hasPending: (workspaceKey: string, connection: number) => pending.some(
      (request) => request.workspaceKey === workspaceKey && request.connection === connection,
    ),
    resolve(workspaceKey: string, connection: number, result: DirectoryResult) {
      const index = pending.findIndex(
        (request) => request.workspaceKey === workspaceKey && request.connection === connection,
      );
      if (index < 0) throw new Error(`No pending directory request for ${workspaceKey}`);
      pending.splice(index, 1)[0]!.resolve(result);
    },
  },
});

function DirectoryContents() {
  const directory = useOptionalPluginGuiDirectory();
  return (
    <>
      <output data-testid="state">
        {directory?.loading ? "loading" : directory?.loadFailed ? "failed" : "ready"}
      </output>
      <output data-testid="contributions">
        {directory?.contributions.map((item) => item.title).join(", ")}
      </output>
      <button onClick={() => void directory?.refreshContributions()}>Refresh</button>
      <button onClick={() => void directory?.call({ pluginId: "sample", method: "menuAction" })}>
        Run menu action
      </button>
    </>
  );
}

function Fixture() {
  const [workspaceIdentity, setWorkspaceIdentity] = useState("project-a");
  const [connection, setConnection] = useState(0);
  const [mountVersion, setMountVersion] = useState(0);
  return (
    <ServiceProvider services={services[connection]!}>
      <button onClick={() => setWorkspaceIdentity("project-b")}>Switch project</button>
      <button onClick={() => setConnection(1)}>Reconnect</button>
      <button onClick={() => setMountVersion((version) => version + 1)}>Reopen directory</button>
      <PluginGuiDirectoryProvider
        key={mountVersion}
        workspace={{ workspacePath: "/shared-path", workspaceIdentity }}
      >
        <DirectoryContents />
      </PluginGuiDirectoryProvider>
    </ServiceProvider>
  );
}

createRoot(document.getElementById("root")!).render(<Fixture />);
