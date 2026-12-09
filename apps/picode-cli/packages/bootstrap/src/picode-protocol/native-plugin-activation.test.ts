import assert from "node:assert/strict";
import {test} from "node:test";
import {setImmediate as tick} from "node:timers/promises";
import {WorkspaceActivationBudget} from "./native-plugin-activation.js";
test("one attempt per enabled workspace assembly, even after reconnect, failure, revocation or repeat prepare",async()=>{
 const b=new WorkspaceActivationBudget(),calls:string[]=[];
 const offer=(workspace:string,generation:string,attachment="desktop")=>b.offer({workspace,generation,attachment,plugin:"p",run:async s=>{s.throwIfAborted();calls.push(workspace+generation);throw Error("runner exited");}});
 offer("a","1");offer("a","1");await tick();offer("a","1","mobile");offer("b","1");await tick();
 b.retire(a=>a.workspace==="a");offer("a","1");await tick();assert.deepEqual(calls,["a1","b1"]);
 offer("a","2");await tick();assert.deepEqual(calls,["a1","b1","a2"]);b.dispose();offer("a","3");await tick();assert.equal(calls.length,3);
});
test("active work aborts and queued work does not block the directory or survive disposal",async()=>{
 const b=new WorkspaceActivationBudget(50);let started=0,aborted=0;
 for(let i=0;i<10;i++)b.offer({workspace:"w",generation:"g",plugin:String(i),attachment:"a",run:s=>new Promise<void>(r=>{started++;s.addEventListener("abort",()=>{aborted++;r();},{once:true});})});
 await tick();assert.equal(started,2);b.dispose();await tick();assert.equal(aborted,2);assert.equal(started,2);
});

test("disabling ends the old attempt; re-enabling gets one attempt and ordinary refresh cannot repeat it", async () => {
  const budget = new WorkspaceActivationBudget();
  const starts: string[] = [], stops: string[] = [];
  const offer = (generation: string) => budget.offer({
    workspace: "one", plugin: "indexer", attachment: "desktop", generation,
    run: signal => new Promise<void>(finish => {
      starts.push(generation);
      signal.addEventListener("abort", () => { stops.push(generation); finish(); }, { once: true });
    }),
  });
  try {
    offer("enabled-1"); await tick();
    budget.retire(a => a.workspace === "one" && a.plugin === "indexer", true);
    offer("enabled-2"); offer("enabled-2"); await tick();
    assert.deepEqual(starts, ["enabled-1", "enabled-2"]);
    assert.deepEqual(stops, ["enabled-1"]);
  } finally { budget.dispose(); }
  assert.deepEqual(stops, ["enabled-1", "enabled-2"]);
});

test("only two activations run and sixteen wait; overflow is not silently retried on refresh", async () => {
  const budget = new WorkspaceActivationBudget();
  const entered: number[] = [], release = Promise.withResolvers<void>();
  const offer = (n: number) => budget.offer({
    workspace: "one", plugin: String(n), attachment: "desktop", generation: "once",
    async run() { entered.push(n); await release.promise; },
  });
  try {
    for (let i = 0; i < 20; i++) offer(i);
    await tick(); assert.deepEqual(entered, [0, 1]);
    release.resolve(); await tick();
    for (let i = 0; i < 20; i++) offer(i);
    await tick(); assert.deepEqual(entered, Array.from({length:18}, (_,i)=>i));
  } finally { release.resolve(); budget.dispose(); }
});
