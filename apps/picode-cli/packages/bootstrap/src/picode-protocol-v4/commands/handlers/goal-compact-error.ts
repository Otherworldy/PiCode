/** goal/compact 组的裁决拒绝（gateway 捕获后进 ACK failed，message 透传给客户端）。 */
export class V4GoalCompactRejectedError extends Error {
  constructor(
    readonly reasonCode:
      | "activeTurn"
      | "compactOperationLock"
      | "restoreWarning"
      | "guard.planGoalMutuallyExclusive"
      | "guard.goalModeActive"
      | "emptyObjective"
      | "modelUnavailable",
    message: string,
  ) {
    super(message);
    this.name = "V4GoalCompactRejectedError";
  }
}
