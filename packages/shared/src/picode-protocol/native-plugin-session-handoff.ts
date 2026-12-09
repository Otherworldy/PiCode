import {z} from "zod";
import {guiId as id,guiContributionId as cid,zcodeNativePluginGuiWorkspaceSchema as workspace} from "./native-plugin-gui-target.js";
const target={pluginId:id,contributionId:cid,viewId:id,method:cid,offerId:z.uuidv4()};
export const inspectSessionHandoffs=z.strictObject({kind:z.literal("inspectSessionHandoffs"),workspace,sessionId:id});
export const handoffSession=z.strictObject({kind:z.literal("handoffSession"),workspace,sessionId:id,...target,commandId:z.uuidv7()});
export const sessionHandoffs=z.strictObject({status:z.literal("sessionHandoffs"),entries:z.array(z.strictObject(target)).max(256)});
