import type {
  AttachmentIssueInput,
  NativePluginAuthority,
  NativePluginClientAttachment,
} from "@picode/pi-host";
import { runtimeError } from "./native-plugin-runtime-contract.js";

/** 已关闭代次水位的有界上限：只保留最近的关闭记录，长活 Host 不会被历史连接数拖垮。 */
const RETIRED_ATTACHMENT_LIMIT = 4_096;

/** 受信 stdio 的连接水位与活动附件属于同一个 CLI 运行时。 */
export class NativePluginRuntimeAttachments {
  /**
   * 每附件当前的「实际连接代次」：由 Desktop Host 按真实连接单调分配。
   * 与 `NativePluginAuthority` 内部的附件代次分开：前者回答「这条连接还是不是最新的」，
   * 后者回答「这个绑定还是不是同一附件」。
   */
  private readonly connectionGenerations = new Map<string, number>();
  /**
   * 每附件的已关闭代次水位（见过的最大已关闭代次），与活动状态分开保存。
   * 受信 FIFO 正常情况下关闭帧晚于该连接的 attach，但控制帧一旦乱序，先到的关闭仍要
   * 挡住之后迟到的 attach；因此水位必须独立于活动附件保留。
   * 未知附件的 detach 也建立水位：登记迟到（attach 还未到、关闭先到）时，迟到的同代或
   * 更旧 attach 不能凭空建出一个已关闭的连接。
   */
  private readonly retiredConnectionGenerations = new Map<string, number>();
  private disposed = false;
  private readonly answerClients=new Set<string>();

  constructor(private readonly authority: NativePluginAuthority) {}

  /**
   * 认证一个客户端附件；入参必须由 Host 从既有连接推导，不能来自页面或插件载荷。
   *
   * `connectionGeneration` 是 Host 为该实际连接分配的代次：同一 `attachmentId` 重连必须
   * 给出更大的值。旧连接迟到的 attach 不会把新连接的附件改回去，也不会绕开已关闭代次。
   */
  attachClient(
    input: AttachmentIssueInput & { connectionGeneration: number;toolInteractionVersion?:1 },
  ): NativePluginClientAttachment {
    if (this.disposed)
      throw runtimeError("plugin_runtime_stale_attachment", "Plugin runtime has closed");
    const { attachmentId, connectionGeneration } = input;
    // 回执丢失时复用仍活动的授权对象，避免重试使已有绑定失效。
    if (this.connectionGenerations.get(attachmentId) === connectionGeneration) {
      const active = this.authority.readAttachment(attachmentId);
      if (
        active &&
        active.workspaceKey === input.workspaceKey &&
        active.kind === input.kind &&
        active.profile === input.profile
      ) {
        return active;
      }
    }
    const active = this.connectionGenerations.get(attachmentId);
    if (active !== undefined && connectionGeneration <= active) {
      throw runtimeError(
        "plugin_runtime_stale_attachment",
        `Plugin client attachment generation did not advance: ${attachmentId}`,
      );
    }
    // 已关闭的代次不能复活：乱序到达的关闭先记下水位，之后迟到的 attach 必须被拒。
    const retired = this.retiredConnectionGenerations.get(attachmentId);
    if (retired !== undefined && connectionGeneration <= retired) {
      throw runtimeError(
        "plugin_runtime_stale_attachment",
        `Plugin client attachment generation was closed: ${attachmentId}`,
      );
    }
    const attachment = this.authority.attachClient({
      attachmentId: input.attachmentId,
      kind: input.kind,
      profile: input.profile,
      workspaceKey: input.workspaceKey,
    });
    // 活动代次已高于关闭水位：栅栏不再需要，且不会随活动附件累积。
    this.retiredConnectionGenerations.delete(attachmentId);
    this.connectionGenerations.set(attachmentId, connectionGeneration);
    if(input.toolInteractionVersion===1)this.answerClients.add(attachmentId);else this.answerClients.delete(attachmentId);
    return attachment;
  }

  /**
   * 连接关闭或配对轮换：该附件的绑定与迟到帧随之作废。
   *
   * 只有当前活动代次的关闭会回收附件。代次更高但附件仍活动时（乱序到达的下一条连接
   * 关闭），只把该代次记为已关闭水位，既不回收当前附件，也让迟到的同代 attach 失败；
   * 代次更低的关闭属于旧端口迟到帧，直接拒绝。未知附件的 detach 也记入关闭水位
   * （登记迟到），本次仍按「不是当前代次」拒绝，之后同代或更旧 attach 随之被拒。
   *
   * @returns 该 detach 是否被接受（当前代次关闭或重复关闭）；被拒时调用方按代次过期处理。
   */
  detachClient(attachmentId: string, connectionGeneration: number): boolean {
    const active = this.connectionGenerations.get(attachmentId);
    if (active !== undefined) {
      if (connectionGeneration === active) {
        this.connectionGenerations.delete(attachmentId);
        this.answerClients.delete(attachmentId);
        this.recordRetiredGeneration(attachmentId, connectionGeneration);
        this.authority.detachClient(attachmentId);
        return true;
      }
      if (connectionGeneration > active) {
        // 下一条连接在它自己的 attach 之前就关闭了：记住该代次，但不撤销仍活动的附件。
        this.recordRetiredGeneration(attachmentId, connectionGeneration);
        return false;
      }
      return false;
    }
    const retired = this.retiredConnectionGenerations.get(attachmentId);
    // 已关闭连接的登记迟到：attach 还没到、关闭先到。仍要记下关闭水位，否则之后迟到的
    // 同代或更旧 attach 会建出一个已关闭的连接。本次没有活动附件可回收，按既有语义
    // 回答「不是当前代次」（stale）；水位上的重复关闭是幂等的 ok。
    if (retired === undefined) {
      this.recordRetiredGeneration(attachmentId, connectionGeneration);
      return false;
    }
    if (connectionGeneration === retired) return true;
    if (connectionGeneration > retired) {
      this.recordRetiredGeneration(attachmentId, connectionGeneration);
    }
    return false;
  }

  /**
   * 该附件最新实际连接代次（活动代次或近期已关闭的代次）；未知时为 `undefined`。
   * 供协议层区分「旧连接迟到」与「本来就没登记」，不暴露附件内容。
   */
  hasWorkspaceClient(key:string):boolean{
    for(const id of this.answerClients)if(this.authority.readAttachment(id)?.workspaceKey===key)return true;
    return false;
  }
  readConnectionGeneration(attachmentId: string): number | undefined {
    return (
      this.connectionGenerations.get(attachmentId) ??
      this.retiredConnectionGenerations.get(attachmentId)
    );
  }

  dispose(): void {
    this.disposed = true;
    this.answerClients.clear();
    for (const attachmentId of this.connectionGenerations.keys())
      this.authority.detachClient(attachmentId);
    this.connectionGenerations.clear();
    this.retiredConnectionGenerations.clear();
  }

  /** 记录关闭水位并按插入顺序做有界淘汰；重复关闭只抬高水位，不新增条目。 */
  private recordRetiredGeneration(attachmentId: string, connectionGeneration: number): void {
    const previous = this.retiredConnectionGenerations.get(attachmentId);
    this.retiredConnectionGenerations.delete(attachmentId);
    this.retiredConnectionGenerations.set(
      attachmentId,
      previous === undefined ? connectionGeneration : Math.max(previous, connectionGeneration),
    );
    if (this.retiredConnectionGenerations.size > RETIRED_ATTACHMENT_LIMIT) {
      const oldest = this.retiredConnectionGenerations.keys().next();
      if (!oldest.done) this.retiredConnectionGenerations.delete(oldest.value);
    }
  }
}