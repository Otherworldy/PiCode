# 原生 runner 领域读取帧

运行中的原生动作可通过 JSONL `hostRead` v1 向宿主读取该动作已声明、已授予的只读能力。仅安装了对应只读处理器的 Host 可提供读取。该帧不授予任何新权限，不复用 MCP，也不承载写入或订阅。

写入走独立的 `hostWrite` 帧，见 [runner 私有存储读写帧](picode-native-plugin-runner-private-storage.md)。

```text
Host ─ call {hostRead: true} (已声明动作) ─> runner
runner ─ hostRead {id: callId, sequence, capability, input?} ─> 同一动作
  Host: 仍在途且已发出 → 声明要求 + 授权 → 有界只读处理器
  Host: 完成后复核调用和授权 → hostReadResult {id, sequence, status, output?}
```

- 帧字段严格验证。`capability` 只是读取选择器；处理器的身份、安装代次、会话、工作区与附件从既有宿主绑定产生，帧不能自报。
- 新 runner 必须等到 `call.hostRead === true` 才能发请求。旧 Host 不发送该字段。当前仅向显式接入读取的新动作通告，不给既有纯执行动作增加字段。
- 每个动作最多发 16 次读取、同时只允许一个在途读取，每个 runner 至多两个在途领域读取。正整数 `sequence` 在同一次动作中严格递增，重复序号忽略；回执按 `(id, sequence)` 关联，拒绝回执可能先于旧读取的成功回执。
- 只读能力按目录判定。失败交付 `status: denied` 或 `unavailable`，不交付领域异常或堆栈。过大输出只交付 `unavailable`。回执不能入有界写缓冲时终止子进程并结算本代在途动作。
- 读取完成后仍需复核主绑定和动作声明的全部能力。撤权时用 `cancel` 结算动作，取消、超时、进程终止或已结算的动作不再收到迟到数据。处理器收到随动作结算中止的信号；仍未退出的读取继续占并发额度，避免通过取消并重发绕过配额。
- `session.read` 单独撤销后，旧面板不能再次交付正文；关闭再打开时只禁用需要读取的动作，独立授权的纯执行动作仍可使用。
- 配对附件断线时只清理该附件持有的面板和在途读，不关闭会话 owner 或桌面面板。重连须重新打开面板；旧连接代次或旧实例都不能重放读取，等待中的 Host 结果不交付。
