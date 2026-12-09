# Field evidence
A native one-shot tool and a same-package isolated page. No MCP, external service or privileges of another plugin are required. The second field accepts an image without any text. The page never receives image bytes, local paths or a submit ticket.

From the PiCode checkout, run `node apps/picode-cli/packages/bootstrap/test/pack-field-evidence.mjs D:/tmp/field-evidence.zip` after building `@picode/plugin-sdk`. Import the resulting ZIP using the local plugin installer, enable it for a local workspace, then review the two session grants. A desktop or paired Web client must be attached; use an eligible ordered visual model for images. For text-only interaction, approve respond without images. Do not install the source folder without first bundling the browser entry.

To attach the same page to an existing Pi tool instead, replace **both** `entry` and `tool` with `"registeredTool": "your_registered_name"`, keep the same `surfaceId`, and use `getToolInteraction(ctx)` in that tool’s actual execute callback. See the SDK guide; ordinary work can continue when interaction access is denied.
