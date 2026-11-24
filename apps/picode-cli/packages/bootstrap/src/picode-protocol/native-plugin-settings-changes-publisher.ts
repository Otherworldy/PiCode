interface PrivateStorageIdentity {
  readonly pluginId: string;
  readonly workspaceKey: string;
}

export interface NativePluginSettingsChangesLease {
  readonly closed: boolean;
  offer(payload: { revision: number }): boolean;
  release(): void;
}

const publishers = new WeakMap<object, NativePluginSettingsChangesPublisher>();

export function getNativePluginSettingsChangesPublisher(owner: object) {
  let publisher = publishers.get(owner);
  if (!publisher) {
    publisher = new NativePluginSettingsChangesPublisher();
    publishers.set(owner, publisher);
  }
  return publisher;
}

function keyOf({ pluginId, workspaceKey }: PrivateStorageIdentity): string {
  return JSON.stringify([pluginId, workspaceKey]);
}

/** 只路由活租约。提交顺序由设置 owner 决定，ACK 与合并由 Pi Host 租约负责。 */
class NativePluginSettingsChangesPublisher {
  private readonly groups = new Map<string, {
    revision: number;
    listeners: Set<(revision: number) => void>;
  }>();

  publish(commit: PrivateStorageIdentity): void {
    const group = this.groups.get(keyOf(commit));
    if (!group || group.revision === Number.MAX_SAFE_INTEGER) return;
    // 设置 owner 在原子替换成功后仍持有文件锁，因而同一文档的通知按提交顺序编号。
    const revision = ++group.revision;
    for (const deliver of group.listeners) deliver(revision);
  }

  attach(
    identity: PrivateStorageIdentity,
    verify: () => void,
    watch: (onClose: () => void) => Promise<NativePluginSettingsChangesLease | undefined>,
  ): () => void {
    const key = keyOf(identity);
    let released = false;
    let lease: NativePluginSettingsChangesLease | undefined;
    const release = () => {
      if (released) return;
      released = true;
      const group = this.groups.get(key);
      group?.listeners.delete(deliver);
      if (group?.listeners.size === 0) this.groups.delete(key);
      if (lease && !lease.closed) lease.release();
    };
    const deliver = (revision: number) => {
      try {
        verify();
        if (lease && !lease.closed && lease.offer({ revision })) return;
      } catch {
        // 撤权、重装或附件换代后，摘除订阅且保留已经提交的写入。
      }
      release();
    };

    // 同步返回释放句柄。握手期间没有订阅，关闭也无需等子进程准备完毕。
    void (async () => {
      try {
        verify();
        lease = await watch(release);
        if (released) {
          if (lease && !lease.closed) lease.release();
          return;
        }
        if (!lease || lease.closed) return;
        verify();
        let group = this.groups.get(key);
        if (!group) {
          group = { revision: 0, listeners: new Set() };
          this.groups.set(key, group);
        }
        group.listeners.add(deliver);
      } catch {
        release();
      }
    })();
    return release;
  }
}
