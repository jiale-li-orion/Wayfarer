import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const [template, out] = process.argv.slice(2);
if (!template || !out) throw Error("Usage: node testing/workloads/sweep.mjs template.json output-directory");
await mkdir(out);
const base=JSON.parse(await readFile(template,"utf8"));
const results=[];
for(const concurrency of [1,2,4,8,16,32]){
  const name="c"+concurrency;
  const manifest=path.join(out,name+".input.json");
  const report=path.join(out,name+".json");
  const config={...base,arrival:"closed",clients:concurrency,transferConcurrency:concurrency};
  await writeFile(manifest,JSON.stringify(config,null,2)+"\n",{flag:"wx"});
  execFileSync(process.execPath,["--import","tsx","testing/workloads/transfer.ts",manifest,report],
    {stdio:"inherit",timeout:config.deadlineMs+10000});
  const row=JSON.parse(await readFile(report,"utf8"));
  results.push({concurrency,report:path.basename(report),outcomes:row.outcomes,throughputBytesPerSecond:row.throughputBytesPerSecond,
    endToEnd:row.endToEnd,queue:row.queue,service:row.service,resources:row.resources});
}
await writeFile(path.join(out,"curve.json"),JSON.stringify(results,null,2)+"\n",{flag:"wx"});
