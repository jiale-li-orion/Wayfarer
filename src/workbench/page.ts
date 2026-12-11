/**
 * The Workbench page.
 *
 * Kept as one string on purpose: the page is served from loopback by the Host
 * connector, must not load anything remote, and must not need its own bundle.
 * The client only holds a camera-free list state: filter, selection and the
 * last job it looked at live in localStorage; every fact comes from the Host.
 */
export function renderWorkbench(options: { token: string; mapId: string }) {
  const boot = JSON.stringify({ mapId: options.mapId }).replaceAll("<", "\\u003c");
  return `<!doctype html>
<html lang="zh"><head><meta charset="utf-8">
<title>Workbench · ${escapeHtml(options.mapId)}</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
:root{color-scheme:light dark;--fg:#1d1d1f;--bg:#f6f7f9;--card:#fff;--line:#d8dce3;--muted:#6b7280;--accent:#2563eb;--bad:#b91c1c}
@media (prefers-color-scheme:dark){:root{--fg:#e6e8eb;--bg:#14161a;--card:#1b1e24;--line:#2c313a;--muted:#9aa3ad;--accent:#60a5fa;--bad:#f87171}}
*{box-sizing:border-box}body{margin:0;font:13px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;background:var(--bg);color:var(--fg)}
header{display:flex;gap:12px;align-items:center;padding:10px 16px;border-bottom:1px solid var(--line);background:var(--card)}
header h1{font-size:14px;margin:0;font-weight:600}
header .meta{color:var(--muted);font-size:12px}
main{display:grid;grid-template-columns:minmax(260px,320px) 1fr minmax(280px,360px);gap:12px;padding:12px;min-height:calc(100vh - 46px)}
section{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:10px;overflow:auto}
h2{font-size:12px;text-transform:uppercase;letter-spacing:.04em;color:var(--muted);margin:0 0 8px}
.card{border:1px solid var(--line);border-radius:6px;padding:8px;margin-bottom:8px}
.card.sel{border-color:var(--accent)}
.row{display:flex;justify-content:space-between;gap:8px}
.name{font-weight:600}
.muted{color:var(--muted)}
.dot{width:8px;height:8px;border-radius:50%;display:inline-block;margin-right:6px;background:var(--muted)}
.dot.on{background:#16a34a}
table{width:100%;border-collapse:collapse}
th,td{text-align:left;padding:4px 6px;border-bottom:1px solid var(--line);font-variant-numeric:tabular-nums}
tr.job{cursor:pointer}tr.job.sel td{background:rgba(37,99,235,.08)}
button{font:inherit;border:1px solid var(--line);background:transparent;color:var(--fg);border-radius:5px;padding:2px 8px;cursor:pointer}
button:hover{border-color:var(--accent);color:var(--accent)}
pre{white-space:pre-wrap;word-break:break-all;margin:6px 0 0;font-size:12px;color:var(--muted)}
.bar{height:4px;background:var(--line);border-radius:2px;overflow:hidden;margin-top:4px}
.bar>i{display:block;height:100%;background:var(--accent)}
.err{color:var(--bad)}
.status{font-size:12px;color:var(--muted)}
</style></head><body>
<header><h1>Workbench</h1><span class="meta" id="map"></span><span class="meta" id="host"></span><span class="status" id="status"></span></header>
<main>
<section><h2>机器</h2><div id="machines"></div></section>
<section><h2>作业</h2><div id="jobs"></div></section>
<section><h2>详情</h2><div id="detail" class="muted">选择一个作业</div></section>
</main>
<script>window.__workbench=${boot};</script>
<script>
(function(){
  var state=JSON.parse(localStorage.getItem("workbench.state")||"{}");
  if(!state.filter)state.filter="";
  if(!state.selected)state.selected=null;
  function save(){localStorage.setItem("workbench.state",JSON.stringify(state));}
  function el(id){return document.getElementById(id);}
  function api(method,args){
    return fetch("/api",{method:"POST",headers:{"content-type":"application/json"},
      body:JSON.stringify({method:method,args:args||{}})})
      .then(function(r){return r.json().then(function(b){
        if(!r.ok)throw new Error(b.error||r.status);return b.result;});});
  }
  function setStatus(text){el("status").textContent=text||"";}
  function pct(job){
    var p=job&&job.progress;
    if(!p||!p.total)return 0;
    return Math.max(0,Math.min(100,Math.round((p.done||0)*100/p.total)));
  }
  function stateText(s){
    return ({queued:"排队",running:"运行中",paused:"已暂停",completed:"已完成",failed:"失败",cancelled:"已取消"})[s]||s||"?";
  }
  function machines(list){
    el("machines").innerHTML=list.length?list.map(function(m){
      return '<div class="card"><div class="row"><span class="name"><span class="dot '+
        (m.online?"on":"")+'"></span>'+(m.name||m.id)+'</span><span class="muted">'+(m.kind||"")+'</span></div>'+
        '<div class="muted">'+(m.kind==="local"?"本机":(m.host||""))+' · '+(m.updated?new Date(m.updated).toLocaleTimeString():"无采样")+'</div>'+
        (m.cpu!=null?'<div class="muted">CPU '+(Math.round(m.cpu*100)/100)+' · 内存 '+Math.round((m.memory||0)/1048576)+' MiB</div>':'')+
        '</div>';}).join(""):'<div class="muted">没有端点</div>';
  }
  function jobs(page){
    var rows=(page.history||[]).concat(page.active||[]);
    el("jobs").innerHTML='<table><tr><th>作业</th><th>状态</th><th>进度</th></tr>'+rows.map(function(j){
      return '<tr class="job'+(state.selected===j.id?" sel":"")+'" data-id="'+j.id+'"><td>'+
        (j.kind||"")+'<div class="muted">'+j.id.slice(0,12)+'</div></td><td>'+stateText(j.state)+
        '</td><td>'+pct(j)+'%<div class="bar"><i style="width:'+pct(j)+'%"></i></div></td></tr>';
    }).join("")+'</table>';
    Array.prototype.forEach.call(document.querySelectorAll("tr.job"),function(tr){
      tr.onclick=function(){state.selected=tr.getAttribute("data-id");save();jobs(page);detail(state.selected);};
    });
  }
  function detail(id){
    if(!id){el("detail").innerHTML='<span class="muted">选择一个作业</span>';return;}
    api("job",{id:id,fields:["summary","errors","logs"]}).then(function(j){
      var logs=(j.logs||[]).slice(-20).map(function(l){return l.line||l;}).join("\\n");
      el("detail").innerHTML='<div class="row"><span class="name">'+(j.kind||"")+'</span><span>'+
        stateText(j.state)+'</span></div><div class="muted">'+j.id+'</div>'+
        '<div>'+pct(j)+'%<div class="bar"><i style="width:'+pct(j)+'%"></i></div></div>'+
        (j.error?'<div class="err">'+j.error+'</div>':'')+
        '<div style="margin:8px 0"><button data-a="pause">暂停</button> <button data-a="resume">继续</button> <button data-a="cancel">取消</button></div>'+
        (logs?'<pre>'+logs+'</pre>':'');
      Array.prototype.forEach.call(el("detail").querySelectorAll("button"),function(b){
        b.onclick=function(){api("jobControl",{id:id,action:b.getAttribute("data-a")})
          .then(function(){detail(id);refresh();}).catch(function(e){setStatus(String(e));});};
      });
    }).catch(function(e){el("detail").innerHTML='<div class="err">'+e+'</div>';});
  }
  function refresh(){
    api("machines").then(machines).catch(function(e){setStatus(String(e));});
    api("jobsPage",{limit:50}).then(function(page){jobs(page);}).catch(function(e){setStatus(String(e));});
  }
  function watch(){
    var source=new EventSource("/events");
    source.onmessage=function(e){
      var frame=JSON.parse(e.data);
      if(frame.event&&frame.event.type==="job"){
        refresh();
        if(state.selected&&frame.event.job&&frame.event.job.id===state.selected)detail(state.selected);
      }
    };
    source.onerror=function(){setStatus("连接中断，重连中…");};
    source.onopen=function(){setStatus("");};
  }
  api("host").then(function(host){
    el("map").textContent="地图 "+host.mapId;
    el("host").textContent="Host "+host.pid+" · "+host.generation.slice(0,8);
  }).catch(function(e){setStatus(String(e));});
  refresh();
  if(state.selected)detail(state.selected);
  watch();
})();
</script></body></html>`;
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  );
}
