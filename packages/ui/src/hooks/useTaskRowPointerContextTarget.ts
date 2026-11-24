import { useCallback, useMemo, useRef } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import {
  readTaskRowPointerContextTarget,
  type TaskRowPointerContextTarget,
} from "@/lib/taskRowPointerContextTarget.js";

/**
 * 列表级右键菜单的触屏长按目标。
 *
 * Radix `ContextMenuTrigger` 在 `pointerdown`（非鼠标）起 700ms 定时器，超时直接
 * `onOpenChange(true)`，不派发 `contextmenu`，所以行上的 `onContextMenu` 收不到目标。
 * 这里只在按下时记录命中的行（不打开菜单、不发请求），等 Radix 真正打开时取用一次。
 */
export function useTaskRowPointerContextTarget() {
  const pointerTargetRef = useRef<TaskRowPointerContextTarget | null>(null);

  const clearPointerContextTarget = useCallback(() => {
    pointerTargetRef.current = null;
  }, []);

  const takePointerContextTarget = useCallback(() => {
    const target = pointerTargetRef.current;
    pointerTargetRef.current = null;
    return target;
  }, []);

  const pointerTargetHandlers = useMemo(
    () => ({
      onPointerDown: (event: ReactPointerEvent<HTMLElement>) => {
        pointerTargetRef.current = readTaskRowPointerContextTarget(event.pointerType, event.target);
      },
      // 与 Radix 清长按定时器的条件一致：移动/抬起/取消都丢弃落点。
      onPointerMove: clearPointerContextTarget,
      onPointerUp: clearPointerContextTarget,
      onPointerCancel: clearPointerContextTarget,
    }),
    [clearPointerContextTarget],
  );

  return { pointerTargetHandlers, takePointerContextTarget, clearPointerContextTarget };
}
