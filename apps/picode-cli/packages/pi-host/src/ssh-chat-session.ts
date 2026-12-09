import { buildRemoteWorkspaceIdentity, parseRemoteWorkspaceIdentity } from "@picode/shared";
import { SshChatAttachments } from "./ssh-chat-attachments.js";
import { createSshChatRemoteFiles } from "./ssh-chat-remote-files.js";
import { readProcessSshRemoteSpec } from "./ssh-remote.js";

export function boundSshWorkspace(cwd: string) {
  const spec = readProcessSshRemoteSpec(cwd);
  return (
    spec && {
      spec,
      identity: buildRemoteWorkspaceIdentity(spec.remotePath, {
        kind: "ssh",
        host: spec.host,
        port: spec.port,
        username: spec.username,
      }),
    }
  );
}

export function createSessionSshChatAttachments(root: string, identity: string, sessionId: string) {
  const target = parseRemoteWorkspaceIdentity(identity);
  if (target?.kind !== "ssh") return undefined;
  const bound = boundSshWorkspace(target.workspacePath);
  if (bound?.identity !== identity) return undefined;
  return new SshChatAttachments(root, identity, sessionId, createSshChatRemoteFiles(bound.spec));
}
