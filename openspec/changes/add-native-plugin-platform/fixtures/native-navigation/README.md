# Task 2.1 native navigation ZIP fixture

Both `app.navigation` and `workspace.navigation` declare `pageContributionId: "target-page"` and lead to the same `app.page` in this manifest. Only the page declares `app.client.read`, the Host's page display grant. Navigation contributes menu metadata only. The ZIP contains no MCP configuration, runner, or actions; it does not change catalog support.

## Build and verify

From the repository root, with Python 3 and the workspace dependencies installed:

```bash
python openspec/changes/add-native-plugin-platform/fixtures/native-navigation/build.py D:/tmp/picode-native-acceptance/navigation/native-navigation-probe-1.0.0.zip
node --import tsx --test openspec/changes/add-native-plugin-platform/fixtures/native-navigation/manifest.test.mjs apps/picode-cli/packages/plugin-sdk/src/native-ui/parse-navigation.test.ts apps/picode-cli/packages/plugin-sdk/src/contributions/parse.test.ts
```

The builder prints the ZIP's SHA-256 and uses fixed entry order, LF line endings, and fixed ZIP timestamps. The v1.0.0 ZIP has SHA-256 `ceac0f11b8c465d37904bd9a432f3a971fac87f9bd8e3719196724d62e1d409a`. The fixture test reads the generated ZIP, checks its CRCs and exact file list, and validates its manifest with the current SDK source (no prebuilt `dist` needed).

## Product acceptance

1. In a Desktop window on a local test workspace, go to **Plugin Marketplace > Installed > Install from local > ZIP file** and select the ZIP above. Check that the review lists `app.client.read` and choose **Install & grant**. Verify the `native-navigation-probe` plugin is enabled and that `app.client.read` is granted in its installed details. The general capability catalog can still say the capability is unavailable; the grant is what controls isolated page display.
2. Pair Web with that same Desktop window, open the same workspace with an existing session on both clients, and use a narrow viewport for Web (e.g. 390 x 844). Use the product-generated pairing address as-is. Do not install a second copy for Web or use a mock page service.
3. In each client's workspace header, open **Plugin pages**. For this plugin, verify that `ZIP Navigation Target`, `ZIP App Navigation`, and `ZIP Workspace Navigation` are all present and that the menu itself opens no iframe.
4. On Desktop, select `ZIP App Navigation`; on Web, select `ZIP Workspace Navigation`. Each should open one `ZIP Navigation Target` view and show `Page script loaded` inside its iframe. Click `Increment` once and check for `Count: 1`. Neither navigation entry's static `view` text should appear. To check focus/reuse without closing the view, use Playwright: call `getByTestId("native-plugin-page-launcher").press("Enter")`, then `press("Enter")` on the other navigation item below. The full-screen view covers the launcher for pointer input. Assert that the existing view regains focus, the iframe DOM node is unchanged, and the counter still says `Count: 1`.
5. Click the host close button on each client and verify the view and iframe disappear. Reopen from the other entry and verify the counter starts at `0`; click `Close page` inside the iframe and verify it closes the host view too. If collecting control-call evidence, expect one `open` for `target-page`, no second `open` on focus/reuse, and one `close` per opened view. Do not record instance IDs, tokens, or iframe URLs.
6. In Desktop installed details, revoke `app.client.read` only. Open a fresh launcher menu on Desktop and on paired Web; all three items for this plugin must be absent. Grant it again in the same details, then reopen the menu on both clients and verify all three return. Reconnect paired Web and verify the entries can be listed and opened again without restoring an old view.

Product selectors (`data-testid` values):

```text
picode-plugin-install-local-file
picode-plugin-install-review-dialog
picode-plugin-install-review-install-grant
plugin-ui-capability-app.client.read
plugin-capability-revoke-app.client.read
plugin-capability-grant-app.client.read
native-plugin-page-launcher
native-plugin-page-item:native-navigation-probe@picode-local/target-page
native-plugin-navigation-item:app.navigation:native-navigation-probe@picode-local/app-entry
native-plugin-navigation-item:workspace.navigation:native-navigation-probe@picode-local/workspace-entry
native-plugin-page-view
native-plugin-page-frame
native-plugin-page-close
```

These are acceptance steps, not a record of Desktop or paired Web results.
