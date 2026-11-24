# plugin-host-services

Client-side adapters for the native plugin host-services intents. Public surface is
`scopedPlatformIntent.ts` (client contract) and `pluginScopedPlatformPort.ts` (execution port). There is
no store, subscription or transport here: the desktop continuous / paired-mobile replayable bridge
constructs a port per attachment and calls it.

Shared catalog and limits live in `@picode/shared` (`plugin-scoped-platform-intents`): intent IDs, client
kinds, clipboard/URL limits, the intent × client device table, the availability table, the approval rule
for external URLs and the stable result codes. This module must not restate them; it maps local ports to
`PluginScopedPlatformClientCapabilities` and forwards the shared rows.

## Invariants

- **Host resolves, client re-checks.** The only accepted target is `PluginHostResolvedTarget`, produced by
  the Host for the current authenticated attachment. There is no "plugin payload → target" entry point, and
  no URL, path, shell command or `openWith` parameter is read from a plugin frame.
- **No direct file access.** Nothing here reads, writes or lists files, calls a browser file picker, or
  accepts a path from a plugin. `open-workspace-file` hands a Host-resolved absolute path to
  `IPlatformService.openExternalFile` only after re-checking, lexically and without touching disk, that the
  path is still inside the resolved workspace root (`isWorkspaceFilePathInside`). Symlink resolution and
  install-root validation stay with the Host. `select-file` only opens an injected selector and forwards the
  picked item to the injected handover port; this module never reads the item's bytes or lists a directory.
- **Availability is probed, not assumed.** `resolvePluginScopedPlatformAvailability` reports a row per
  intent from the actual ports (clipboard port present, `openExternal`/`openExternalFile` callable) and
  the shared capability table. Missing capability yields the shared reason code; nothing is reported as
  available "because the call succeeded".
- **File selection goes through three injected ports.** Desktop selection is the existing
  `IPlatformService.selectFile()` (single file, `null` on cancel); the workspace boundary comes from the
  attachment binding (`workspaceRoot`), not from a plugin field; paired devices supply their own single-file
  selector. The handover port is the only place a selection is turned into a managed reference, so the result
  carries `{referenceId, source, displayName}` and never a path. A missing selector, boundary or handover
  makes that source unavailable — the row says `file-selection-unavailable`, nothing is picked.
- **Selection outcomes are terminal and distinct.** A closed picker is `cancelled` at stage `selection`, a
  finished pick whose handover did not complete is `cancelled` at stage `handover`, and a pick outside the
  bound workspace is rejected, not reported as success or cancel. A throwing picker is
  `file-selection-failed`; a throwing handover or a reference that fails the shared schema / source pairing is
  `file-handover-failed`. `selected` carries the Host-minted reference unchanged.
- **One explicit gesture.** `run` consumes the injected one-shot `consumeUserGesture` before every
  platform, clipboard or file-selector call. Validation failures return before the gesture is consumed, and a
  rejected gesture (or a throwing one) never reaches the port.
- **Honest receipts.** `copy-text` and `open-workspace-file` report `completed` only from the real port
  result; `open-url` reports `dispatched` because `openExternal` has no completion signal; `select-file`
  reports `selected` only from a re-validated Host reference. Failures carry a stable shared reason code. The
  optional `detail` is a client-local diagnostic and must be dropped before the result is mapped into the
  shared frame, which has no detail field; local `target-*` rejection codes collapse onto the shared
  `target-kind-mismatch`.

## Boundaries

- Desktops and paired devices differ only by injected `clientKind` (from the authenticated attachment) and
  the ports each platform actually implements; `open-workspace-file` stays a workspace-host operation and
  is never declared for mobile or standalone web.
- Unpaired requests never reach this module. The bridge derives `clientKind` from a live attachment and
  rejects unpaired callers as `client-not-paired`; a plugin-supplied device or workspace is not identity.
