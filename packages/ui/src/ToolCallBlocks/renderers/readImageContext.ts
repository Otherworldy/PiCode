import { createContext } from "react";
import type { ReadImageFileScope } from "./readImageFileSource.js";
import type { createReadImageQueue } from "./readImageLoader.js";

export interface ReadImageBinding {
  scope: ReadImageFileScope;
  /** 关闭自动取图时仍保留 scope，供文件名打开原预览。 */
  queue?: ReturnType<typeof createReadImageQueue>;
}

// 公开分享、审批及静态回放没有来源 Host 文件能力。
export const ReadImageContext = createContext<ReadImageBinding | null>(null);
