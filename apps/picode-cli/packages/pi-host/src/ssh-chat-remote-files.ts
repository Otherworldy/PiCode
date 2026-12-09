import { posix, win32 } from "node:path";
import { SSH_CHAT_TRANSFER_TIMEOUT_MS } from "@picode/shared/picode-protocol-v4";
import {
  buildRemoteShellCommand,
  runSsh,
  spawnScp,
  sshRemotePlatform,
  quoteRemoteArg,
  type SshRemoteSpec,
} from "@picode/shared/node";
import type { SshChatRemoteFiles } from "./ssh-chat-assets.js";

type Phase = "prepare" | "publish" | "remove";
type Copy = (
  spec: SshRemoteSpec,
  source: string,
  dest: string,
  signal: AbortSignal,
) => Promise<void>;

const copy: Copy = async (spec, source, dest, signal) => {
  signal.throwIfAborted();
  const child = await spawnScp(spec, source, dest.replaceAll("\\", "/"));
  const stop = () => {
    child.kill();
  };
  try {
    await new Promise<void>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (code) =>
        code === 0 && !signal.aborted ? resolve() : reject(Error("fault.attachment.sshCopyFailed")),
      );
      child.stdin?.end();
      child.stdout?.resume();
      child.stderr?.resume();
      signal.addEventListener("abort", stop, { once: true });
      if (signal.aborted) stop();
    });
  } finally {
    signal.removeEventListener("abort", stop);
  }
};

const storedName = (name: string) =>
  "file" + (name.match(/\.[a-z0-9]{1,12}$/i)?.[0].toLowerCase() ?? "");

function script(
  platform: "windows" | "posix",
  phase: Phase,
  key: string,
  name: string,
  size: number,
  project: string,
) {
  if (!/^[a-f0-9]{64}$/u.test(key) || !Number.isSafeInteger(size) || size < 0)
    throw Error("fault.attachment.invalidRef");
  // 远端物理名仅用随机键与受限后缀；原文件名留在会话元信息，不进入命令。
  const file = storedName(name);
  if (platform === "posix") {
    const prefix = [
      "set -eu",
      "umask 077",
      "project=" + quoteRemoteArg(project, platform),
      'base="$(cd -P /tmp && pwd)/picode-ssh-$(id -u)"',
      'case "$base/" in "${project%/}/"*) base="$(cd -P "$HOME" && pwd)/.picode-ssh-attachments";; esac',
      'case "$base/" in "${project%/}/"*) exit 1;; esac',
      'dir="$base/' + key + '"',
      ...(phase === "prepare"
        ? ['mkdir -m 700 "$base" 2>/dev/null || [ -d "$base" ]']
        : phase === "remove"
          ? ['[ -e "$base" ] || exit 0']
          : []),
      'private_dir() { [ ! -L "$1" ] && [ -d "$1" ] && [ -n "$(find "$1" -prune -user "$(id -un)" -perm 700 -print)" ]; }',
      'private_dir "$base" || exit 1',
      ...(phase === "prepare"
        ? ['mkdir -m 700 "$dir"']
        : phase === "remove"
          ? ['[ -e "$dir" ] || exit 0']
          : []),
      'private_dir "$dir" || exit 1',
      'cd -P "$dir"',
      ...(phase === "prepare"
        ? [": > .picode-owner"]
        : ["[ -f .picode-owner ] && [ ! -L .picode-owner ] || exit 1"]),
    ];
    const action =
      phase === "prepare"
        ? ['printf "%s" "$PWD/.partial"']
        : phase === "publish"
          ? [
              '[ -f .partial ] && [ ! -L .partial ] && [ "$(wc -c < .partial | tr -d \'[:space:]\')" = "' +
                size +
                '" ] || exit 1',
              "[ ! -e " + file + " ] && [ ! -L " + file + " ] || exit 1",
              "chmod 600 .partial",
              "mv .partial " + file,
              'printf "%s" "$PWD/' + file + '"',
            ]
          : ["rm -f .partial .picode-owner " + file, "cd /", 'rmdir "$dir"'];
    return prefix.concat(action).join("\n");
  }
  const prefix = [
    "$ErrorActionPreference='Stop'",
    "$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User",
    "$base=[IO.Path]::Combine([Environment]::GetFolderPath('LocalApplicationData'),'Temp')",
    "$project=[IO.Path]::GetFullPath(" +
      quoteRemoteArg(project, platform) +
      ").TrimEnd([char]92)+[char]92",
    "$dir=Join-Path $base 'picode-ssh-" + key + "'",
    "if(($dir+[char]92).StartsWith($project,[StringComparison]::OrdinalIgnoreCase)){throw 'invalid staging root'}",
    "function PlainDir($p){$i=Get-Item -LiteralPath $p -Force;if(!$i.PSIsContainer -or ($i.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'invalid directory'}}",
    "PlainDir $base",
    ...(phase === "prepare"
      ? [
          "$null=New-Item -Path $dir -ItemType Directory",
          "$a=Get-Acl -LiteralPath $dir;$a.SetAccessRuleProtection($true,$false);$a.SetOwner($sid)",
          "$r=[Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow');$a.SetAccessRule($r);Set-Acl -LiteralPath $dir -AclObject $a",
        ]
      : phase === "remove"
        ? ["if(!(Test-Path -LiteralPath $dir)){exit 0}"]
        : []),
    "PlainDir $dir",
    "$a=Get-Acl -LiteralPath $dir;if($a.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid.Value -or !$a.AreAccessRulesProtected){throw 'invalid owner'}",
    "foreach($rule in $a.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Value -ne $sid.Value){throw 'invalid access'}}",
    "$part=Join-Path $dir '.partial'",
    "$file=Join-Path $dir '" + file + "'",
    "$mark=Join-Path $dir '.picode-owner'",
    ...(phase === "prepare"
      ? ["[IO.File]::WriteAllText($mark,'')"]
      : ["if(![IO.File]::Exists($mark)){throw 'invalid owner'}"]),
  ];
  const action =
    phase === "prepare"
      ? ["[Console]::Write($part)"]
      : phase === "publish"
        ? [
            "$i=Get-Item -LiteralPath $part -Force;if($i.PSIsContainer -or ($i.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $i.Length -ne " +
              size +
              "){throw 'invalid partial'}",
            "[IO.File]::Move($part,$file)",
            "[Console]::Write($file)",
          ]
        : [
            "foreach($p in @($part,$file,$mark)){[IO.File]::Delete($p)}",
            "[IO.Directory]::Delete($dir)",
          ];
  return prefix.concat(action).join(";");
}

export function createSshChatRemoteFiles(
  spec: SshRemoteSpec,
  run = runSsh,
  transfer: Copy = copy,
): SshChatRemoteFiles {
  const platform = sshRemotePlatform(spec);
  const path = platform === "windows" ? win32 : posix;
  const step = async (
    phase: Phase,
    key: string,
    name: string,
    size: number,
    signal: AbortSignal,
  ) => {
    signal.throwIfAborted();
    const r = await run(
      spec,
      buildRemoteShellCommand(script(platform, phase, key, name, size, spec.remotePath), platform),
      { signal },
    );
    signal.throwIfAborted();
    if (r.code !== 0) throw Error("fault.attachment.sshStageFailed");
    if (phase === "remove") return "";
    const dest = r.stdout.toString("utf8").trim();
    const relative = path.relative(spec.remotePath, dest);
    const parent = path.basename(path.dirname(dest));
    if (
      !path.isAbsolute(dest) ||
      /[\r\n]/u.test(dest) ||
      dest.includes("\0") ||
      parent !== (platform === "windows" ? "picode-ssh-" + key : key) ||
      path.basename(dest) !== (phase === "prepare" ? ".partial" : storedName(name)) ||
      (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep))
    )
      throw Error("fault.attachment.invalidStagingRoot");
    return dest;
  };
  return {
    async put(key, name, source, size, signal) {
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(SSH_CHAT_TRANSFER_TIMEOUT_MS)]);
      const partial = await step("prepare", key, name, size, deadline);
      await transfer(spec, source, partial, deadline);
      const published = await step("publish", key, name, size, deadline);
      if (path.dirname(published) !== path.dirname(partial))
        throw Error("fault.attachment.invalidStagingRoot");
      return published;
    },
    async remove(key, name) {
      await step("remove", key, name, 0, AbortSignal.timeout(30_000));
    },
  };
}
