import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { basename, resolve } from "node:path";
import type { Readable } from "node:stream";
import { ZCODE_NATIVE_PLUGIN_HOST_COMMAND, isToolInteractionRequest, isToolInteractionResult, type ToolInteractionRequest, type ToolInteractionResult, type ToolInteractionAnswer } from "@picode/contracts";

/* eslint-disable max-lines -- 帧解析、环境白名单与一次性子进程的生命周期共用同一份协议语义，拆开会让取消/回收边界分叉。 */

/**
 * 原生插件工具的私有 JSONL 子进程调用。协议来自
 * `docs/specs/picode-native-plugin-host-api.md`（`version: 1`）：
 *
 * ```text
 * Host                            child（插件入口，一次性进程）
 *   { type: "invoke", version: 1, args }
 *                                    { type: "ask", questions }       ← 整次调用至多一次
 *   { type: "answer", result }        ← result 为 { answers } 或 { cancelled: true }
 *                                    { type: "status", key, text } | { type: "progress", id, label?, current?, total? }
 *                                    { type: "result", text } | { type: "error", message }
 * ```
 *
 * 四条硬约束：
 * - 帧严格且有界：单行 JSON、字段类型匹配、超长直接中止，不无限攒缓冲。
 * - 等用户期间没有墙钟超时；启动到提问、答完到收尾这两段非交互阶段共享 `phaseTimeoutMs`。
 * - 任何结束路径（结果、错误、取消、超时、外部 abort、子进程退出、stdout 断开）都
 *   同时解除待答项并回收子进程。
 * - 子进程只拿 OS 引导变量和 PATH：宿主凭据、代理与模型 key 一律不继承（这不是 OS 沙箱），
 *   stderr 也不回给模型——那是插件自己写的内容。
 */

const PROTOCOL_VERSION = 1;
const MAX_FRAME_BYTES = 1024 * 1024;
const MAX_NOTIFICATION_KEY_LENGTH = 64;
const MAX_STATUS_TEXT_LENGTH = 400;
const MAX_PROGRESS_LABEL_LENGTH = 200;
const MAX_NOTIFICATION_KEYS = 64;
const MAX_NOTIFICATIONS_PER_SECOND = 20;
const NOTIFICATION_WINDOW_MS = 1_000;
const DEFAULT_PHASE_TIMEOUT_MS = 30_000;
const STDERR_TAIL_LIMIT = 2000;
/** stdout 断开后给 `close` 留一点时间：它带着退出码，比只看「stdout 断了」好定位。 */
const STDOUT_END_GRACE_MS = 250;

export type NativePluginToolErrorCode =
  | "plugin_tool_invalid_input"
  | "plugin_tool_spawn_failed"
  | "plugin_tool_protocol_error"
  | "plugin_tool_timeout"
  | "plugin_tool_aborted"
  | "plugin_tool_exited"
  | "plugin_tool_cancelled"
  | "plugin_tool_failed";

export type NativePluginToolAskOutcome = { cancelled: true } | { answers: unknown };

export interface NativePluginToolInvocationInput {
  /** 插件根内的 Node.js 入口（`.mjs`）。 */
  entryPath: string;
  /** 插件根：子进程 cwd。 */
  rootPath: string;
  args: unknown;
  kind: "ask" | "status";
  /** Trusted host context for scoped local-session tools; never sourced from args. */
  sessionContext?: { sessionId: string; workspaceDir: string };
  /** Stop session, revocation, or timeout aborts; success must not escape after abort. */
  signal: AbortSignal;
  ask: (questions: unknown, signal: AbortSignal) => Promise<NativePluginToolAskOutcome>;
  status?: (key: string, text: string) => void;
  /** 非交互阶段的有限预算；等待用户不消耗它。 */
  phaseTimeoutMs?: number;
}

type HostFrame =
  | { type: "invoke"; version: number; args: unknown }
  | { type: "answer"; result: unknown };

type ChildFrame =
  | { type: "ask"; questions: unknown }
  | { type: "notification"; key: string; text: string }
  | { type: "result"; text: string }
  | { type: "error"; message: string };

export interface NativePluginToolNodeRuntime {
  args: string[];
  command: string;
  env: NodeJS.ProcessEnv;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toolError(code: NativePluginToolErrorCode, message: string): Error {
  return Object.assign(new Error(message), { code });
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function asToolError(error: unknown): Error {
  return error instanceof Error ? error : toolError("plugin_tool_failed", describeError(error));
}

function stderrSuffix(tail: string): string {
  const trimmed = tail.trim();
  return trimmed.length === 0 ? "" : `; stderr: ${trimmed}`;
}

function abortedError(): Error {
  return toolError("plugin_tool_aborted", "Native plugin tool invocation was aborted");
}

function cancelledError(): Error {
  return toolError("plugin_tool_cancelled", "User declined to answer questions");
}

function protocolError(message: string): Error {
  return toolError("plugin_tool_protocol_error", message);
}

function isAskOutcome(value: unknown): value is NativePluginToolAskOutcome {
  if (!isRecord(value)) return false;
  if ("cancelled" in value) return value.cancelled === true;
  return "answers" in value;
}

function resolvePhaseTimeoutMs(value: number | undefined): number {
  if (value === undefined) return DEFAULT_PHASE_TIMEOUT_MS;
  if (!Number.isFinite(value) || value <= 0) {
    throw toolError(
      "plugin_tool_invalid_input",
      `phaseTimeoutMs must be a finite positive number, received ${String(value)}`,
    );
  }
  return value;
}

function isNotificationKey(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= MAX_NOTIFICATION_KEY_LENGTH &&
    value.trim().length > 0
  );
}

function isProgressNumber(value: unknown): value is number | undefined {
  return (
    value === undefined ||
    (typeof value === "number" && value >= 0 && value <= Number.MAX_SAFE_INTEGER)
  );
}

/** 子进程帧：校验契约字段，通知转换为每次调用内的状态键和显示文本。 */
function parseChildFrame(value: unknown): { frame: ChildFrame } | { problem: string } {
  if (!isRecord(value)) return { problem: "frame must be a JSON object" };
  switch (value.type) {
    case "ask":
      return "questions" in value && value.questions !== undefined
        ? { frame: { questions: value.questions, type: "ask" } }
        : { problem: "ask frame requires questions" };
    case "status": {
      const { key, text } = value;
      if (
        !isNotificationKey(key) ||
        typeof text !== "string" ||
        text.length > MAX_STATUS_TEXT_LENGTH
      ) {
        return { problem: "status frame requires a bounded key and text" };
      }
      return { frame: { type: "notification", key: `status:${key}`, text } };
    }
    case "progress": {
      const { id, label, current, total } = value;
      if (
        !isNotificationKey(id) ||
        (label !== undefined &&
          (typeof label !== "string" || label.length > MAX_PROGRESS_LABEL_LENGTH)) ||
        !isProgressNumber(current) ||
        !isProgressNumber(total)
      ) {
        return {
          problem:
            "progress frame requires a bounded id and bounded optional label, current and total",
        };
      }
      const suffix = current !== undefined && total !== undefined ? ` ${current}/${total}` : "";
      return {
        frame: { type: "notification", key: `progress:${id}`, text: `${label ?? id}${suffix}` },
      };
    }
    case "result":
      return typeof value.text === "string"
        ? { frame: { text: value.text, type: "result" } }
        : { problem: "result frame requires a string text" };
    case "error":
      return typeof value.message === "string" && value.message.length > 0
        ? { frame: { message: value.message, type: "error" } }
        : { problem: "error frame requires a non-empty message" };
    default:
      return { problem: `unexpected frame type ${JSON.stringify(value.type)}` };
  }
}

/**
 * 逐行读取子进程输出：单帧上限按字节计，超过就不管有没有换行立即中止，
 * 避免插件用一个没有换行的巨大输出把宿主内存吃满。
 */
function readFrames(input: {
  limitBytes: number;
  onFrame: (value: unknown) => void;
  onProblem: (problem: string) => void;
  stream: Readable;
}): () => void {
  let pending: Buffer = Buffer.alloc(0);
  let detached = false;

  function detach(): void {
    if (detached) return;
    detached = true;
    input.stream.off("data", onData);
    input.stream.off("error", onStreamError);
  }

  function problem(message: string): void {
    if (detached) return;
    detach();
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
  return detach;
}

function isSeaRuntime(): boolean {
  type SeaModule = typeof import("node:sea");
  const getBuiltinModule = process.getBuiltinModule as ((id: "node:sea") => SeaModule) | undefined;
  try {
    return getBuiltinModule?.("node:sea").isSea() === true;
  } catch {
    return false;
  }
}

/**
 * 子进程只需能启动 Node 的最小 OS 环境：引导路径、临时目录、HOME/TEMP 这类运行时前提。
 * 宿主凭据、代理变量、模型 API key 和 `ZCODE_*` 配置一律不继承；`NODE_OPTIONS` 也不在
 * 白名单里，父进程的 tsx/--require 钩子不能带进纯 `.mjs` 入口。
 * 这是缩小继承面，不是 OS 沙箱：插件仍有当前本机用户已有的文件/进程/网络权限。
 */
const NATIVE_PLUGIN_TOOL_ENV_KEYS: readonly string[] = [
  "PATH",
  "PATHEXT",
  "COMSPEC",
  "SYSTEMROOT",
  "SYSTEMDRIVE",
  "WINDIR",
  "TEMP",
  "TMP",
  "TMPDIR",
  "HOME",
  "USERPROFILE",
  "HOMEDRIVE",
  "HOMEPATH",
  "APPDATA",
  "LOCALAPPDATA",
  "PROGRAMDATA",
  "NUMBER_OF_PROCESSORS",
  "PROCESSOR_ARCHITECTURE",
  "OS",
  "LANG",
  "LC_ALL",
  "TZ",
];

function nativePluginToolEnv(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of NATIVE_PLUGIN_TOOL_ENV_KEYS) {
    // Windows 的 process.env 大小写不敏感，`PATH` 能读到 `Path` 的值。
    const value = source[key];
    if (value !== undefined) env[key] = value;
  }
  return env;
}

/**
 * 子进程可执行文件：始终用当前进程的 node（不假定 PATH 里有 `node`）。
 * - 桌面打包态的 execPath 是 Electron/Helper：补 `ELECTRON_RUN_AS_NODE`，否则会按完整 Electron 启动。
 * - SEA 二进制只跑内嵌脚本，把脚本路径当参数会被当成 CLI 参数，改走 CLI 的原生插件宿主命令加载入口。
 *   那条命令不复用 CUA 专用的 `__zcode-plugin-host`，也不恢复任何宿主凭据。
 * - Windows 不需要 `.cmd` shim，命令是绝对路径的可执行文件，配合 `windowsHide` 不弹控制台窗口。
 */
export function resolveNativePluginToolRuntime(input: {
  entryPath: string;
  env?: NodeJS.ProcessEnv;
  execPath?: string;
  isSea?: boolean;
}): NativePluginToolNodeRuntime {
  const execPath = input.execPath ?? process.execPath;
  const env = nativePluginToolEnv(input.env ?? process.env);
  const entryPath = resolve(input.entryPath);
  const executable = basename(execPath).toLowerCase();
  if (executable !== "node" && executable !== "node.exe") env.ELECTRON_RUN_AS_NODE = "1";
  const isSea = input.isSea ?? isSeaRuntime();
  return {
    args: isSea ? [ZCODE_NATIVE_PLUGIN_HOST_COMMAND, entryPath] : [entryPath],
    command: execPath,
    env,
  };
}

/**
 * 跑一次插件工具调用，返回子进程给出的 `result.text`。
 * 失败一律 reject，错误对象带 `code`（见 `NativePluginToolErrorCode`）。
 */
export function invokeNativePluginTool(input: NativePluginToolInvocationInput): Promise<string> {
  return invokeChild(input).then(result => {
    if (typeof result !== "string") throw protocolError("Unexpected interaction result");
    return result;
  });
}
type InteractionInput = Omit<NativePluginToolInvocationInput,"kind"|"ask"|"status"> & {
  request(value:ToolInteractionRequest,signal:AbortSignal):Promise<ToolInteractionAnswer>;
};
export async function invokeInteractionTool(input:InteractionInput):Promise<ToolInteractionResult>{
  const result=await invokeChild({...input,kind:"toolInteraction"});
  if(typeof result==="string")throw protocolError("Expected an interaction result");
  return result;
}
function invokeChild(input:NativePluginToolInvocationInput | (InteractionInput & {kind:"toolInteraction"})): Promise<string|ToolInteractionResult>{
  return new Promise((promiseResolve, promiseReject) => {
    const phaseTimeoutMs = resolvePhaseTimeoutMs(input.phaseTimeoutMs);
    const {kind}=input;
    const status="status" in input ? input.status : undefined;
    if(kind!=="ask" && kind!=="status" && kind!=="toolInteraction") throw toolError("plugin_tool_invalid_input","Unknown native tool binding");
    const runtime = resolveNativePluginToolRuntime({ entryPath: input.entryPath });
    const detachers: Array<() => void> = [];
    const notificationTimes: number[] = [];
    const notificationKeys = new Set<string>();
    // 待答项的唯一取消源：外部 abort、超时、取消、子进程退出都从这里解除等待。
    const human = new AbortController();
    let child: ChildProcessWithoutNullStreams | undefined;
    let timer: NodeJS.Timeout | undefined;
    let phase: "startup" | "awaitingHuman" | "postAnswer" = "startup";
    let asked = false;
    let cancelled = false;
    let settled = false;
    let stderrTail = "";

    const stopTimer = (): void => {
      if (timer === undefined) return;
      clearTimeout(timer);
      timer = undefined;
    };

    const startPhaseTimer = (): void => {
      stopTimer();
      timer = setTimeout(() => {
        timer = undefined;
        fail(
          toolError(
            "plugin_tool_timeout",
            `Native plugin tool ${phase} phase exceeded ${phaseTimeoutMs}ms`,
          ),
        );
      }, phaseTimeoutMs);
      timer.unref?.();
    };

    const killChild = (): void => {
      if (!child || child.exitCode !== null || child.signalCode !== null) return;
      try {
        // Windows 下 Node 的 kill 直接终止进程；POSIX 用 SIGKILL，避免插件忽略 SIGTERM 继续跑。
        child.kill("SIGKILL");
      } catch {
        // 已经退出：没有需要回收的资源。
      }
    };

    const finalize = (): void => {
      stopTimer();
      for (const detach of detachers.splice(0)) detach();
      human.abort();
      killChild();
    };

    function fail(error: Error): void {
      if (settled) return;
      settled = true;
      // stderr 是插件自己写的内容：只留在本地诊断，绝不拼进回给模型的错误信息。
      if (kind!=="toolInteraction" && stderrTail.trim().length > 0) {
        const code = (error as NodeJS.ErrnoException).code ?? "failed";
        console.warn(
          `pi-host native plugin tool ${code}: ${error.message}${stderrSuffix(stderrTail)}`,
        );
      }
      finalize();
      promiseReject(error);
    }

    function succeed(text: string|ToolInteractionResult): void {
      if (settled) return;
      // 已终止的调用不得返回成功结果，即使子进程在同一时刻写回了 result。
      if (input.signal.aborted) {
        fail(abortedError());
        return;
      }
      if (cancelled) {
        fail(cancelledError());
        return;
      }
      settled = true;
      finalize();
      promiseResolve(text);
    }

    const write = (frame: HostFrame): boolean => {
      const stdin = child?.stdin;
      if (!stdin || stdin.destroyed || !stdin.writable) return false;
      try {
        const json = JSON.stringify(frame);
        if (Buffer.byteLength(json) > MAX_FRAME_BYTES) return false;
        stdin.write(`${json}\n`);
        return true;
      } catch {
        return false;
      }
    };

    const askHuman = async (questions: unknown): Promise<void> => {
      // 等用户期间不放计时器：这里可能等很久，取消/停止只能经由 abort。
      let outcome: NativePluginToolAskOutcome;
      try {
        if(input.kind!=="ask")throw protocolError("Not an ask binding");
        outcome = await input.ask(questions, human.signal);
      } catch (error) {
        // 端口自己的失败（撤销、无效问卷）原样抛出：包装成 plugin_tool_failed 会把
        // 调用方赖以区分「撤销」和「插件写错」的错误码抹掉。
        fail(input.signal.aborted ? abortedError() : asToolError(error));
        return;
      }
      if (settled || phase !== "awaitingHuman") return;
      if (!isAskOutcome(outcome)) {
        fail(toolError("plugin_tool_failed", "Ask returned an invalid outcome"));
        return;
      }
      phase = "postAnswer";
      cancelled = "cancelled" in outcome;
      if (!write({ result: outcome, type: "answer" })) {
        fail(protocolError("Cannot send answer to the native plugin"));
        return;
      }
      startPhaseTimer();
    };

    const handleFrame = (value: unknown): void => {
      if (settled) return;
      if(input.kind==="toolInteraction" && isRecord(value)){
        if(value.type==="interaction"){
          if(asked || Object.keys(value).length!==2 || !isToolInteractionRequest(value.request)){
            fail(protocolError("Invalid or repeated interaction"));return;
          }
          asked=true;phase="awaitingHuman";stopTimer();
          void Promise.resolve().then(()=>input.request(value.request as ToolInteractionRequest,human.signal)).then(answer=>{
            if(settled)return;
            phase="postAnswer";
            if(!write({type:"answer",result:answer}))throw protocolError("Cannot write interaction answer");
            startPhaseTimer();
          }).catch(e=>fail(asToolError(e)));
          return;
        }
        if(value.type==="result"){
          if(phase==="awaitingHuman" || !isToolInteractionResult(value)){fail(protocolError("Invalid interaction result"));return;}
          succeed(value);return;
        }
      }
      const parsed = parseChildFrame(value);
      if ("problem" in parsed) {
        fail(protocolError(parsed.problem));
        return;
      }
      const frame = parsed.frame;
      if (frame.type === "ask") {
        if (kind !== "ask") {
          fail(protocolError("ask frame requires an ask binding"));
          return;
        }
        // 一次调用只允许一次提问：没有第二个待答项可登记，也不接受事后补问。
        if (asked) {
          fail(protocolError("second ask frame in one invocation"));
          return;
        }
        asked = true;
        phase = "awaitingHuman";
        stopTimer();
        void askHuman(frame.questions);
        return;
      }
      if (frame.type === "notification") {
        if (kind !== "status" || !status) {
          fail(protocolError("status and progress frames require a status binding and port"));
          return;
        }
        const now = performance.now();
        while (
          notificationTimes.length > 0 &&
          notificationTimes[0] <= now - NOTIFICATION_WINDOW_MS
        ) {
          notificationTimes.shift();
        }
        if (notificationTimes.length >= MAX_NOTIFICATIONS_PER_SECOND) {
          fail(protocolError("status notification rate limit exceeded"));
          return;
        }
        if (!notificationKeys.has(frame.key) && notificationKeys.size >= MAX_NOTIFICATION_KEYS) {
          fail(protocolError("status notification key limit exceeded"));
          return;
        }
        notificationTimes.push(now);
        notificationKeys.add(frame.key);
        try {
          status(frame.key, frame.text);
        } catch (error) {
          fail(asToolError(error));
        }
        return;
      }
      if (frame.type === "result") {
        if (phase === "awaitingHuman") {
          fail(protocolError("Result arrived before the questionnaire was answered"));
          return;
        }
        succeed(frame.text);
        return;
      }
      fail(toolError("plugin_tool_failed", frame.message));
    };

    const onAbort = (): void => {
      // 撤销授权时调用方用 `abort(Error)` 带出原因：原样抛出，否则上层只能看到
      // plugin_tool_aborted，区分不出「停止会话」和「失去授权」。平台自己的 abort
      // （无 reason / AbortSignal.timeout）给的是 DOMException，仍统一按 aborted 报。
      const reason: unknown = input.signal.reason;
      fail(reason instanceof Error && !(reason instanceof DOMException) ? reason : abortedError());
    };
    if (input.signal.aborted) {
      fail(abortedError());
      return;
    }
    input.signal.addEventListener("abort", onAbort, { once: true });
    detachers.push(() => input.signal.removeEventListener("abort", onAbort));

    let spawned: ChildProcessWithoutNullStreams;
    try {
      spawned = spawn(runtime.command, runtime.args, {
        cwd: input.rootPath,
        env: runtime.env,
        // 命令是解析过的可执行文件路径，不需要 shell；Windows 下也不弹控制台窗口。
        shell: false,
        windowsHide: true,
      });
    } catch (error) {
      fail(toolError("plugin_tool_spawn_failed", `Spawn failed: ${describeError(error)}`));
      return;
    }
    child = spawned;

    // 子进程退出或主动断开管道时都不能再给出帧：消息带退出状态方便定位，不再拼 stderr。
    const exitDetail = (): string =>
      `code ${String(spawned.exitCode)}, signal ${String(spawned.signalCode)}`;

    detachers.push(
      readFrames({
        limitBytes: MAX_FRAME_BYTES,
        onFrame: handleFrame,
        onProblem: (problem) => fail(protocolError(problem)),
        stream: spawned.stdout,
      }),
      () => spawned.stdout.destroy(),
    );
    // stderr 只留尾部用于本地诊断：不排空会让写得多的子进程卡住。
    const onStderr = (chunk: Buffer): void => {
      stderrTail = `${stderrTail}${chunk.toString("utf8")}`.slice(-STDERR_TAIL_LIMIT);
    };
    spawned.stderr.on("data", onStderr);
    detachers.push(() => spawned.stderr.off("data", onStderr));
    // 插件自己关掉 stdout（或崩在写入一半）后不会再有帧：等用户期间没有墙钟预算，
    // 不能一直等一个永远不来的 result。子进程真退出时 close 也会来，先让 close
    // 的消息（带退出码）有机会赢。
    let stdoutEndTimer: NodeJS.Timeout | undefined;
    const onStdoutEnd = (): void => {
      if (stdoutEndTimer !== undefined || settled) return;
      stdoutEndTimer = setTimeout(() => {
        stdoutEndTimer = undefined;
        fail(
          toolError(
            "plugin_tool_exited",
            `Native plugin tool closed stdout (${exitDetail()}) before returning a result`,
          ),
        );
      }, STDOUT_END_GRACE_MS);
    };
    spawned.stdout.once("end", onStdoutEnd);
    detachers.push(() => {
      spawned.stdout.off("end", onStdoutEnd);
      if (stdoutEndTimer !== undefined) {
        clearTimeout(stdoutEndTimer);
        stdoutEndTimer = undefined;
      }
    });
    // 写答案前子进程已经退出（或关了 stdin）是「已结束」，不要拖到阶段超时。
    const onStdinError = (): void => {
      fail(
        toolError(
          "plugin_tool_exited",
          `Native plugin tool closed stdin (${exitDetail()}) before returning a result`,
        ),
      );
    };
    spawned.stdin.on("error", onStdinError);
    detachers.push(() => spawned.stdin.off("error", onStdinError));
    // 子进程退出后写 stdin 会 EPIPE，stdout 的迟到 error 也可能在清理之后才到：
    // 两个常驻 no-op 监听保证这类事件不会变成宿主进程的未捕获异常。
    spawned.stdin.on("error", () => undefined);
    spawned.stdout.on("error", () => undefined);

    spawned.once("error", (error) => {
      fail(toolError("plugin_tool_spawn_failed", `Spawn failed: ${describeError(error)}`));
    });
    spawned.once("close", (code, signal) => {
      // 只认 close：exit 之后 stdout 可能还有一帧没读完。
      fail(
        toolError(
          "plugin_tool_exited",
          `Native plugin tool process exited (code ${String(code)}, signal ${String(signal)}) before returning a result`,
        ),
      );
    });

    startPhaseTimer();
    if (!write({
      ...(input.sessionContext ?? {}),
      args: input.args,
      type: "invoke",
      version: PROTOCOL_VERSION,
    })) {
      fail(toolError("plugin_tool_exited", "Native plugin tool process is not accepting input"));
    }
  });
}
