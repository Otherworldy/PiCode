// Optional real OpenSSH target. No privileged mode, private key mounts, or project mounts.
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { promisify } from "node:util";
import { writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
const exec = promisify(execFile);
export async function openSshContainer({ root, alias, project }) {
  const name = "picode-ssh-e2e-" + randomUUID(),
    key = join(root, "test_key"),
    sshConfig = join(root, "ssh_config");
  const docker = (args, timeout = 30000) => exec("docker", args, { timeout, windowsHide: true });
  const remote = (cmd) => docker(["exec", name, "sh", "-ec", cmd]);
  const close = () => docker(["rm", "-f", name]).catch(() => {});
  await exec("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", key], {
    timeout: 15000,
    windowsHide: true,
  });
  try {
    await docker(
      [
        "run",
        "--detach",
        "--rm",
        "--name",
        name,
        "--publish",
        "127.0.0.1::22",
        "--mount",
        "type=bind,source=" + key + ".pub,target=/tmp/pubkey,readonly",
        "alpine:3.22",
        "sh",
        "-ec",
        [
          "apk add --no-cache openssh-server openssh-sftp-server >/dev/null",
          "adduser -D fixture; passwd -d fixture >/dev/null; ssh-keygen -A",
          "mkdir -p /run/sshd /home/fixture/.ssh " + project,
          "cp /tmp/pubkey /home/fixture/.ssh/authorized_keys; chmod 700 /home/fixture/.ssh; chmod 600 /home/fixture/.ssh/authorized_keys; chown -R fixture:fixture /home/fixture",
          "printf '%s\\n' 'PasswordAuthentication no' 'KbdInteractiveAuthentication no' 'PermitRootLogin no' 'AllowUsers fixture' >> /etc/ssh/sshd_config",
          "/usr/sbin/sshd; touch /tmp/ready; exec tail -f /dev/null",
        ].join("; "),
      ],
      180000,
    );
    const until = Date.now() + 120000;
    while (
      !(await remote("test -f /tmp/ready").then(
        () => true,
        () => false,
      ))
    ) {
      if (Date.now() > until) throw Error("OpenSSH container did not start");
      await delay(250);
    }
    const port = Number((await docker(["port", name, "22/tcp"])).stdout.trim().split(":").at(-1));
    const hostKey = (
      await remote("cut -d ' ' -f 1,2 /etc/ssh/ssh_host_ed25519_key.pub")
    ).stdout.trim();
    const known = join(root, "known_hosts");
    await writeFile(known, "[127.0.0.1]:" + port + " " + hostKey + "\n");
    const quote = (p) => '"' + p.replaceAll("\\", "/") + '"';
    await writeFile(
      sshConfig,
      [
        "Host " + alias,
        " HostName 127.0.0.1",
        " Port " + port,
        " User fixture",
        " IdentitiesOnly yes",
        " IdentityFile " + quote(key),
        " UserKnownHostsFile " + quote(known),
        " GlobalKnownHostsFile none",
        " HostKeyAlgorithms ssh-ed25519",
        " StrictHostKeyChecking yes",
        " BatchMode yes",
      ].join("\n") + "\n",
    );
    return {
      port,
      sshConfig,
      close,
      countFiles: async () =>
        Number(
          (await remote('find /tmp/picode-ssh-$(id -u fixture) -type f -name "file.*" | wc -l'))
            .stdout,
        ),
      disconnect: () => remote('kill "$(cat /run/sshd.pid)"'),
      reconnect: () => remote("/usr/sbin/sshd"),
      projectFiles: async () => (await remote("ls -A " + project)).stdout.trim(),
      hash: async (paths) =>
        (
          await exec(
            "ssh",
            ["-F", sshConfig, alias, "sha256sum -- " + paths.map((p) => "'" + p + "'").join(" ")],
            { timeout: 15000 },
          )
        ).stdout,
    };
  } catch (e) {
    await close();
    throw e;
  }
}
