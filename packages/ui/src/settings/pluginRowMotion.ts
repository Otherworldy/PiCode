import { useCallback, useEffect, useMemo, useRef, useState } from "react";

const FLASH_MS = 1600;
// 行 id 之间需要一个不可能出现在插件名里的分隔符；用运行时构造避免源码里出现 NUL 字节。
const ID_SEPARATOR = String.fromCharCode(0);

/** 记录需要短暂高亮的条目 id，到点自动移除；同一 id 再次标会重置计时。 */
function useRowFlash(durationMs: number) {
  const [ids, setIds] = useState<ReadonlySet<string>>(() => new Set<string>());
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  useEffect(
    () => () => {
      for (const timer of timers.current.values()) clearTimeout(timer);
      timers.current.clear();
    },
    [],
  );
  const mark = useCallback(
    (...next: string[]) => {
      if (next.length === 0) return;
      setIds((current) => new Set([...current, ...next]));
      for (const id of next) {
        const existing = timers.current.get(id);
        if (existing) clearTimeout(existing);
        timers.current.set(
          id,
          setTimeout(() => {
            timers.current.delete(id);
            setIds((current) => {
              if (!current.has(id)) return current;
              const rest = new Set(current);
              rest.delete(id);
              return rest;
            });
          }, durationMs),
        );
      }
    },
    [durationMs],
  );
  return [ids, mark] as const;
}

/** 手动标记刚完成的条目（例如更新成功），供行高亮动画使用。 */
export function usePluginRowFlash(durationMs: number = FLASH_MS) {
  return useRowFlash(durationMs);
}

/**
 * 对比上一轮 id，把新出现的条目交给入场高亮；首轮只记录基线，首屏不闪。
 * - `key` 变化表示换了宿主 / 作用域，整份列表都算「新」，此时只重置基线不闪。
 * - 一次新增超过 4 条视为批量变化（切换目标、刷新目录），也不逐行闪。
 */
export function useJustAddedIds(
  ids: readonly string[],
  { key = "", durationMs = FLASH_MS }: { key?: string; durationMs?: number } = {},
) {
  const signature = ids.join(ID_SEPARATOR);
  const [flashed, mark] = useRowFlash(durationMs);
  const previous = useRef<ReadonlySet<string> | null>(null);
  const previousKey = useRef(key);
  const current = useMemo(
    () => new Set(signature ? signature.split(ID_SEPARATOR) : []),
    [signature],
  );
  useEffect(() => {
    const before = previousKey.current === key ? previous.current : null;
    previousKey.current = key;
    previous.current = current;
    // 首轮、以及列表从空变有（首次加载完成）都不算「刚装好」，否则整屏都会闪。
    if (!before || before.size === 0) return;
    const added = [...current].filter((id) => !before.has(id));
    if (added.length === 0 || added.length > 4) return;
    mark(...added);
  }, [current, key, mark]);
  return flashed;
}

/** 从「进行中」回到「已完成」时给一次高亮，用于没有行列表可对比的卡片。 */
export function useCompletionFlash(running: boolean, done: boolean, durationMs: number = FLASH_MS) {
  const [flash, setFlash] = useState(false);
  const wasRunning = useRef(false);
  useEffect(() => {
    if (running) {
      wasRunning.current = true;
      return;
    }
    if (!wasRunning.current || !done) return;
    wasRunning.current = false;
    setFlash(true);
    const timer = setTimeout(() => setFlash(false), durationMs);
    return () => clearTimeout(timer);
  }, [done, durationMs, running]);
  return flash;
}
