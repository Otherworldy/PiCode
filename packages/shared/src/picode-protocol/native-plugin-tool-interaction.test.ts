import { describe, it, expect } from "vitest";
import {
  toolInteractionRequestSchema,
  toolInteractionAnswerSchema,
} from "./native-plugin-tool-interaction.js";
import { toolInteractionAnswerSchema as v4Answer } from "../picode-protocol-v4/index.js";
describe("shared and V4 interaction wire contracts", () => {
  it("uses one validator without teaching legacy confirmation about images", () => {
    expect(v4Answer).toBe(toolInteractionAnswerSchema);
    expect(
      toolInteractionRequestSchema.safeParse({
        version: 1,
        title: "资料",
        fields: [{ id: "pic", label: "截图", accepts: ["image"] }],
      }).success,
    ).toBe(true);
    expect(v4Answer.safeParse({ status: "submitted", answers: [] }).success).toBe(true);
    expect(v4Answer.safeParse({ status: "cancelled", answers: [] }).success).toBe(false);
    expect(v4Answer.safeParse({ confirmed: true }).success).toBe(false);
  });
});

it("only a scoped review draft or bounded upload can reach page control, never a raw image or confirm", async()=>{
  const {zcodeNativePluginPageTargetSchema}=await import("./native-plugin-page.js");
  const frame={kind:"interactionPage",workspace:{workspacePath:"W"},instanceId:"I"};
  expect(zcodeNativePluginPageTargetSchema.safeParse({...frame,intent:{op:"read"}}).success).toBe(true);
  expect(zcodeNativePluginPageTargetSchema.safeParse({...frame,intent:{op:"confirm",trusted:true}}).success).toBe(false);
  expect(zcodeNativePluginPageTargetSchema.safeParse({...frame,intent:{op:"review",submissionKey:"my_key",answer:{status:"submitted",answers:[{fieldId:"a",images:["C:/file.png"]}]}}}).success).toBe(false);
});
