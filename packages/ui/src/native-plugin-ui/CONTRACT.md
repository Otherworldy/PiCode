# native-plugin-ui

Host-native declarative renderer for PiCode plugin views. Layers `domain → components`; public entries are
`index.ts` and `contract.ts`.

The node model mirrors `@picode/plugin-sdk` native-ui v1: `text`, `status`, `list`, `table`, `log`, `form`,
`button`. The host validates the declared tree before mounting; this module renders it and nothing else. It
never renders plugin HTML, scripts, inline styles or markup outside that model, and it does not fall back to
the MCP Apps page renderer (`plugin-ui`).

## Node catalog

Limits are the host-side `PLUGIN_UI_LIMITS`; anything outside them is rejected before mounting (never clipped
here). The renderer switches on `type` only — there is no default branch.

| Node     | Declared shape (`PluginUiNode`)                                  | Component / DOM                                                                                                                  | Range                                                                                   |
| -------- | ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `text`   | `{ type, text }`                                                 | `NativePluginUiNodeView` → `<p>` with `whitespace-pre-wrap break-words`                                                          | `text` ≤ 500 chars                                                                      |
| `status` | `{ type, label, tone?: "neutral"｜"info"｜"warning"｜"danger" }` | inline `<span>` badge; `tone` maps to `border-*` / `bg-*` / `text-*` semantic tokens                                             | `label` ≤ 500 chars                                                                     |
| `list`   | `{ type, items }`                                                | `<ul>` / `<li>`; items rendered recursively                                                                                      | ≤ 32 items, tree depth ≤ 4                                                              |
| `table`  | `{ type, columns, rows }`                                        | horizontally scrollable box + `<table>`, header cells with `scope="col"`                                                         | ≤ 8 columns, ≤ 32 rows, cells ≤ 500 chars, every row matches the column count           |
| `log`    | `{ type, lines }`                                                | `role="log"`, `max-h-48` scroll area, monospace                                                                                  | ≤ 50 lines                                                                              |
| `form`   | `{ type, fields, submitAction, submits?, textField? }`           | `NativePluginUiForm`: `Label` + `Input` (text/number share a text input with `inputMode="decimal"`), `Checkbox`, submit `Button` | ≤ 16 fields, stable `id`, `title` ≤ 200 chars, `submitAction` must be a declared action |
| `button` | `{ type, title, action, submits?, text? }`                       | `NativePluginUiButton` → shadcn `Button variant="outline"` plus the visible blocked reason                                       | `title` ≤ 200 chars, `action` must be a declared action                                 |

Whole tree ≤ 64 nodes and ≤ 32 declared actions; the serialized `viewJson` also stays under the protocol
256 000-character bound. Every action is rendered from the snapshot's authorized set only — the catalog says
nothing about consent.

## Invariants

- **Derived view, no domain owner.** The renderer receives one already-authorized snapshot. It keeps no
  store, cache, subscription or service handle, and never reads workspaces, sessions, settings or plugins
  itself. A new snapshot replaces the previous one; nothing in this module is a source of business truth.
- **One explicit call per gesture.** `onInvoke` is a typed callback (`actionId` + normalized form values) and
  is called only from a click or form submit handler whose native event is trusted (`nativeEvent.isTrusted`).
  Rendering never invokes it, untrusted or programmatic events never reach the host, and mount/unmount never
  invokes it. There is no timer, retry, queue or re-delivery here.
- **Consent is host-issued.** `allowedActions` is the snapshot's authorized action set. Any action outside it
  keeps its declared title but renders disabled with a visible reason; the renderer must not call `onInvoke`
  for it and must not widen the set from the tree itself.
- **Single flight.** One invocation may be pending for the whole view. While pending, every action is blocked
  (no double submit of a form or a button). A settlement whose `actionId` does not match the pending action is
  stale and is dropped, so a late frame cannot overwrite a newer interaction.
- **Form state is client-local.** A select may declare `optionsBy` referencing an earlier independent select in the same form. Its option map is indexed by the source field's resolved value. An explicit source change clears the dependent draft value. Draft values live in the component, are normalized to declared fields and
  declared field types only, and are dropped on unmount. Empty numeric fields are omitted rather than sent as
  a fabricated `0`. Successful submissions are not written anywhere by this module; the plugin's next
  authorized snapshot is the only way the view changes.
- **Root collapsible preferences are client-local.** For a session-scoped `session.capsule.section`, a root
  `collapsible` may opt in with `persistKey`. The GUI host derives a storage key from the workspace,
  session, plugin, contribution, and declared key. The renderer reads it on mount and writes only when
  the user toggles the section. Missing or unavailable storage falls back to `defaultOpen`. Plan/progress
  updates do not write this preference, and it is not synchronized across devices.
- **Failure is reported, not repaired.** `error` and `rejected` results render a host-localized message plus
  the stable host error code. The renderer does not retry, does not roll back and does not keep an optimistic
  result.
- **Accessibility is structural.** Native `button`, `label`/`input`, `table` with `scope` headers, live regions
  for pending/failure, and `text-ui-*` typography per `DESIGN.md`. No interaction is reachable only by pointer.
