import type { AuthEvent, AuthInteraction, AuthPrompt, LoginOptions } from "@earendil-works/pi-ai";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import {
  isPiOAuthCredentialConflict,
  type createPiOAuthCredentialStore,
} from "./pi-oauth-credential-store.js";
import { piCoding } from "./pi-sdk.js";

export type PiProviderAuthRuntime = Pick<ModelRuntime, "listCredentials" | "login" | "logout"> & {
  getProviders(): readonly {
    id: string;
    name: string;
    auth: { apiKey?: { name: string }; oauth?: { name: string; loginLabel?: string } };
  }[];
  getProviderAuthStatus(providerId: string): { configured: boolean };
  refresh?: ModelRuntime["refresh"];
};

export interface PiProviderAuthStatus {
  providerId: string;
  name: string;
  methods: { type: "api_key" | "oauth"; name: string }[];
  configured: boolean;
  storedCredential: "api_key" | "oauth" | null;
}

type ErrorCode =
  | "status-failed"
  | "unsupported-provider"
  | "stored-api-key"
  | "no-stored-oauth"
  | "unsupported-interaction"
  | "login-failed"
  | "logout-failed";
type Failure = { status: "error"; code: ErrorCode };
export type PiProviderAuthList = { status: "ok"; providers: PiProviderAuthStatus[] } | Failure;
export type PiProviderAuthOutcome =
  | { status: "ok"; provider?: PiProviderAuthStatus; warning?: "catalog-refresh-failed" }
  | { status: "cancelled" }
  | Failure;

class UnsupportedInteraction extends Error {}

function copyPrompt(prompt: AuthPrompt): AuthPrompt {
  const { type, message, signal } = prompt;
  switch (type) {
    case "text":
    case "secret":
    case "manual_code":
      return { type, message, placeholder: prompt.placeholder, signal };
    case "select":
      return {
        type,
        message,
        signal,
        options: prompt.options.map(({ id, label, description }) => ({ id, label, description })),
      };
    default:
      throw new UnsupportedInteraction();
  }
}

function copyEvent(event: AuthEvent): AuthEvent {
  switch (event.type) {
    case "info":
      return {
        type: event.type,
        message: event.message,
        links: event.links?.map(({ url, label }) => ({ url, label })),
      };
    case "progress":
      return { type: event.type, message: event.message };
    case "auth_url":
      return { type: event.type, url: event.url, instructions: event.instructions };
    case "device_code":
      return {
        type: event.type,
        userCode: event.userCode,
        verificationUri: event.verificationUri,
        openBrowserOnConfirm: event.openBrowserOnConfirm,
        copyCodeOnConfirm: event.copyCodeOnConfirm,
        intervalSeconds: event.intervalSeconds,
        expiresInSeconds: event.expiresInSeconds,
      };
    default:
      throw new UnsupportedInteraction();
  }
}

export function createPiProviderAuthAdapter(
  runtime: PiProviderAuthRuntime,
  options: LoginOptions = {},
  store?: Pick<ReturnType<typeof createPiOAuthCredentialStore>, "guarded" | "list">,
) {
  async function list(signal?: AbortSignal): Promise<PiProviderAuthList> {
    try {
      const entries = await (store ? store.list({ signal }) : runtime.listCredentials({ signal }));
      const credentials = new Map(entries.map(({ providerId, type }) => [providerId, type]));
      const providers = runtime.getProviders().flatMap(({ id, name, auth }) => {
        const methods: PiProviderAuthStatus["methods"] = [];
        if (auth.apiKey) methods.push({ type: "api_key", name: auth.apiKey.name });
        if (auth.oauth)
          methods.push({ type: "oauth", name: auth.oauth.loginLabel ?? auth.oauth.name });
        if (!methods.length) return [];
        const storedCredential = credentials.get(id) ?? null;
        return [
          {
            providerId: id,
            name,
            methods,
            storedCredential,
            configured: runtime.getProviderAuthStatus(id).configured || storedCredential !== null,
          },
        ];
      });
      return { status: "ok", providers };
    } catch {
      return { status: "error", code: "status-failed" };
    }
  }

  async function mutate(
    providerId: string,
    operation: "login" | "logout",
    interaction?: AuthInteraction,
  ): Promise<PiProviderAuthOutcome> {
    const signal = interaction?.signal ?? new AbortController().signal;
    const before = await list(signal);
    if (signal?.aborted) return { status: "cancelled" };
    if (before.status !== "ok") return before;
    const provider = before.providers.find((item) => item.providerId === providerId);
    if (!provider) return { status: "error", code: "unsupported-provider" };
    if (operation === "login") {
      if (!provider.methods.some((method) => method.type === "oauth") || !interaction)
        return { status: "error", code: "unsupported-provider" };
      if (provider.storedCredential === "api_key")
        return { status: "error", code: "stored-api-key" };
    } else if (provider.storedCredential !== "oauth") {
      return { status: "error", code: "no-stored-oauth" };
    }
    let refreshFailed = false;
    let unsupported = false;
    function mapInteraction<T>(copy: () => T): T {
      try {
        return copy();
      } catch (error) {
        if (error instanceof UnsupportedInteraction) unsupported = true;
        throw error;
      }
    }
    async function changeCredential() {
      if (interaction) {
        await runtime.login(
          providerId,
          "oauth",
          {
            signal,
            prompt: (prompt) => interaction.prompt(mapInteraction(() => copyPrompt(prompt))),
            notify: (event) => interaction.notify(mapInteraction(() => copyEvent(event))),
          },
          options,
        );
      } else {
        await runtime.logout(providerId, { signal });
      }
    }
    try {
      if (store) await store.guarded(providerId, operation, signal, changeCredential);
      else await changeCredential();
    } catch (error) {
      if (error instanceof piCoding().CredentialSynchronizationError) {
        // 凭据已落盘。取消只影响后续同步，用独立的刷新补齐实际目录状态。
        refreshFailed = true;
        try {
          const refreshed = await runtime.refresh?.({
            allowNetwork: false,
            providers: [providerId],
          });
          refreshFailed = !refreshed || refreshed.aborted || refreshed.errors.size > 0;
        } catch {
          // 结算仍使用落盘凭据，界面显示安全的刷新错误。
        }
      } else {
        if (isPiOAuthCredentialConflict(error)) {
          return {
            status: "error",
            code: operation === "login" ? "stored-api-key" : "no-stored-oauth",
          };
        }
        if (unsupported) return { status: "error", code: "unsupported-interaction" };
        if (signal?.aborted && error === signal.reason) return { status: "cancelled" };
        return { status: "error", code: operation === "login" ? "login-failed" : "logout-failed" };
      }
    }
    const after = await list();
    return {
      status: "ok",
      provider:
        after.status === "ok"
          ? after.providers.find((item) => item.providerId === providerId)
          : undefined,
      ...(refreshFailed || after.status === "error"
        ? { warning: "catalog-refresh-failed" as const }
        : {}),
    };
  }

  return {
    list,
    login: (providerId: string, interaction: AuthInteraction) =>
      mutate(providerId, "login", interaction),
    logout: (providerId: string) => mutate(providerId, "logout"),
  };
}
