/** 验证脚本与文档共用的常量：能力 ID、四个手势动作、已知缺口与界面选择器。 */

export const SESSION_CONTENT_CAPABILITIES = [
  "session.attachments.metadata",
  "session.attachments.preview",
  "session.attachments.bytes",
  "session.tools.metadata",
  "session.tools.input",
  "session.tools.result",
];

const PANEL_RUN = "session.panel.run";
const SESSION_READ = "session.read";
const ATTACHMENT_METADATA = "session.attachments.metadata";

/**
 * 四个真实手势动作与它们各自要读的能力。动作一、二、三需要附件元数据来拿不透明的附件引用，
 * 所以都声明它；动作四同样先读工具元数据再按引用读参数与结果。六个读授权仍各自判定。
 */
export const ACTIONS = [
  {
    id: "inspect-attachments",
    reads: [ATTACHMENT_METADATA],
    requires: [PANEL_RUN, SESSION_READ, ATTACHMENT_METADATA],
    title: "读取附件元数据",
  },
  {
    id: "preview-attachment",
    reads: [ATTACHMENT_METADATA, "session.attachments.preview"],
    requires: [PANEL_RUN, SESSION_READ, ATTACHMENT_METADATA, "session.attachments.preview"],
    title: "预览附件分片",
  },
  {
    id: "read-attachment-bytes",
    reads: [ATTACHMENT_METADATA, "session.attachments.bytes"],
    requires: [PANEL_RUN, SESSION_READ, ATTACHMENT_METADATA, "session.attachments.bytes"],
    title: "读取附件字节分片",
  },
  {
    id: "inspect-tools",
    reads: ["session.tools.metadata", "session.tools.input", "session.tools.result"],
    requires: [
      PANEL_RUN,
      SESSION_READ,
      "session.tools.metadata",
      "session.tools.input",
      "session.tools.result",
    ],
    title: "读取工具参数与结果",
  },
];

/** 贡献声明：展示、执行与四条会话读能力在这一个原生会话面板里并列。 */
export const ENTRY_CAPABILITIES = [
  "session.panel.run",
  "session.panel.view",
  "session.read",
  ...SESSION_CONTENT_CAPABILITIES,
];

export const EXPECTED_UNAVAILABLE = [];

export function selectorsFor(pluginId) {
  return {
    install: {
      localFile: '[data-testid="picode-plugin-install-local-file"]',
      reviewDialog: '[data-testid="picode-plugin-install-review-dialog"]',
      reviewGrant: '[data-testid="picode-plugin-install-review-install-grant"]',
      reviewUiCapability: '[data-testid="picode-plugin-install-review-ui-capability"]',
      reviewUnavailable: '[data-testid="picode-plugin-install-review-ui-capability-unavailable"]',
    },
    sessionPanel: {
      launcher: `[data-side-pane-open-tab-item="native-plugin-panel:${pluginId}/session-content"]`,
      pane: '[data-testid="native-plugin-panel-pane"]',
      content: '[data-testid="native-plugin-panel-content"]',
      nativeView: '[data-testid="native-plugin-ui-view"]',
      // 按钮没有按动作区分的 data-testid，按可见标题定位，避免文档编造选择器。
      inspectAttachments: '[data-testid="native-plugin-ui-view"] button（标题：读取附件元数据）',
      previewAttachment: '[data-testid="native-plugin-ui-view"] button（标题：预览附件分片）',
      readAttachmentBytes: '[data-testid="native-plugin-ui-view"] button（标题：读取附件字节分片）',
      inspectTools: '[data-testid="native-plugin-ui-view"] button（标题：读取工具参数与结果）',
      blocked: '[data-testid="native-plugin-ui-button-blocked"]',
    },
  };
}
