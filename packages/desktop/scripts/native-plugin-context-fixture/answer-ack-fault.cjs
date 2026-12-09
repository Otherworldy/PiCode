// Test-only transport fault. Never change the envelope or tell the client an ACK succeeded.
const {BufferReader,deserialize,VSBuffer} = require("@picode/rpc");
let armed = false;
let receipts = [];
let completed;
function decode(value) {
  if (!(value instanceof Uint8Array)) return;
  const reader=new BufferReader(VSBuffer.wrap(value));
  const header=deserialize(reader);
  if(!Array.isArray(header))return;
  return {header,body:()=>deserialize(reader)};
}
exports.arm = () => {armed=true;receipts=[];completed=Promise.withResolvers();};
exports.status = async () => {
  let timer;
  try {
    return await Promise.race([completed.promise,new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(Error("No duplicate answer ACK; received: "+receipts.join(","))),12000);
    })]);
  } finally {clearTimeout(timer);}
};
exports.wrap = (port) => {
  const listeners=new Map();
  let submission;
  return {
    start:()=>port.start(), close:()=>{submission=undefined;port.close();},
    postMessage(value){
      if(armed && !submission){
        const frame=decode(value);
        if(frame?.header[0]===100 && frame.header[3]==="sendConversationCommandV4"){
          const cmd=frame.body()?.[0]?.envelope;
          if(cmd?.type==="resolveInteraction" && cmd.payload?.answer?.toolInteraction){
            armed=false;
            submission={id:frame.header[1],bytes:value};
          }
        }
      }
      port.postMessage(value);
    },
    addEventListener(_type,fn){
      const listener=event=>{
        const frame=submission && decode(event.data);
        if(frame?.header[0]===201 && frame.header[1]===submission.id){
          receipts.push(frame.body()?.status);
          if(submission.bytes){
            const bytes=submission.bytes;submission.bytes=undefined;
            // 第一份真实应答已丢弃；在同一配对连接重试完全相同的命令，不模拟用户再次确认。
            port.postMessage(bytes);
            return;
          }
          submission=undefined;completed.resolve([...receipts]);
        }
        fn(event);
      };
      listeners.set(fn,listener);port.on("message",listener);
    },
    removeEventListener(_type,fn){
      const listener=listeners.get(fn);if(listener)port.off("message",listener);listeners.delete(fn);
    },
  };
};
