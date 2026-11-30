// Optional metadata of a v1 run. Request pages are immutable siblings of its profile.
export const requestPageSize = 100;
const measures = ["bodyMs","uiTotalMs","uiFirstTextMs","uiDispatchMs","firstChunkMs",
  "serverPeakRss","gpuPeakBytes","gpuSamples","contextTokens","parallelSlots","sessionReadyMs","requests","outputTokens","detailCount","dropped","eligibleNodes","unknownTokenRequests"];
const tags = ["backend","model","variant","mode","cache","state","uiState","session","recording","requestClock"];
function numeric(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}
export function inferenceSummary(raw: unknown): Record<string, number|string> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const source = raw as Record<string,unknown>, result: Record<string,number|string> = {};
  for (const k of measures) if (numeric(source[k])) result[k]=source[k] as number;
  for (const k of tags) if (typeof source[k]==="string" && source[k].length<=160) result[k]=source[k];
  if (result.detailCount != null && !Number.isSafeInteger(result.detailCount)) throw Error("请求数应为整数");
  return result;
}
export function requestRows(raw: unknown, expected: number) {
  if (!Array.isArray(raw) || raw.length !== expected) throw Error("推理请求分页长度与概要不符");
  return raw.map(r=>{
    if (!r || typeof r.id!=="string" || r.id.length>128) throw Error("推理请求缺少有效编号");
    const row: Record<string,string|number>={id:r.id};
    for (const k of ["offsetMs","durationMs","slot","prefillTokens","decodeTokens","prefillMs","decodeMs","queueMs"])
      if (numeric(r[k])) row[k]=r[k];
    for (const k of ["parent","reason","state"]) if (typeof r[k]==="string" && r[k].length<=128) row[k]=r[k];
    return row;
  });
}
