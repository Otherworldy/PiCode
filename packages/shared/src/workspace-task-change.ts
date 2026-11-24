import { z } from "zod";

/**
 * desktop-local 跨进程失效帧的形状（Host ↔ main ↔ scheduler）。
 *
 * 载荷只有领域标签与工作区键：没有 revision、行 id、状态、路径、会话或任何行内容。
 * 领域标签是闭合枚举，接线方按事件各建一个 hub，不允许把两个领域混进同一条源。
 */
export const WORKSPACE_TASK_CHANGE_DOMAINS = ["todos", "automations"] as const;

export type WorkspaceTaskChangeDomain = (typeof WORKSPACE_TASK_CHANGE_DOMAINS)[number];

/** 工作区键的长度上限：超出的帧整帧拒绝，不做截断。 */
export const WORKSPACE_TASK_CHANGE_MAX_WORKSPACE_KEY_CHARS = 4_096;

export const workspaceTaskChangeDomainSchema = z.enum(WORKSPACE_TASK_CHANGE_DOMAINS);

export const workspaceTaskChangeFrameSchema = z.strictObject({
  domain: workspaceTaskChangeDomainSchema,
  workspaceKey: z.string().trim().min(1).max(WORKSPACE_TASK_CHANGE_MAX_WORKSPACE_KEY_CHARS),
});

export type WorkspaceTaskChangeFrame = z.infer<typeof workspaceTaskChangeFrameSchema>;
