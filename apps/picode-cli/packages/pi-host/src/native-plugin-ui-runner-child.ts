import { spawn } from "node:child_process";
import type { Readable } from "node:stream";
import { PLUGIN_UI_RUNNER_LIMITS, type PluginUiRunnerHostFrame } from "@picode/contracts";
import { resolveNativePluginToolRuntime } from "./native-plugin-tool-process.js";

/**
 * runner 子进程的 stdio 边界（task 1.4）。
 *
 * 复用既有原生插件的启动判定 `resolveNativePluginToolRuntime`：同一个 `.mjs` 入口契约、
 * 同一份 OS 引导变量白名单（不继承宿主凭据、代理、模型 key 与 `NODE_OPTIONS`）、
 * SEA 里走 `__zcode-native-plugin-host`、Electron/Helper 补 `ELECTRON_RUN_AS_NODE`。
 * 不复用 `ask`/`status` 的调用生命周期：那是「一次调用一个子进程」，这里是宿主按需
 * 启动的长活进程，帧由 runner 自己解释。
 *
 * 读侧只做有界分帧：单帧超过上限就立即中止（不等换行），避免插件用一个没有换行的
 * 巨大输出把宿主内存吃满；JSON 解析与帧语义由调用方决定。
 */

export interface NativePluginUiRunnerChildExit {
  code: number | null;
  signal: NodeJS.Signals | null;
  /** 仅用于本地诊断，不回放给插件或客户端。 */
  stderrTail: string;
}

export interface NativePluginUiRunnerChildInput {
  entryPath: string;
  /** 插件根：子进程 cwd。 */
  rootPath: string;
  maxFrameBytes?: number;
  stderrTailLimit?: number;
  onFrame: (value: unknown) => void;
  /** 分帧失败（超长、非法 JSON、流错误）：调用方按协议错误收尾。 */
  onProblem: (problem: string) => void;
  onExit: (exit: NativePluginUiRunnerChildExit) => void;
}

export interface NativePluginUiRunnerChildHandle {
  readonly pid: number | undefined;
  /** 写一帧；返回 false 表示子进程已不再接收输入。 */
  write(frame: PluginUiRunnerHostFrame): boolean;
  /** 请求退出：写 `shutdown` 帧后由调用方按宽限期回收。 */
  requestStop(): void;
  kill(): void;
  exited(): NativePluginUiRunnerChildExit | undefined;
  /** 进程退出（含 spawn 失败）时 resolve；调用方用竞速实现退出宽限期。 */
  whenExited(): Promise<NativePluginUiRunnerChildExit>;
}

const DEFAULT_STDERR_TAIL_LIMIT = 2_000;

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 有界逐行读：只在换行处分帧，超限立即中止。 */
function readFrames(input: {
  limitBytes: number;
  onFrame: (value: unknown) => void;
  onProblem: (problem: string) => void;
  stream: Readable;
}): void {
  let pending: Buffer = Buffer.alloc(0);
  let detached = false;

  function problem(message: string): void {
    if (detached) return;
    detached = true;
    input.stream.off("data", onData);
    input.stream.off("error", onStreamError);
    input.onProblem(message);
  }

  function emit(line: Buffer): void {
    const text = line.toString("utf8").trim();
    if (text.length === 0) return;
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      problem("frame is not valid JSON");
      return;
    }
    input.onFrame(value);
  }

  function onData(chunk: Buffer): void {
    if (detached) return;
    pending = pending.length === 0 ? chunk : Buffer.concat([pending, chunk]);
    let index = pending.indexOf(0x0a);
    while (index >= 0) {
      const line = pending.subarray(0, index);
      pending = pending.subarray(index + 1);
      if (line.length > input.limitBytes) {
        problem(`frame exceeds ${input.limitBytes} bytes`);
        return;
      }
      emit(line);
      if (detached) return;
      index = pending.indexOf(0x0a);
    }
    if (pending.length > input.limitBytes) problem(`frame exceeds ${input.limitBytes} bytes`);
  }

  function onStreamError(): void {
    problem("stdout stream failed");
  }

  input.stream.on("data", onData);
  input.stream.on("error", onStreamError);
}

/**
 * 启动一个 runner 子进程。启动失败（spawn 抛错或立即退出）通过 `onExit` 上报，
 * 由调用方转成 `plugin_runner_spawn_failed` / `plugin_runner_start_failed`。
 */
export function startNativePluginUiRunnerChild(
  input: NativePluginUiRunnerChildInput,
): NativePluginUiRunnerChildHandle {
  const limitBytes = input.maxFrameBytes ?? PLUGIN_UI_RUNNER_LIMITS.maxFrameBytes;
  const stderrLimit = input.stderrTailLimit ?? DEFAULT_STDERR_TAIL_LIMIT;
  const runtime = resolveNativePluginToolRuntime({ entryPath: input.entryPath });
  let stderrTail = "";
  let exit: NativePluginUiRunnerChildExit | undefined;
  let onExitDelivered = false;
  let resolveExit: (detail: NativePluginUiRunnerChildExit) => void = () => undefined;
  const exitPromise = new Promise<NativePluginUiRunnerChildExit>((resolveExitPromise) => {
    resolveExit = resolveExitPromise;
  });

  const child = spawn(runtime.command, runtime.args, {
    cwd: input.rootPath,
    env: runtime.env,
    // 命令是解析过的可执行文件绝对路径：不需要 shell，Windows 下也不弹控制台窗口。
    shell: false,
    windowsHide: true,
  });

  function deliverExit(detail: NativePluginUiRunnerChildExit): void {
    if (onExitDelivered) return;
    onExitDelivered = true;
    exit = detail;
    resolveExit(detail);
    input.onExit(detail);
  }

  readFrames({
    limitBytes,
    onFrame: input.onFrame,
    onProblem: input.onProblem,
    stream: child.stdout,
  });

  // stderr 只留尾部给本地诊断：不排空会让写得多的子进程卡住。
  const onStderr = (chunk: Buffer): void => {
    stderrTail = `${stderrTail}${chunk.toString("utf8")}`.slice(-stderrLimit);
  };
  child.stderr.on("data", onStderr);

  // 子进程退出后写 stdin 会 EPIPE：常驻 no-op 监听避免宿主进程的未捕获异常。
  child.stdin.on("error", () => undefined);
  child.stdout.on("error", () => undefined);

  child.once("error", (error) => {
    deliverExit({ code: null, signal: null, stderrTail: `spawn failed: ${describeError(error)}` });
  });
  // 只认 close：exit 之后 stdout 可能还有一帧没读完。
  child.once("close", (code, signal) => {
    deliverExit({ code, signal, stderrTail });
  });

  const isGone = (): boolean => child.exitCode !== null || child.signalCode !== null;

  return {
    pid: child.pid,
    exited: () => exit,
    whenExited: () => exitPromise,
    kill: () => {
      if (isGone()) return;
      try {
        // Windows 下 Node 的 kill 直接终止进程；POSIX 用 SIGKILL，忽略 SIGTERM 的插件也会停。
        child.kill("SIGKILL");
      } catch {
        // 已经退出：没有需要回收的资源。
      }
    },
    requestStop: () => {
      if (isGone() || child.stdin.destroyed || !child.stdin.writable) return;
      try {
        child.stdin.write(`${JSON.stringify({ type: "shutdown", version: 1 })}\n`);
        child.stdin.end();
      } catch {
        // stdin 已断：调用方按退出处理。
      }
    },
    write: (frame) => {
      const stdin = child.stdin;
      if (!stdin || stdin.destroyed || !stdin.writable) return false;
      try {
        const json = JSON.stringify(frame);
        if (json === undefined) return false;
        const bytes = Buffer.byteLength(json);
        if (bytes > limitBytes) return false;
        // highWaterMark 不是硬上限；允许有界积压，避免同时完成的读取静默丢帧。
        if (
          (frame.type === "hostReadResult" ||
            frame.type === "hostWriteResult" ||
            frame.type === "hostSettingsEvent" ||
            frame.type === "hostPluginSettingsChangesEvent") &&
          stdin.writableLength + bytes + 1 > 2 * (limitBytes + 1)
        ) {
          return false;
        }
        stdin.write(`${json}\n`);
        return true;
      } catch {
        return false;
      }
    },
  };
}
