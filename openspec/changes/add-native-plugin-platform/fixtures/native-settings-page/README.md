# `settings.page` installed ZIP fixture

The fixture declares an app-scoped `settings.page` and an `app.page`, each with the `app.client.read` display grant. Its manifest also declares a `region` setting and a sensitive `token` setting.

From the repository root, build the ZIP with Python 3.

```bash
python openspec/changes/add-native-plugin-platform/fixtures/native-settings-page/build.py D:/tmp/picode-native-acceptance/settings-page/native-settings-page-probe.zip
```

The v1.0.0 ZIP has SHA-256 `e7a86935f309654fd4cab9641038ea85fe80abb00f037237296fab7d0a79f7aa`. The builder fixes entry order, timestamps, and line endings.

## Desktop and paired Web acceptance

1. Open a local workspace in Desktop. In **Settings → Plugins → PiCode Plugins → Installed**, choose **Install from local → ZIP file** and select the ZIP. Choose **Install & grant**, verify `app.client.read` is granted, and confirm the plugin is enabled. Open its installed details and click **ZIP Settings Page**. The iframe reports **Settings page isolated**. Open the workspace's **Plugin pages** menu and verify this package contributes only **ZIP Launcher Page** there.
2. In the User configuration layer, enter `user-region` and a synthetic token in the host controls beside the iframe. Save both fields together. Reopen installed details and verify `region` shows `user-region`, the token input is empty, and the host control offers **Clear saved secret**. Check that the configuration file contains the region and omits the synthetic token.
3. In the workspace configuration layer for the same workspace, verify the region inherits the User value. Save `workspace-region` from the open settings page. In a second workspace, verify the region still inherits `user-region`. Clear the first workspace override and verify the host rereads and displays `user-region`.
4. Pair Web to the same Desktop window. Repeat steps 1–3 from the already installed entry at a narrow viewport, with just the installation step performed on Desktop. Verify files and settings are served by the same Host. Test **Close from page**, the host close button, and dismissal of the installed detail.
5. Revoke `app.client.read` on Desktop, reopen installed details on both clients, and verify the settings and launcher entries disappear. Regrant, reopen the settings page, and reconnect paired Web. Verify that a new detail selection loads a fresh page and that previous drafts or saves do not reappear.

## Automated verification

```bash
pnpm exec tsx --test apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-page-instances.test.ts
node packages/ui/test/picode-plugin-settings-page-browser.mjs
pnpm --filter @picode/bootstrap build
pnpm --filter @picode/web build
```

The CLI test exercises the installed copy, grant, settings owner, resource bounds, and closing during a pending save. The browser fixture serves the same page source through an isolated origin and exercises the real Settings drawer with a test Host. The Desktop and paired Web steps above are the product acceptance procedure.
