import { definePluginGui } from "@picode/plugin-sdk";

// The returned entries go in .picode-plugin/plugin.json. The reader never accepts a session ID.
export const observer = definePluginGui({surfaces:[{
  id:"observer",title:"Session activity",slot:"workspace.sidePane.tab",scope:"session",
  page:{entry:"ui/index.html"},runner:"runner.mjs",
  capabilities:["session.status.read","session.read"],
  subscriptions:["session.status.changed","session.history.changed"],
  actions:[{id:"readStatus",title:"Read status",access:"read",requires:["session.status.read"]}],
}]});
export const probeSurfaces = definePluginGui({surfaces:[
  {id:"sdk-page",title:"SDK availability",slot:"workspace.sidePane.tab",scope:"workspace",page:{entry:"sdk/index.html"},capabilities:["platform.select-file"]},
  {id:"legacy-page",title:"Legacy page",slot:"workspace.sidePane.tab",scope:"workspace",page:{entry:"legacy/index.html"}},
]}).contributions.entries;
