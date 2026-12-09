import { getFileImageMediaType, type FileCodeViewerSource } from "@/lib/codeViewer.js";
import type { CodeViewerWorkspaceScope } from "@/lib/codeViewerWorkspaceScope.js";
import { decodeFilePathUriEscapes, isAbsoluteFilePath, joinFilePath } from "@/lib/path.js";

export interface ReadImageFileScope extends CodeViewerWorkspaceScope {
  workspacePath: string;
  workingDirectory?: string;
}

function isHostFilePath(path: string): boolean {
  // 自动预览不能把 URL、设备路径、网络共享或需 shell 展开的路径变成后台读取。
  return (
    Boolean(path) &&
    !(/^(?:[a-z][\w+.-]*:|~(?:[/\\]|$)|[/\\]{2}|\\)/i.test(path) && !/^[a-z]:[/\\]/i.test(path)) &&
    !path.includes("\0")
  );
}

export function resolveReadImageFileSource(
  rawPath: string,
  title: string,
  scope: ReadImageFileScope,
  callDirectory?: string,
): FileCodeViewerSource | undefined {
  const { workingDirectory, ...workspace } = scope;
  const decoded = decodeFilePathUriEscapes(rawPath);
  if (!isHostFilePath(decoded) || !getFileImageMediaType(decoded)) return undefined;
  const cwd = callDirectory ?? workingDirectory;
  const path = isAbsoluteFilePath(decoded)
    ? decoded
    : cwd && isAbsoluteFilePath(cwd) && isHostFilePath(cwd)
      ? joinFilePath(cwd, decoded)
      : undefined;
  // 侧栏也会做一次 URI 解码；含歧义的二次编码不自动读取，以免两处指向不同文件。
  if (!path || decodeFilePathUriEscapes(path) !== path) return undefined;
  return { type: "file", title, path, ...workspace };
}
