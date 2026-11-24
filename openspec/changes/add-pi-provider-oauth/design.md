# Design

## Context

See proposal.md for motivation and the spec delta for user-visible behavior. PiCode's local Pi Host owns the `ModelRuntime` and agent directory; the existing PiCode account OAuth service is a separate identity system. The installed Pi 1.5.x runtime exposes provider metadata, `checkAuth`, `login`, and `logout`. Pi login accepts an `AuthInteraction` with prompt and notify callbacks, and the runtime persists credentials itself.

The existing `interaction/requestUserInput` route is session-bound: its schema requires `sessionId`, and its pending state is keyed by workspace, session, and request ID. Pi model login is a settings operation owned by the local Host, so it must not create a synthetic session or reuse the session user-input registry.

## Goals / Non-Goals

**Goals:**
- Reuse Pi provider auth, credential storage, and refresh behavior.
- Let Desktop settings display Pi auth prompts/events and return prompt answers to the local Host.
- Keep one pending login operation owner in the local Pi Host and reject stale/duplicate answers.
- Keep all credential material inside Pi's agent directory and runtime.

**Non-Goals:**
- Change PiCode account OAuth or provider API-key management.
- Implement provider-specific OAuth flows in PiCode.
- Support Web or remote Host authorization in this change.
- Expose credential contents to the renderer.

## Decisions

- **Pi runtime owns authentication.** Host operations use `ModelRuntime` provider metadata, auth status, `login`, and `logout`. Pi's runtime remains responsible for credential persistence and request-time token refresh. This avoids duplicating provider logic in PiCode's account OAuth adapters.
- **The built-in CJS agent registers statically bundled OAuth flows before creating Pi runtime resources.** Pi's provider definitions defer OAuth flow imports through a runtime-relative variable import, while the single-file Desktop agent does not ship those source-relative modules beside its entrypoint. `ensurePiSdk` registers Pi's statically bundled loader set before the built-in runtime serves auth operations. A separately loaded global Pi SDK continues using its own runtime imports.
- **The local Host owns each login operation.** Start returns the accepted operation ID before the first interaction is delivered. Desktop subscribes before starting and can cancel using that ID even while Pi is waiting for the provider and has issued no prompt. If Settings closes or changes target before start is acknowledged, send cancellation to the original owner as soon as the ID arrives. Bind the operation to the initiating local attachment. Closing that attachment or shutting down the Host aborts pending operations. Within one Host, reject a second OAuth login or logout for the same provider while a credential operation is settling.
- **Use a dedicated workspace-scoped reverse interaction route.** The renderer initiates auth through the existing local settings service using the selected workspace target. The Host routes prompt/event requests and responses by resolved workspace identity plus operation/request ID. It does not use `pendingUserInputs`, session events, or synthetic sessions. Unknown, duplicate, stale, or wrong-workspace responses cannot settle an operation.
- **Keep credential values and authorization payloads out of diagnostics.** Allowlist the fields crossing the protocol and render provider instructions as plain text. Map SDK failures to safe user-facing outcomes without serializing raw exceptions, causes, credential objects, or upstream response bodies. Send prompt answers only to the owning operation. Exclude auth interaction payloads, including URLs, device codes, and answers, from protocol traces, application logs, telemetry, and persisted UI state across all hops.
- **Represent Pi interaction types explicitly.** Map text, secret, select, and manual-code prompts and info, auth-url, device-code, and progress events to strict protocol unions. A Pi prompt-level abort dismisses only that prompt, such as when a browser callback arrives before the user submits a manual code. User cancellation aborts the whole operation. Report unsupported variants as a safe actionable error.
- **Let Pi decide whether credential writes committed.** Cancellation requests abort Pi and clear pending prompts, then wait for the runtime's result. Pi can finish a write that started before the abort. `CredentialSynchronizationError` also distinguishes a completed credential mutation from a subsequent failure to update availability. In either committed case, report the resulting credential state and surface a safe refresh error if needed. Reread Pi's status and refresh the model catalog after writes. Keep the same-provider admission guard until settlement to prevent logout followed by a late login write.
- **Limit credential mutations to OAuth.** Pi stores one credential per provider. List Pi-reported methods and distinguish stored OAuth from API-key or environment access. Offer logout only for stored OAuth. Check the actual credential type inside Pi's existing storage transaction so another window or Pi process cannot change the slot between the status read and the OAuth write. The Host supplies a guarded Pi credential store through `ModelRuntime.create`; Pi still owns file locking, persistence, and refresh. A `models.json` or environment API key can continue to provide access after OAuth logout. Same-provider operation admission applies within one PiCode Host.

## State and Event Order

```text
Desktop Settings      Services/Protocol       Local Pi Host         Pi ModelRuntime
      |                        |                     |                       |
      | start login            |                     |                       |
      |----------------------->|-------------------->| create operation     |
      |<-----------------------|<--------------------| accepted + ID         |
      | activate                |                     |                       |
      |----------------------->|-------------------->| start Pi login        |
      |                        |                     |---------------------->|
      |                        |<--------------------| prompt/event          |
      |<-----------------------|                     |                       |
      | answer/cancel          |                     |                       |
      |----------------------->|-------------------->| resolve prompt       |
      |                        |                     |---------------------->|
      |                        |<--------------------| complete/fail         |
      |<-----------------------|                     |                       |
```

Prompt request IDs are unique within an operation. Check the initiating local attachment, resolved workspace identity, operation ID, and request ID before accepting a response. Cancellation immediately invalidates outstanding prompts. Final settlement clears the remaining operation state and reports Pi's actual credential result when the attachment can still receive it.

## Risks / Trade-offs

- [Renderer or service disconnect can leave the authorization page open] -> Abort through the owning attachment lifecycle and discard subsequent responses. A reopened Settings view reads status from Pi.
- [A provider can emit links/device codes and then request manual input] -> Keep event and prompt messages distinct and ordered within the operation; let Pi control provider flow.
- [Workspace changes while Settings is open] -> Bind every request and response to the resolved workspace identity and discard results for a stale target.
- [Some providers expose both API-key and OAuth methods] -> Present exactly the methods Pi reports; do not infer authentication type from provider names.

## Migration Plan

No credential migration is expected. Existing Pi credentials remain in Pi's agent directory. Existing PiCode account credentials and `models.json` API keys remain unchanged. Rollback removes the new Host/protocol/UI operations and does not delete Pi-managed credentials.
