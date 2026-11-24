import { describe, expect, it } from "vitest";
import {
  zcodePiProviderAuthEventSchema,
  zcodePiProviderAuthListResultSchema,
  zcodePiProviderAuthParamsSchema,
  zcodePiProviderAuthResultSchema,
  zcodeProtocolMethods,
} from "./index.js";

const workspace = { workspacePath: "/workspace", workspaceKey: "/workspace" };
const attachment = { attachmentId: "attachment-1" };
const scoped = { ...attachment, workspace };
const operation = { ...scoped, operationId: "operation-1" };
const request = { ...operation, requestId: "request-1" };
const provider = {
  providerId: "provider-1",
  name: "Provider One",
  methods: [
    { type: "api_key", name: "API key" },
    { type: "oauth", name: "Sign in" },
  ],
  configured: true,
  storedCredential: "oauth",
};

const errorCodes = [
  "busy",
  "local-only",
  "invalid-operation",
  "status-failed",
  "unsupported-provider",
  "stored-api-key",
  "no-stored-oauth",
  "unsupported-interaction",
  "login-failed",
  "logout-failed",
];

describe("Pi provider auth protocol", () => {
  it("defines workspace-scoped actions and attachment-only detach", () => {
    expect(zcodeProtocolMethods.piProviderAuth).toBe("pi/providerAuth");
    const actions = [
      { action: "list", ...scoped },
      { action: "start", ...scoped, providerId: "provider-1" },
      { action: "activate", ...operation },
      { action: "answer", ...request, answer: "" },
      { action: "cancel", ...operation },
      { action: "logout", ...scoped, providerId: "provider-1" },
      { action: "detach", ...attachment },
    ];
    for (const params of actions) {
      expect(zcodePiProviderAuthParamsSchema.parse(params)).toEqual(params);
      expect(
        zcodePiProviderAuthParamsSchema.safeParse({ ...params, attachmentId: undefined }).success,
      ).toBe(false);
      if (params.action !== "detach") {
        expect(
          zcodePiProviderAuthParamsSchema.safeParse({ ...params, workspace: undefined }).success,
        ).toBe(false);
      }
    }
  });

  it.each([
    { action: "unknown", ...scoped },
    { action: "detach", ...scoped },
    { action: "detach", attachmentId: 1 },
    { action: "list", ...scoped, workspace: { ...workspace, sessionId: "unexpected" } },
    { action: "start", ...scoped },
    { action: "activate", ...scoped },
    { action: "activate", ...operation, providerId: "unexpected" },
    { action: "answer", ...operation, answer: "value" },
    { action: "answer", ...request, answer: 1 },
    { action: "cancel", ...operation, requestId: "unexpected" },
    { action: "logout", ...scoped, providerId: "" },
  ])("rejects malformed $action parameters", (params) => {
    expect(zcodePiProviderAuthParamsSchema.safeParse(params).success).toBe(false);
  });

  it("validates acknowledgements, accepted operations, and safe outcomes", () => {
    const results = [
      { status: "ok" },
      { status: "accepted", operationId: operation.operationId },
      { status: "ok", provider, warning: "catalog-refresh-failed" },
      { status: "cancelled" },
      ...errorCodes.map((code) => ({ status: "error", code })),
    ];
    for (const result of results) {
      expect(zcodePiProviderAuthResultSchema.parse(result)).toEqual(result);
    }
    for (const result of [
      { status: "accepted" },
      { status: "cancelled", provider },
      { status: "error", code: "unknown" },
      { status: "error", code: "login-failed", cause: "raw failure" },
      { status: "ok", provider: { ...provider, accessToken: "unexpected" } },
      { status: "ok", warning: "raw failure" },
    ]) {
      expect(zcodePiProviderAuthResultSchema.safeParse(result).success).toBe(false);
    }
  });

  it("requires an allowlisted provider status in list results", () => {
    const empty = { status: "ok", providers: [] };
    const listed = { status: "ok", providers: [provider, { ...provider, storedCredential: null }] };
    expect(zcodePiProviderAuthListResultSchema.parse(empty)).toEqual(empty);
    expect(zcodePiProviderAuthListResultSchema.parse(listed)).toEqual(listed);
    expect(
      zcodePiProviderAuthListResultSchema.parse({ status: "error", code: "status-failed" }),
    ).toEqual({ status: "error", code: "status-failed" });
    for (const result of [
      { status: "ok" },
      { status: "ok", providers: [{ ...provider, storedCredential: { type: "oauth" } }] },
      {
        status: "ok",
        providers: [{ ...provider, methods: [{ ...provider.methods[0], key: "unexpected" }] }],
      },
    ]) {
      expect(zcodePiProviderAuthListResultSchema.safeParse(result).success).toBe(false);
    }
  });

  it("validates prompt, dismiss, notice, and outcome notifications", () => {
    expect(zcodeProtocolMethods.piProviderAuthEvent).toBe("pi/providerAuth/event");
    const prompts = [
      { type: "text", message: "Name", placeholder: "Your name" },
      { type: "secret", message: "Secret" },
      { type: "manual_code", message: "Code" },
      {
        type: "select",
        message: "Choose",
        options: [{ id: "one", label: "One", description: "First choice" }],
      },
    ];
    const notices = [
      { type: "info", message: "Help", links: [{ url: "https://example.invalid/help" }] },
      { type: "auth_url", url: "https://example.invalid/login", instructions: "Sign in" },
      { type: "device_code", userCode: "CODE", verificationUri: "https://example.invalid/device" },
      {
        type: "device_code",
        userCode: "CODE",
        verificationUri: "https://example.invalid/device",
        openBrowserOnConfirm: true,
        copyCodeOnConfirm: false,
        intervalSeconds: 5,
        expiresInSeconds: 300,
      },
      { type: "progress", message: "Waiting" },
    ];
    const events = [
      ...prompts.map((prompt) => ({ kind: "prompt", ...request, prompt })),
      { kind: "dismiss", ...request },
      ...notices.map((event) => ({ kind: "notice", ...operation, event })),
      { kind: "outcome", ...operation, result: { status: "ok", provider } },
      { kind: "outcome", ...operation, result: { status: "cancelled" } },
    ];
    for (const event of events) {
      expect(zcodePiProviderAuthEventSchema.parse(event)).toEqual(event);
    }
  });

  it.each([
    { kind: "dismiss", ...operation },
    { kind: "dismiss", ...request, attachmentId: undefined },
    { kind: "dismiss", ...request, operationId: undefined },
    { kind: "dismiss", ...request, workspace: undefined },
    {
      kind: "prompt",
      ...request,
      prompt: { type: "text", message: "Name", signal: new AbortController().signal },
    },
    {
      kind: "prompt",
      ...request,
      prompt: {
        type: "select",
        message: "Choose",
        options: [{ id: "one", label: "One", token: "unexpected" }],
      },
    },
    {
      kind: "notice",
      ...operation,
      event: {
        type: "info",
        message: "Help",
        links: [{ url: "https://example.invalid/help", headers: {} }],
      },
    },
    { kind: "notice", ...operation, event: { type: "device_code", userCode: "CODE" } },
    { kind: "notice", ...operation, event: { type: "unknown" } },
    { kind: "outcome", ...operation, result: { status: "accepted", operationId: "unexpected" } },
  ])("rejects malformed $kind notifications", (event) => {
    expect(zcodePiProviderAuthEventSchema.safeParse(event).success).toBe(false);
  });
});
