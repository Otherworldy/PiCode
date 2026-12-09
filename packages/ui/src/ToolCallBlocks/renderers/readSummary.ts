import { resolveFileDisplayDescriptor, FOLDER_FILE_ICON_SRC } from "@/lib/fileDisplay.js";
import { getFileImageMediaType, type FileCodeViewerSource } from "@/lib/codeViewer.js";
import { decodeFilePathUriEscapes, getPathLeaf, joinFilePath } from "@/lib/path.js";
import type { TaskChatToolCall } from "@/lib/taskChatMessageTypes.js";
import { resolveReadImageFileSource, type ReadImageFileScope } from "./readImageFileSource.js";

export type ReadSummary = {
  path: string;
  fileName: string;
  filePath: string | null;
  fileIconSrc: string;
  isImageFile: boolean;
  entryType: "file" | "directory";
  imageSource?: FileCodeViewerSource;
};

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readStringField(
  value: Record<string, unknown>,
  keys: readonly string[],
): string | undefined {
  for (const key of keys) {
    const candidate = value[key];
    if (typeof candidate === "string" && candidate.trim().length > 0) {
      return candidate.trim();
    }
  }

  return undefined;
}

function extractTaggedValue(text: string, tagName: string): string | undefined {
  const matched = text.match(new RegExp(`<${tagName}>([\\s\\S]*?)<\\/${tagName}>`, "i"));
  const value = matched?.[1]?.trim();
  return value ? value : undefined;
}

function normalizeReadEntryType(value: string | undefined): "file" | "directory" {
  const normalized = value?.trim().toLowerCase();
  if (normalized === "dir" || normalized === "directory" || normalized === "folder") {
    return "directory";
  }

  return "file";
}

function readReadMetadataFromRaw(raw: unknown): {
  path?: string;
  entryType: "file" | "directory";
} {
  if (!isPlainRecord(raw)) {
    return { entryType: "file" };
  }

  const rawInput = isPlainRecord(raw.rawInput) ? raw.rawInput : null;
  const directPath = rawInput
    ? readStringField(rawInput, ["filePath", "file_path", "path", "filename"])
    : undefined;
  const directType = rawInput
    ? readStringField(rawInput, ["type", "fileType", "entryType"])
    : undefined;

  const rawOutput = isPlainRecord(raw.rawOutput) ? raw.rawOutput : null;
  const outputText = rawOutput
    ? readStringField(rawOutput, ["output", "text", "content"])
    : undefined;
  const taggedOutputPath = outputText ? extractTaggedValue(outputText, "path") : undefined;
  const taggedOutputType = outputText ? extractTaggedValue(outputText, "type") : undefined;
  if (taggedOutputPath) {
    return {
      path: taggedOutputPath ?? directPath,
      entryType: normalizeReadEntryType(taggedOutputType),
    };
  }

  const contentItems = Array.isArray(raw.content) ? raw.content : [];
  for (const item of contentItems) {
    if (!isPlainRecord(item)) {
      continue;
    }

    const nestedContent = isPlainRecord(item.content) ? item.content : null;
    const text =
      (nestedContent && readStringField(nestedContent, ["text"])) ??
      readStringField(item, ["text"]);
    const taggedPath = text ? extractTaggedValue(text, "path") : undefined;
    const taggedType = text ? extractTaggedValue(text, "type") : undefined;
    if (taggedPath) {
      return {
        path: taggedPath ?? directPath,
        entryType: normalizeReadEntryType(taggedType),
      };
    }
  }

  if (directPath) {
    // 有些模型只在 rawInput 里给 filePath，但会在 rawOutput/content 里补充目录类型。
    // 之前这里一旦先读到 rawInput.filePath 就会提前返回成 file，导致目录卡片图标错误。
    // 现在改成“类型优先看显式输出，路径再回退 rawInput”，只在确实没有输出标签时才用 input 兜底。
    return {
      path: directPath,
      entryType: normalizeReadEntryType(directType),
    };
  }

  return { entryType: "file" };
}

function readReadMetadataFromValue(value: unknown): {
  path?: string;
  entryType: "file" | "directory";
} {
  if (!isPlainRecord(value)) {
    return { entryType: "file" };
  }

  return {
    path: readStringField(value, ["filePath", "file_path", "path", "filename"]),
    entryType: normalizeReadEntryType(readStringField(value, ["type", "fileType", "entryType"])),
  };
}

function createReadSummary(
  path: string,
  options: {
    fileName?: string;
    entryType?: "file" | "directory";
  } = {},
): ReadSummary {
  const entryType = options.entryType ?? "file";
  const descriptor = resolveFileDisplayDescriptor(path);
  const isImageFile =
    entryType === "file" && Boolean(getFileImageMediaType(decodeFilePathUriEscapes(path)));
  const fileName = options.fileName ?? descriptor.fileName;
  return {
    path,
    // 有些 Read 把完整路径也放在 name。图片摘要只展示末段，预览仍使用原路径。
    fileName: isImageFile ? getPathLeaf(fileName) : fileName,
    filePath: isImageFile ? null : descriptor.filePath,
    isImageFile,
    fileIconSrc: entryType === "directory" ? FOLDER_FILE_ICON_SRC : descriptor.fileIconSrc,
    entryType,
  };
}

export function buildReadSummary(
  toolCall: TaskChatToolCall,
  scope?: ReadImageFileScope,
): ReadSummary | null {
  // 自动读取只接受结构化输入；输出标签仍可显示，但不能授权读取另一个文件。
  function summarize(
    path: string,
    options: Parameters<typeof createReadSummary>[1],
    inputPath?: string,
    cwd?: string,
  ) {
    const summary = createReadSummary(path, options);
    // 目录也可能以 .png 结尾；明确的目录结果不能套用图片展示或读取规则。
    if (summary.isImageFile && readReadMetadataFromRaw(toolCall.raw).entryType === "directory") {
      return createReadSummary(path, { ...options, entryType: "directory" });
    }
    if (
      scope &&
      inputPath &&
      summary.isImageFile &&
      toolCall.status === "completed" &&
      !(isPlainRecord(toolCall.raw) && toolCall.raw.inputPreviewComplete === false)
    ) {
      const imageSource = resolveReadImageFileSource(inputPath, summary.fileName, scope, cwd);
      if (imageSource) summary.imageSource = imageSource;
    }
    return summary;
  }
  const input = toolCall.input;
  if (isPlainRecord(input) && Array.isArray(input.parsed_cmd)) {
    const cwd =
      typeof input.cwd === "string" && input.cwd.trim().length > 0 ? input.cwd.trim() : null;

    for (const item of input.parsed_cmd) {
      if (!isPlainRecord(item) || item.type !== "read") {
        continue;
      }

      const relativePath =
        typeof item.path === "string" && item.path.trim().length > 0 ? item.path.trim() : undefined;
      const fileName =
        typeof item.name === "string" && item.name.trim().length > 0
          ? item.name.trim()
          : relativePath
            ? (relativePath.split("/").filter(Boolean).pop() ?? relativePath)
            : undefined;

      if (!relativePath && !fileName) {
        continue;
      }

      const absolutePath =
        relativePath && cwd
          ? joinFilePath(cwd, relativePath)
          : (relativePath ?? fileName ?? "read");

      // read 卡片之前只兼容 parsed_cmd 结构。
      // 其他模型常把路径放在 rawInput/filePath 或 rawOutput 的 <path> 标签里，
      // 导致 UI 只能退回 kind/title。这里保留结构化优先，再补原始输出兜底。
      return summarize(
        absolutePath,
        { fileName, entryType: "file" },
        relativePath,
        cwd ?? undefined,
      );
    }
  }

  const directInputMetadata = readReadMetadataFromValue(input);
  if (directInputMetadata.path) {
    // 一些 provider 的 read/update 事件直接把文件路径放在 input.file_path，
    // 不会补 parsed_cmd，也不一定把相同字段镜像到 raw.rawInput.filePath。
    // 之前 summary 构建会直接漏掉这类 read 卡片，导致 primary/secondary 都退回标题。
    return summarize(
      directInputMetadata.path,
      { entryType: directInputMetadata.entryType },
      directInputMetadata.path,
      isPlainRecord(input) ? readStringField(input, ["cwd"]) : undefined,
    );
  }

  const rawMetadata = readReadMetadataFromRaw(toolCall.raw);
  const rawInput = isPlainRecord(toolCall.raw) ? toolCall.raw.rawInput : null;
  const inputPath = readReadMetadataFromValue(rawInput).path;
  return rawMetadata.path
    ? summarize(
        rawMetadata.path,
        { entryType: rawMetadata.entryType },
        inputPath === rawMetadata.path ? inputPath : undefined,
        isPlainRecord(rawInput) ? readStringField(rawInput, ["cwd"]) : undefined,
      )
    : null;
}
