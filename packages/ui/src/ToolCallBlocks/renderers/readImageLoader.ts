import type { IFileService } from "@picode/services";
import { getFileImageMediaType } from "@/lib/codeViewer.js";

export async function readImageDataUrl(
  fileService: Pick<IFileService, "readMediaPreview">,
  path: string,
) {
  const preview = await fileService.readMediaPreview({ path });
  if (preview.mediaType !== getFileImageMediaType(path) || !preview.dataBase64) {
    throw new Error("Invalid Read image preview");
  }
  const url = "data:" + preview.mediaType + ";base64," + preview.dataBase64;
  const image = new Image();
  image.src = url;
  await image.decode();
  return url;
}

type Listener = (src: string | null) => void;
interface ImageRequest {
  started: boolean;
  listeners: Set<Listener>;
}

/** 每个绑定的 pane 仅持有等待/在途请求；没有跨挂载的图片缓存。 */
export function createReadImageQueue(read: (path: string) => Promise<string>) {
  const jobs = new Map<string, ImageRequest>();
  let active = 0;

  async function run(path: string, job: ImageRequest) {
    let src: string | null = null;
    try {
      src = await read(path);
    } catch {
      // 读取失败只通知展示层，不能改变工具状态或手动预览目标。
    }
    jobs.delete(path);
    active--;
    for (const notify of job.listeners) notify(src);
    pump();
  }

  function pump() {
    for (const [path, job] of jobs) {
      if (active >= 2) break;
      if (job.started) continue;
      job.started = true;
      active++;
      void run(path, job);
    }
  }

  return {
    subscribe(path: string, notify: Listener) {
      const job = jobs.get(path) ?? { started: false, listeners: new Set<Listener>() };
      jobs.set(path, job);
      job.listeners.add(notify);
      pump();
      return () => {
        job.listeners.delete(notify);
        if (!job.started && !job.listeners.size && jobs.get(path) === job) jobs.delete(path);
      };
    },
  };
}
