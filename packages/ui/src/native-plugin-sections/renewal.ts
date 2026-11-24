/**
 * 区块实例的续期判定。
 *
 * 宿主按实例记录最多 64 次接纳，满额后只回 `renewRequired`，既不淘汰旧记录也不重置。
 * 客户端只认「本实例」的信号：打开快照上的 `renewRequired`，或指向本实例的回执。
 * 重开前旧实例的回执带着旧实例 ID，因此不会把新实例判成用尽额度——旧命令也不会在新实例上执行，
 * 宿主按实例 ID 拒绝。
 */
export function sectionRenewalRequired(input: {
  instanceId: string;
  renewRequired: boolean | undefined;
  receiptInstanceId: string | undefined;
}): boolean {
  if (input.renewRequired === true) return true;
  return input.receiptInstanceId !== undefined && input.receiptInstanceId === input.instanceId;
}
