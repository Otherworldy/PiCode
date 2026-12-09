import {randomUUID} from "node:crypto";
// 宿主展示确认时冻结附件、安装和授权代次，不把插件拿到的裸会话 ID 当作手势。
const OFFER_MS=300_000,MAX_OFFERS=4096;
export class HandoffOffers{
 private readonly offers=new Map<string,{key:string;until:number;valid:()=>boolean}>();
 constructor(private readonly now=Date.now){}
 issue(parts:readonly string[],valid:()=>boolean){
  const id=randomUUID();while(this.offers.size>=MAX_OFFERS)this.offers.delete(this.offers.keys().next().value!);
  this.offers.set(id,{key:JSON.stringify(parts),until:this.now()+OFFER_MS,valid});return id;
 }
 take(id:string,parts:readonly string[]){
  const offer=this.offers.get(id);if(!offer||offer.key!==JSON.stringify(parts))return false;
  this.offers.delete(id);return offer.until>this.now()&&offer.valid();
 }
 clear(){this.offers.clear();}
}
