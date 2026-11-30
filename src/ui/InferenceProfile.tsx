import React, {useEffect,useState} from "react";

export function InferenceProfile({shown,call}:{shown:any;call:(method:string,args:any)=>Promise<any>}) {
  const [offset,go]=useState<number>(),[page,set]=useState<any>(),[failure,fail]=useState("");
  const [selected,select]=useState<string>();
  const info=shown.inference;
  useEffect(()=>{
    let active=true;
    set(undefined);fail("");select(undefined);
    if(offset!=null)call("runProfile",{ref:shown.ref,view:"requests",offset}).then(
      value=>{if(active)set(value)},error=>{if(active)fail(String(error))});
    return ()=>{active=false};
  },[shown.ref.endpoint,shown.ref.path,offset,call]);
  const stats=[
    ["整卡显存峰值",info.gpuPeakBytes==null?undefined:info.gpuPeakBytes/2**20,"MiB"],["模型进程工作集峰值",info.serverPeakRss==null?undefined:info.serverPeakRss/2**20,"MiB"],["模型",info.model,""],["后端",info.backend,""],["并发槽",info.parallelSlots,""],["会话加载",info.sessionReadyMs,"ms"],
    ["界面全程",info.uiTotalMs,"ms"],["首字显示",info.uiFirstTextMs,"ms"],["正文阶段",info.bodyMs,"ms"],
    ["模型请求",info.requests,"次"],["生成",info.outputTokens,"token"],["用量缺测",info.unknownTokenRequests,"次"],
    ["成品缓存",({hit:"命中",miss:"未命中"} as Record<string,string>)[info.cache],""],
    ["特化匹配",info.eligibleNodes,"个节点"],["已丢弃",info.dropped || undefined,"条"]
  ];
  const rows:any[]=page?.requests??[], slots=[...new Set(rows.map(r=>r.slot).filter(x=>x!=null))].sort((a,b)=>a-b);
  const placed=rows.filter(r=>r.offsetMs!=null && r.durationMs!=null);
  const end=Math.max(1,...placed.map(r=>r.offsetMs+r.durationMs));
  const row=rows.find(r=>r.id===selected);
  return <section className="performance-card"><h2>推理表现</h2><div className="stage-summary">
    {stats.filter(([,v])=>v!=null).map(([label,v,unit])=><span key={label}>{label} <strong>{typeof v==="number"?v.toLocaleString(undefined,{maximumFractionDigits:1}):v} {unit}</strong></span>)}
    </div>{info.detailCount>0 && <><button onClick={()=>go(offset==null?0:undefined)}>{offset==null?"查看请求":"收起请求"} · {info.detailCount}</button>
    {page && <><p>{info.requestClock} · 请求 {offset!+1}–{offset!+rows.length}</p>
    {slots.map(slot=><div className="performance-bar-row" key={slot}><span>槽 {slot}</span><div style={{position:"relative",height:14}}>
    {placed.filter(r=>r.slot===slot).map(r=><button aria-label={"请求 "+r.id} title={"请求 "+r.id} key={r.id} onClick={()=>select(r.id)}
    style={{position:"absolute",padding:0,minWidth:1,height:12,left:(100*r.offsetMs/end)+"%",width:(100*r.durationMs/end)+"%",background:"var(--vscode-charts-blue)"}} />)}</div></div>)}
    <select aria-label="选择请求" value={selected??""} onChange={e=>select(e.target.value)}><option value="">选择请求</option>{rows.map(r=><option key={r.id} value={r.id}>{r.id}</option>)}</select>
    {row && <p>{[["提示处理",row.prefillMs,"ms"],["生成",row.decodeMs,"ms"],["生成量",row.decodeTokens,"token"],["排队",row.queueMs,"ms"],["客户端或槽位耗时",row.durationMs,"ms"],["父片段",row.parent,""],["来源",row.reason,""]].filter(([,v])=>v!=null).map(([k,v,u])=>k+" "+(typeof v==="number"?v.toFixed(1):v)+" "+u).join(" · ")}</p>}
    {offset!>0&&<button onClick={()=>go(offset!-100)}>上一页</button>}{page.next!=null&&<button onClick={()=>go(page.next)}>下一页</button>}</>}{failure&&<p role="alert">{failure}</p>}</>}</section>;
}
