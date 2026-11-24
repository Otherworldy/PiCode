import { readFile } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { extname, join, normalize, sep } from "node:path";

export const MOBILE_REMOTE_PACKAGED_WEB_DIR = "mobile-web";

export function mobileRemoteWebRootCandidates(input: {
  override?: string | null;
  packagedRoot?: string | null;
  appPath: string;
}): string[] {
  return [
    input.override?.trim(),
    input.packagedRoot?.trim(),
    join(input.appPath, "../web/dist"),
    join(input.appPath, "web-dist"),
  ].filter((value): value is string => Boolean(value));
}

const STATIC_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json",
  ".map": "application/json",
  ".woff2": "font/woff2",
  ".png": "image/png",
  ".webp": "image/webp",
  ".wasm": "application/wasm",
  ".ico": "image/x-icon",
};

function isInsideRoot(root: string, filePath: string): boolean {
  const normalizedRoot = normalize(root.endsWith(sep) ? root : root + sep);
  return normalize(filePath).startsWith(normalizedRoot);
}

export async function serveMobileRemoteStatic(
  response: ServerResponse,
  root: string | null,
  pathname: string,
): Promise<boolean> {
  if (!root) return false;
  const relative = pathname === "/" || pathname === "/mobile" ? "index.html" : pathname.slice(1);
  const filePath = join(root, relative);
  if (!isInsideRoot(root, filePath)) return false;
  try {
    const body = await readFile(filePath);
    response.writeHead(200, {
      "Content-Type": STATIC_TYPES[extname(filePath).toLowerCase()] ?? "application/octet-stream",
      "Cache-Control": filePath.endsWith("index.html") ? "no-store" : "public, max-age=31536000",
    });
    response.end(body);
    return true;
  } catch {
    if (pathname.startsWith("/mobile")) return serveMobileRemoteStatic(response, root, "/");
    return false;
  }
}
