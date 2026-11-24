/** 隔离目录、回执断言与真实 runner 子进程的 Host 桩。 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { createInterface } from "node:readline";
import {
  ACTION_IDS,
  FORBIDDEN_VALUES,
  MAX_RECEIPT_NUMBER,
  RECEIPT_FIELDS,
  RECEIPT_KINDS,
  RECEIPT_STATUSES,
} from "./host-frames.mjs";

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

export async function sha256File(path) {
  return sha256(await readFile(path));
}

export async function walkFiles(root, base = root) {
  const files = [];
  for (const item of await readdir(root, { withFileTypes: true })) {
    const fullPath = join(root, item.name);
    if (item.isDirectory()) {
      files.push(...(await walkFiles(fullPath, base)));
      continue;
    }
    if (!item.isFile()) {
      throw new Error(`Fixture tree contains a non-file entry: ${fullPath}`);
    }
    files.push(relative(base, fullPath).split("\\").join("/"));
  }
  return files.sort();
}

export async function stageEntries(stagingPath, entries) {
  for (const entry of entries) {
    const target = join(stagingPath, entry.path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, entry.content);
  }
}

export async function readReceipts(path) {
  const raw = (await readFile(path, "utf8")).trim();
  return raw.length === 0 ? [] : raw.split("\n").map((line) => JSON.parse(line));
}

/**
 * 回执只允许固定标签、布尔、计数与长度。
 *
 * 字符串字段必须是预先声明的固定标签（动作、操作、状态）；出现任何动态字符串都按失败处理，
 * 因为动态字符串就是内容、ID、引用或路径可借道的地方。
 */
export function assertReceiptShape(entry, label) {
  for (const key of Object.keys(entry)) {
    assert.ok(RECEIPT_FIELDS.has(key) || key === "action", `${label}: 未声明的回执字段 ${key}`);
  }
  for (const [key, value] of Object.entries(entry)) {
    if (typeof value === "string") {
      const allowed =
        key === "status"
          ? RECEIPT_STATUSES
          : key === "kind"
            ? RECEIPT_KINDS
            : key === "action"
              ? ACTION_IDS
              : null;
      assert.ok(allowed?.has(value), `${label}: 字段 ${key} 带了动态取值 ${value}`);
      continue;
    }
    if (typeof value === "boolean") continue;
    assert.equal(typeof value, "number", `${label}: 字段 ${key} 只能是状态、布尔、计数或长度`);
    assert.ok(
      Number.isSafeInteger(value) && value >= 0 && value <= MAX_RECEIPT_NUMBER,
      `${label}: 数值字段 ${key} 越界 ${value}`,
    );
  }
  for (const forbidden of FORBIDDEN_VALUES) {
    assert.equal(JSON.stringify(entry).includes(forbidden), false, `${label}: 回执携带了夹具内容`);
  }
}

/** 结果帧与回执整体再查一遍：任何夹具哨兵都不许出现在交付给 Host 的数据里。 */
export function assertNoFixtureContent(value, label) {
  const serialized = JSON.stringify(value);
  for (const forbidden of FORBIDDEN_VALUES) {
    assert.equal(serialized.includes(forbidden), false, `${label}: 泄露了夹具内容 ${forbidden}`);
  }
}

/**
 * 真实 runner 子进程 + 脚本化 Host。
 *
 * Host 只允许当前动作 `requires` 里声明的能力，其它一律 `denied`：这与产品 ui-runner 的
 * 当次动作能力集合判定一致。读取按帧顺序串行完成，便于逐条核对选择器。
 */
export async function runPass({ entryPath, plan, receipts }) {
  const requests = [];
  const results = new Map();
  const stderr = [];
  const child = spawn(process.execPath, [entryPath], {
    env: receipts
      ? { ...process.env, PICODE_NATIVE_SESSION_CONTENT_RECEIPTS: receipts }
      : process.env,
    stdio: ["pipe", "pipe", "pipe"],
  });
  child.stderr.on("data", (chunk) => stderr.push(chunk));
  const lines = createInterface({ input: child.stdout });

  await new Promise((resolvePromise, rejectPromise) => {
    const timeout = setTimeout(() => {
      child.kill();
      rejectPromise(new Error("runner smoke timed out"));
    }, 10_000);
    let index = 0;
    let current;
    let sequence;
    const fail = (error) => {
      clearTimeout(timeout);
      child.kill();
      rejectPromise(error);
    };
    const startNext = () => {
      if (index >= plan.length) {
        child.stdin.write(JSON.stringify({ type: "shutdown", version: 1 }) + "\n");
        return;
      }
      current = plan[index];
      sequence = 0;
      child.stdin.write(
        JSON.stringify({
          action: current.id,
          hostRead: true,
          id: `call-${index + 1}`,
          type: "call",
          version: 1,
        }) + "\n",
      );
    };

    lines.on("line", (line) => {
      let frame;
      try {
        frame = JSON.parse(line);
      } catch {
        fail(new Error(`runner wrote a non-JSON line: ${line}`));
        return;
      }
      if (frame.type === "ready") {
        startNext();
        return;
      }
      if (frame.type === "hostRead") {
        sequence += 1;
        if (frame.id !== `call-${index + 1}` || frame.sequence !== sequence) {
          fail(new Error("hostRead must use the current call ID and an increasing sequence"));
          return;
        }
        requests.push({ action: current.id, capability: frame.capability, input: frame.input });
        const allowed = current.requires.includes(frame.capability);
        const reply = allowed
          ? current.respond(frame.capability, frame.input)
          : { status: "denied" };
        const output =
          frame.capability.endsWith(".preview") || frame.capability.endsWith(".bytes")
            ? reply.output
            : {
                kind: frame.input.kind,
                [{
                  page: "page",
                  "attachment-metadata": "attachments",
                  "tool-metadata": "toolCalls",
                  "tool-input": "input",
                  "tool-result": "result",
                }[frame.input.kind]]: reply.output,
              };
        child.stdin.write(
          JSON.stringify({
            ...(reply.status === "ok" ? { output } : {}),
            id: frame.id,
            sequence: frame.sequence,
            status: reply.status,
            type: "hostReadResult",
            version: 1,
          }) + "\n",
        );
        return;
      }
      if (frame.type === "result") {
        results.set(current.id, frame.output);
        index += 1;
        startNext();
        return;
      }
      if (frame.type === "error") {
        fail(new Error(`runner error ${frame.code}: ${frame.message}`));
      }
    });

    child.on("error", (error) => fail(error));
    child.on("exit", (code) => {
      clearTimeout(timeout);
      if (code === 0 && results.size === plan.length) resolvePromise();
      else {
        rejectPromise(
          new Error(
            `runner exited ${code} after ${results.size}/${plan.length} actions (${[...results.keys()].join(", ")}): ${stderr.join("")}`,
          ),
        );
      }
    });
  });
  lines.close();
  return { requests, results };
}
