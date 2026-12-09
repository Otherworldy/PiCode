import { ImageOffIcon } from "lucide-react";
import { useEffect, useState, type RefObject } from "react";
import type { ReadImageBinding } from "./readImageContext.js";

type Queue = NonNullable<ReadImageBinding["queue"]>;

interface ThumbnailResult {
  queue: Queue;
  path: string;
  toolId: string;
  src: string | null;
}

export function ReadChipThumbnail({
  button,
  queue,
  path,
  toolId,
}: {
  button: RefObject<HTMLButtonElement | null>;
  queue: Queue;
  path: string;
  toolId: string;
}) {
  const [result, setResult] = useState<ThumbnailResult | null>(null);
  useEffect(() => {
    const target = button.current;
    if (!target || typeof IntersectionObserver === "undefined") return;
    let unsubscribe: (() => void) | undefined;
    let disposed = false;
    let settled = false;
    const observer = new IntersectionObserver((entries) => {
      const entry = entries.at(-1);
      if (disposed || settled || !entry) return;
      if (
        !entry.isIntersecting ||
        entry.intersectionRect.width <= 0 ||
        entry.intersectionRect.height <= 0
      ) {
        unsubscribe?.();
        unsubscribe = undefined;
        return;
      }
      if (unsubscribe) return;
      unsubscribe = queue.subscribe(path, (src) => {
        if (disposed) return;
        settled = true;
        observer.disconnect();
        setResult({ queue, path, toolId, src });
      });
    });
    observer.observe(target);
    return () => {
      disposed = true;
      observer.disconnect();
      unsubscribe?.();
    };
  }, [button, queue, path, toolId]);

  // 切换 Host 时 React effect 的清理可能晚于下一帧渲染；旧图不能在新工作区短暂出现。
  const src =
    result?.queue === queue && result.path === path && result.toolId === toolId
      ? result.src
      : undefined;
  const size = "h-10 w-14 shrink-0";
  // 移除文件名后，首帧必须给观察目标留出尺寸，否则空按钮永远不会进入可见区。
  if (!src) {
    return (
      <span className={size + " inline-flex items-center justify-center"} aria-hidden="true">
        {src === null ? <ImageOffIcon data-read-image-unavailable="" className="size-4" /> : null}
      </span>
    );
  }
  return (
    <img
      data-read-image-thumbnail=""
      className={size + " rounded object-contain"}
      alt=""
      width={56}
      height={40}
      src={src}
    />
  );
}
