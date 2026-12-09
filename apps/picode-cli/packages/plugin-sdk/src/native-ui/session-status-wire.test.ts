import assert from "node:assert/strict";
import test from "node:test";
import { parsePluginUiRunnerChildFrame as child, parsePluginUiRunnerHostFrame as host } from "./runner-wire.js";
test("status frames cannot carry a target, receipt, text or execution state", () => {
  const frame = {type:"hostSessionStatusEvent",version:1,id:"status:1",sequence:1,payload:{revision:1}};
  assert.deepEqual(host(frame).frame, frame);
  for(const payload of [{revision:1,state:"completed"}, {revision:1,sessionId:"other"}, {revision:0}]) assert.ok(host({...frame,payload}).problem);
  assert.ok(child({type:"ready",version:1,sessionStatusEvents:false}).problem);
  const ack = {type:"hostSessionStatusEventAck",id:"status:1",sequence:1,version:1};
  assert.deepEqual(child(ack).frame,ack);
  assert.ok(child({...ack,result:"ok"}).problem);
});
