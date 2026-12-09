import {
  zcodeProtocolMethods,
  zcodeRuntimeCapabilitiesSchema,
  type ZCodeWorkspaceRef,
} from "@picode/shared";
import {
  SSH_CHAT_TRANSFER_TIMEOUT_MS,
  sshChatResultSchema,
  type SshChatRequest,
} from "@picode/shared/picode-protocol-v4";
import type { IZCodeAgentService } from "./picodeAgent.js";
import type { ZCodeProtocolClient } from "./picodeProtocolClient.js";

type Client = Pick<ZCodeProtocolClient, "request">;
// 不挂在 Agent 公共 RPC 上：只有窗口 Host 的桌面 SSH 端口可以委托读取所选文件。
export const sshChatAttachmentClients = new WeakMap<
  IZCodeAgentService,
  (target: ZCodeWorkspaceRef) => Promise<Client>
>();
const negotiated = new WeakMap<Client, Promise<void>>();
export const SSH_CHAT_REQUEST_TIMEOUT_MS = SSH_CHAT_TRANSFER_TIMEOUT_MS + 60_000;

export async function requestSshChatAttachment(client: Client, request: SshChatRequest) {
  let ready = negotiated.get(client);
  if (!ready) {
    ready = client
      .request(zcodeProtocolMethods.runtimeCapabilities, {}, zcodeRuntimeCapabilitiesSchema)
      .then((caps) => {
        if (caps.sshChatAttachments !== 1) throw new Error("fault.attachment.sshChatUnsupported");
      })
      .catch((cause: unknown) => {
        negotiated.delete(client);
        throw new Error("fault.attachment.sshChatUnsupported", { cause });
      });
    negotiated.set(client, ready);
  }
  await ready;
  // SCP 有独立的十分钟硬截止；不要让普通 RPC 的短超时先宣布失败。
  return client.request(zcodeProtocolMethods.sshChatAttachment, request, sshChatResultSchema, {
    timeoutMs: SSH_CHAT_REQUEST_TIMEOUT_MS,
  });
}
