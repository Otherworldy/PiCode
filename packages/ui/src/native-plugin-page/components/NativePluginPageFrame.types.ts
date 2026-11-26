import type {
  NativePluginPageBinding,
  NativePluginPageCopyTextExecutor,
  NativePluginPageFrameSourceFactory,
  NativePluginPageGuiBridgeConfig,
  NativePluginPageHostSettingsService,
  NativePluginPageRejectionCode,
  NativePluginPageSelectFileExecutor,
} from "../contract.js";
import type { NativePluginPageWorkspaceFileOpen } from "./useNativePluginPageWorkspaceFileOpen.js";

export interface NativePluginPageFrameProps {
  /** 宿主签发的绑定与来源工厂；调用方需保持引用稳定。 */
  binding: NativePluginPageBinding;
  createFrameSource: NativePluginPageFrameSourceFactory;
  channelToken?: string;
  title: string;
  settingsService?: NativePluginPageHostSettingsService | null;
  guiBridge?: NativePluginPageGuiBridgeConfig | null;
  appOrigin?: string;
  allowedSchemes?: readonly string[];
  allowedPreviewOrigin?: string;
  onReady?: (instanceId: string) => void;
  onResize?: (height: number) => void;
  onClose?: (reason: string | undefined) => void;
  onRejected?: (code: NativePluginPageRejectionCode) => void;
  selectFile?: NativePluginPageSelectFileExecutor | undefined;
  copyText?: NativePluginPageCopyTextExecutor | undefined;
  openWorkspaceFile?: NativePluginPageWorkspaceFileOpen | undefined;
}
