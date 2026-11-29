import test from "node:test";
import assert from "node:assert/strict";
import {parseRunProfile,RunProfiles} from "../src/core/runProfiles";
import type {Endpoints} from "../src/adapters/registry";

test("summary and page reads are independent; final page uses the same run",async()=>{
  const header={version:1,runId:"r",project:"p",dataset:"fixture",commit:"v",label:"test",samples:1,durationMs:24,
    nodes:[{endpoint:"node",label:"client",stages:[]}],inference:{detailCount:101,outputTokens:230,cache:"miss",secret:"private"}};
  const files=new Map<string,string>([["/r/profile.json",JSON.stringify(header)],["/r/requests-00001.json",JSON.stringify([{id:"101",decodeMs:3,prompt:"private"}])]]);
  const paths:string[]=[];
  const endpoint={config:{kind:"local"},call:async(method:string,args:any)=>{
    paths.push(args.path);const b=Buffer.from(files.get(args.path)!);
    return method==="read"?b.toString("base64"):{kind:"file",size:b.length};
  }};
  const profiles=new RunProfiles({get:()=>endpoint} as unknown as Endpoints,"/unused");
  const ref={endpoint:"node",path:"/r/profile.json"};
  const summary=await profiles.read({ref});
  assert.equal(paths.length,2);assert.equal(summary.inference?.outputTokens,230);
  assert.equal(summary.inference?.secret,undefined);
  const detail=await profiles.read({ref,view:"requests",offset:100});
  assert.equal(detail.next,undefined);assert.deepEqual(detail.requests,[{id:"101",decodeMs:3}]);
  const legacy={...header,inference:undefined};
  assert.equal(parseRunProfile(JSON.stringify(legacy)).inference,undefined);
});
