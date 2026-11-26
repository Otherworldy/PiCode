import type { Event } from "@picode/rpc";
import type {
  ZCodeNativePluginGuiEvent,
  ZCodeNativePluginGuiResult,
  ZCodeNativePluginGuiTarget,
} from "@picode/shared";

export interface NativePluginGuiEventPacket {
  sequence: number;
  workspaceKey: string;
  event: ZCodeNativePluginGuiEvent;
}

export interface INativePluginGuiService {
  request(target: ZCodeNativePluginGuiTarget): Promise<ZCodeNativePluginGuiResult>;
  onGuiEvent?(workspaceKey: string): Event<NativePluginGuiEventPacket>;
}
