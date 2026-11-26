/**
 * 普通 queue 的唯一自动提升闸门。
 */
export function shouldAutoDrainV4QueueHead(input: {
  autoDrain: boolean;
  dispatchState: "queued" | "reserved" | "promoting";
  sessionBusy: boolean;
}): boolean {
  return input.autoDrain && input.dispatchState === "queued" && !input.sessionBusy;
}
