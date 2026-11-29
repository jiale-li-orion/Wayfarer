import fs from "node:fs/promises";
import path from "node:path";
import type { Endpoints } from "../adapters/registry";
import { pathApi } from "../shared/paths";
import type { Ref } from "../shared/types";

export type Service = {id:string;name:string;root:Ref; baselines?:{ref:Ref;label:string}[]};
/** A UI-host catalog shared by all maps. Enumerating names never contacts a machine. */
export class InferenceServices {
  constructor(private directory:string,private endpoints:Endpoints) {}
  async list():Promise<Service[]> {
    const file=path.join(this.directory,"inference-services.json");
    try {
      if ((await fs.stat(file)).size>128*1024) throw Error("推理服务清单过大");
      const items=JSON.parse(await fs.readFile(file,"utf8"));
      if(!Array.isArray(items)||items.some(s=>!s?.id||!s.name||!s.root?.endpoint||!s.root?.path))throw Error("推理服务清单格式无效");
      return items;
    }catch(error:any){if(error.code==="ENOENT")return [];throw error;}
  }
  async resolve(id:string) {
    const service=(await this.list()).find(s=>s.id===id);
    if(!service)throw Error("推理服务未登记");
    const {root}=service,endpoint=this.endpoints.get(root.endpoint),api=pathApi(endpoint.config);
    const file=api.join(root.path,"latest.json");
    let ref:Ref|undefined;
    try {
      const stat=await endpoint.call("stat",{path:file});
      if(stat.kind!=="file"||stat.size>4096)throw Error("服务最近记录格式无效");
      const body=await endpoint.call<string>("read",{path:file,offset:0,length:stat.size});
      const {runId}=JSON.parse(Buffer.from(body,"base64").toString("utf8"));
      if(typeof runId!=="string"||!/^[-a-zA-Z0-9_]{1,128}$/.test(runId))throw Error("服务运行编号无效");
      ref={endpoint:root.endpoint,path:api.join(root.path,"runs",runId,"profile.json")};
    }catch(error:any){if(!/ENOENT|FileNotFound|cannot find|找不到/i.test(String(error)))throw error;}
    const files=[...(ref?[{ref,label:"最近一次"}]:[]),...(service.baselines??[])];
    return {id,name:service.name,files:files.map(f=>({...f,project:service.name,runId:id})),ref:files[0]?.ref};
  }
}
