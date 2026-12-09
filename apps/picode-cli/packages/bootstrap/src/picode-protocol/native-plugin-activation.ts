export const ACTIVATION_BUDGET={concurrent:2,queued:16,timeoutMs:10_000} as const;
type Attempt={workspace:string;plugin:string;generation:string;attachment:string;controller:AbortController;run:(s:AbortSignal)=>Promise<void>};

/** Admission only; the existing workspace runner executes the declared action. Never persists or retries work. */
export class WorkspaceActivationBudget{
 private readonly attempts=new Map<string,Attempt>();
 private queue:Attempt[]=[];
 private active=0;
 private closed=false;
 constructor(private readonly timeoutMs:number=ACTIVATION_BUDGET.timeoutMs){}
 offer(a:Omit<Attempt,"controller">){
   if(this.closed)return;
   const k=JSON.stringify([a.workspace,a.plugin]),previous=this.attempts.get(k);
   if(previous?.generation===a.generation)return;
   previous?.controller.abort();
   const item={...a,controller:new AbortController()};this.attempts.set(k,item);
   this.queue=this.queue.filter(v=>!v.controller.signal.aborted);
   if(this.queue.length>=ACTIVATION_BUDGET.queued){item.controller.abort();return;}
   this.queue.push(item);this.drain();
 }
 retire(matches:(a:Pick<Attempt,"plugin"|"workspace"|"attachment">)=>boolean,forget=false){
   for(const [k,a] of this.attempts)if(matches(a)){a.controller.abort();if(forget)this.attempts.delete(k);}
   this.queue=this.queue.filter(v=>!v.controller.signal.aborted);
 }
 dispose(){this.closed=true;this.retire(()=>true,true);}
 private drain(){
   while(!this.closed&&this.active<ACTIVATION_BUDGET.concurrent&&this.queue.length){
    const a=this.queue.shift()!;if(a.controller.signal.aborted)continue;
    this.active++;
    const timer=setTimeout(()=>a.controller.abort(),this.timeoutMs);timer.unref();
    void Promise.resolve().then(()=>{a.controller.signal.throwIfAborted();return a.run(a.controller.signal);}).catch(()=>{}).finally(()=>{
      clearTimeout(timer);this.active--;this.drain();
    });
   }
 }
}
