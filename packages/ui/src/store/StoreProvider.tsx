/**
 * StoreProvider —— 初始化 Zustand store 并通过 React Context 提供
 *
 * 在应用根部挂载，连接 broadcastService 实现跨窗口状态同步。
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useStore } from "zustand";
import type { IBroadcastService } from "@picode/services";
import { useOptionalServices } from "@/hooks/useServices.js";
import { createZCodeStore, type ZCodeStore, type ZCodeState } from "./index.js";
import {
  createHostSharedPreferencesPersister,
  createSwitchableBroadcastService,
} from "./storeServiceBinding.js";

// 导出 Context 供测试直接注入已构造的 store 实例（如跨窗口广播抑制用例）。
const StoreContext = createContext<ZCodeStore | null>(null);

export function StoreProvider({
  broadcastService,
  initialIsRestoringOAuthSession = false,
  children,
}: {
  broadcastService: IBroadcastService;
  initialIsRestoringOAuthSession?: boolean;
  children: ReactNode;
}) {
  const services = useOptionalServices();
  const settingService = services?.settingService;

  // 配对手机重连会换掉整个 accessor，但 store 实例必须唯一：
  // 提交路径与广播订阅都绑定到「当前附件」，而不是首次渲染时的那一个。
  const settingServiceRef = useRef(settingService);
  useEffect(() => {
    settingServiceRef.current = settingService;
  }, [settingService]);

  const switchableBroadcast = useMemo(
    () => createSwitchableBroadcastService(broadcastService),
    // 代理只创建一次；换代通过 setCurrent 切换目标。
    [],
  );
  useEffect(() => {
    switchableBroadcast.setCurrent(broadcastService);
  }, [broadcastService, switchableBroadcast]);
  useEffect(() => () => switchableBroadcast.dispose(), [switchableBroadcast]);

  // 主题与任务通知偏好由 Host 设置服务唯一持有：这里只提供「类型化补丁 → 既有 update」的
  // 唯一提交路径。没有设置服务时（独立窗口/夹具）保持本地行为，不伪装成已同步。
  const persistHostSharedPreferences = useMemo(
    () => createHostSharedPreferencesPersister(() => settingServiceRef.current),
    [],
  );

  // 只在首次渲染时创建 store，避免 HMR 重复订阅
  const storeRef = useRef<ZCodeStore | null>(null);
  if (!storeRef.current) {
    storeRef.current = createZCodeStore(switchableBroadcast.service, {
      initialIsRestoringOAuthSession,
      persistHostSharedPreferences,
    });
  }

  return <StoreContext.Provider value={storeRef.current}>{children}</StoreContext.Provider>;
}

/**
 * 消费 Zustand store 的 hook
 *
 * 用法：
 *   const theme = useZCodeStore(s => s.theme);
 *   const setTheme = useZCodeStore(s => s.setTheme);
 */
export function useZCodeStore<T>(selector: (state: ZCodeState) => T): T {
  const store = useContext(StoreContext);
  if (!store) {
    throw new Error("useZCodeStore 必须在 StoreProvider 内使用");
  }
  return useStore(store, selector);
}

/**
 * 带默认值的容错版 useZCodeStore（store 耦合剥离配套）。
 *
 * 使用场景：宿主组件（PermissionDialog / 各 markdown 弹窗等）负责从 store 取
 * theme / codePreviewSettings，再通过 props 注入纯展示组件。这些宿主在单测里常被
 * 无 Provider 直接 renderToStaticMarkup，此时返回 defaultValue 而不是抛错，
 * 与「展示组件不触 store」的约束保持一致；真实应用 Root 必挂 StoreProvider，走真实值。
 *
 * 注意：selector 返回值与 defaultValue 都必须引用稳定，否则会造成无限重渲染。
 */
export function useZCodeStoreWithDefault<T>(
  selector: (state: ZCodeState) => T,
  defaultValue: T,
): T {
  const store = useContext(StoreContext);
  const subscribe = useCallback(
    (onStoreChange: () => void) => (store ? store.subscribe(onStoreChange) : () => {}),
    [store],
  );
  const getSnapshot = () => (store ? selector(store.getState()) : defaultValue);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
