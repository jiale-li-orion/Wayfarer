import React, { useEffect, useState } from "react";
import type { Ref } from "../shared/types";
import { useVisibleQuery } from "./visibleQuery";

type Call = (method: string, args?: any) => Promise<any>;
const evidenceLabels: Record<string, string> = {
  design: "设计依据",
  source: "源码核对",
  isolated: "隔离实验",
  live: "实机观察",
};
const jobState: Record<string, string> = {
  queued: "排队",
  running: "执行中",
  completed: "完成",
  failed: "失败",
  paused: "中断",
  cancelled: "已取消",
};
const activeJob = (state?: string) =>
  !state || ["queued", "running"].includes(state);

export function TestingView({ project, call }: { project: Ref; call: Call }) {
  const [summary, setSummary] = useState<any>();
  const [selected, setSelected] = useState("");
  const [contract, setContract] = useState<any>();
  const [audit, setAudit] = useState<any>();
  const [plan, setPlan] = useState<any>();
  const [jobId, setJobId] = useState<string>();
  const [job, setJob] = useState<any>();
  const [tier, setTier] = useState("smoke");
  const [round, setRound] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [offset, setOffset] = useState(0);
  const version = summary?.version;

  async function action(fn: () => Promise<unknown>) {
    setError("");
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  async function overview(page = 0) {
    const value = await call("testingInspect", { ref: project, offset: page });
    setSummary(value);
    setOffset(page);
    setSelected("");
    setContract(undefined);
    setPlan(undefined);
    setRound("");
  }
  useEffect(() => {
    void action(() => overview());
  }, [project, call]);
  const isRunning = activeJob(job?.state);
  useVisibleQuery(
    async () =>
      jobId && isRunning
        ? call("job", { id: jobId, fields: ["summary", "result", "errors"] })
        : null,
    (value) => {
      if (value) setJob(value);
    },
    (e) => setError(String(e)),
    [jobId, isRunning, call],
    1200,
  );

  const source = (ref: { label?: string; path: string; line?: number }) => (
    <button
      onClick={() =>
        void action(() => call("testingSource", { ref: project, source: ref }))
      }
    >
      {ref.label ?? ref.path}
      {ref.line ? " · " + ref.line : ""}
    </button>
  );
  const openJob = (id: string) => {
    setJob(undefined);
    setJobId(id);
  };
  const args = {
    ref: project,
    tier,
    contract: selected || undefined,
    round: round || undefined,
  };
  return (
    <article className="performance-page">
      <section className="performance-card">
        <h1>{summary?.title ?? "架构验证"}</h1>
        <p>
          {project.endpoint} · {project.path}
        </p>
        {version?.commit && (
          <p>
            {version.commit.slice(0, 10)}
            {version.dirty ? " · 工作区有未提交改动" : ""}
          </p>
        )}
        <div className="performance-actions">
          <button disabled={busy} onClick={() => void action(() => overview())}>
            刷新
          </button>
          <button
            disabled={busy}
            onClick={() =>
              void action(async () =>
                setAudit(
                  await call("testingInspect", { ref: project, view: "audit" }),
                ),
              )
            }
          >
            审查测试文件
          </button>
        </div>
        {error && <p role="alert">{error}</p>}
      </section>
      {summary?.title && (
        <section className="performance-card">
          <h2>架构路径</h2>
          <dl>
            <dt>变更前</dt>
            <dd>{summary.before.join(" → ")}</dd>
            <dt>变更后</dt>
            <dd>{summary.after.join(" → ")}</dd>
          </dl>
          {summary.latest && (
            <>
              <h3>下一步</h3>
              <p>{summary.latest.next}</p>
            </>
          )}
          <h2>行为契约</h2>
          <ul>
            {summary.contracts.map((item: any) => (
              <li key={item.id}>
                <button
                  aria-pressed={selected === item.id}
                  onClick={() =>
                    void action(async () => {
                      setContract(
                        await call("testingInspect", {
                          ref: project,
                          view: "contract",
                          id: item.id,
                        }),
                      );
                      setSelected(item.id);
                      setRound("");
                      setPlan(undefined);
                    })
                  }
                >
                  {item.behavior}
                </button>{" "}
                · {item.evidenceCount} 份依据
              </li>
            ))}
          </ul>
          {offset > 0 && (
            <button
              disabled={busy}
              onClick={() =>
                void action(() => overview(Math.max(0, offset - 20)))
              }
            >
              上一页
            </button>
          )}
          {summary.next !== undefined && (
            <button
              disabled={busy}
              onClick={() => void action(() => overview(summary.next))}
            >
              下一页
            </button>
          )}
        </section>
      )}
      {summary && !summary.title && (
        <section className="performance-card">
          <p>
            此项目尚无架构验证记录。可用 Testing Skill 梳理契约并保存
            .wayfarer/verification.json。
          </p>
        </section>
      )}
      {contract && (
        <section className="performance-card">
          <h2>{contract.contract.behavior}</h2>
          <dl>
            <dt>故障</dt>
            <dd>{contract.contract.failure}</dd>
            <dt>独立判据</dt>
            <dd>{contract.contract.oracle}</dd>
          </dl>
          {source(contract.contract.source)}
          {contract.contract.measurement && (
            <Measurement data={contract.contract.measurement} />
          )}
          <h3>证据</h3>
          {contract.contract.evidence.length === 0 && <p>尚待验证</p>}
          {contract.contract.evidence.map((e: any) => (
            <div className="fact-row" key={e.id}>
              <p>
                <strong>
                  {evidenceLabels[e.kind]} · {e.verdict}
                </strong>{" "}
                {e.summary}
              </p>
              {e.commit && (
                <p>
                  证据版本 {e.commit}
                  {version?.commit && !version.commit.startsWith(e.commit)
                    ? " · 与当前代码版本不同"
                    : ""}
                </p>
              )}
              {e.source && source(e.source)}{" "}
              {e.jobId && (
                <button onClick={() => openJob(e.jobId)}>查看作业</button>
              )}
            </div>
          ))}
          {contract.rounds.length > 0 && (
            <>
              <h3>验证轮次</h3>
              {contract.rounds.map((r: any) => (
                <div key={r.id}>
                  <p>
                    <strong>{r.id}</strong> · {r.budget}
                  </p>
                  <p>{r.finding}</p>
                  <p>{r.next}</p>
                  {r.jobId && (
                    <button onClick={() => openJob(r.jobId)}>查看作业</button>
                  )}
                </div>
              ))}
            </>
          )}
          {contract.counterexamples.length > 0 && (
            <>
              <h3>反例</h3>
              <ul>
                {contract.counterexamples.map((r: any) => (
                  <li key={r.id}>
                    {r.summary} {source(r.reproduce)}
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      )}
      {audit && (
        <section className="performance-card">
          <h2>测试文件审查</h2>
          <p>
            {audit.available ? audit.total + " 项变动" : "项目 Git 状态不可读"}
            {audit.baseline
              ? " · 对照 " + audit.baseline.slice(0, 10)
              : " · 当前工作区"}
          </p>
          <ul>
            {audit.rows.map((row: any) => (
              <li key={row.path}>
                {source(row)} · {row.generated ? "生成物候选" : "测试文件"}
                {row.branch && " · 分支 " + row.branch}
                {row.working && " · 工作区 " + row.working.trim()}
              </li>
            ))}
          </ul>
          {audit.next !== undefined && (
            <button
              onClick={() =>
                void action(async () =>
                  setAudit(
                    await call("testingInspect", {
                      ref: project,
                      view: "audit",
                      offset: audit.next,
                    }),
                  ),
                )
              }
            >
              下一页
            </button>
          )}
        </section>
      )}
      {summary && (
        <section className="performance-card">
          <h2>执行计划</h2>
          {summary.configured ? (
            <div className="performance-actions">
              <select
                aria-label="测试层级"
                value={tier}
                onChange={(e) => {
                  setTier(e.target.value);
                  setPlan(undefined);
                }}
              >
                <option value="smoke">Smoke</option>
                <option value="pr">PR</option>
                <option value="extended">Extended</option>
              </select>
              {!!contract?.rounds.length && (
                <select
                  aria-label="验证轮次"
                  value={round}
                  onChange={(e) => {
                    setRound(e.target.value);
                    setPlan(undefined);
                  }}
                >
                  <option value="">关联至契约</option>
                  {contract.rounds.map((r: any) => (
                    <option key={r.id}>{r.id}</option>
                  ))}
                </select>
              )}
              <button
                disabled={busy}
                onClick={() =>
                  void action(async () =>
                    setPlan(await call("testingPlan", args)),
                  )
                }
              >
                预览计划
              </button>
            </div>
          ) : (
            <p>项目尚未配置 .testing-skill.toml。</p>
          )}
          {plan && (
            <>
              <p>
                {plan.ref.endpoint} · {plan.ref.path}
                {plan.contract && " · " + plan.contract}
                {plan.round && " / " + plan.round}
              </p>
              <ol>
                {plan.steps.map((s: any) => (
                  <li key={s.id}>
                    <code>
                      {s.cwd ? s.cwd + " · " : ""}
                      {JSON.stringify(s.argv)}
                    </code>{" "}
                    · {s.timeoutSeconds} 秒
                  </li>
                ))}
              </ol>
              <button
                disabled={busy}
                onClick={() =>
                  void action(async () => {
                    const submitted = await call("testingRun", {
                      ...args,
                      fingerprint: plan.fingerprint,
                    });
                    if (submitted) openJob(submitted.id);
                  })
                }
              >
                运行此计划
              </button>
            </>
          )}
          {jobId && (
            <div>
              <h3>作业 · {jobState[job?.state] ?? "读取中"}</h3>
              <p>{jobId}</p>
              {job?.error && <p role="alert">{job.error}</p>}
              <ul>
                {job?.result?.steps?.map((s: any) => (
                  <li key={s.id}>
                    {s.id} · {s.status} · {s.exitCode ?? "—"} · {s.durationMs}{" "}
                    ms
                  </li>
                ))}
              </ul>
              {job?.logs && <pre>{job.logs.join("\n")}</pre>}
              <div className="performance-actions">
                <button
                  onClick={() =>
                    void action(async () =>
                      setJob(
                        await call("job", {
                          id: jobId,
                          fields: ["summary", "result", "errors", "logs"],
                          limit: 30,
                        }),
                      ),
                    )
                  }
                >
                  读取日志
                </button>
                {isRunning && (
                  <button
                    onClick={() =>
                      void action(() =>
                        call("jobControl", { id: jobId, action: "cancel" }),
                      )
                    }
                  >
                    取消测试
                  </button>
                )}
              </div>
            </div>
          )}
        </section>
      )}
    </article>
  );
}

function Measurement({ data }: { data: any }) {
  const percent = (value: number) =>
    new Intl.NumberFormat(undefined, {
      style: "percent",
      maximumFractionDigits: 1,
    }).format(value);
  return (
    <section>
      <h3>评测对照</h3>
      <p>基线 {data.baseline}</p>
      <p>候选 {data.candidate}</p>
      {data.changedConditions.length > 0 && (
        <p>条件变化 · {data.changedConditions.join("、")}</p>
      )}
      <p>{data.attribution}</p>
      <table>
        <thead>
          <tr>
            <th>分桶</th>
            <th>基线</th>
            <th>候选</th>
            <th>变化</th>
          </tr>
        </thead>
        <tbody>
          {data.buckets.map((bucket: any) => (
            <tr key={bucket.name}>
              <th scope="row">{bucket.name}</th>
              <td>
                {percent(bucket.baselineRate)} · {bucket.baselineCount} 例
              </td>
              <td>
                {percent(bucket.candidateRate)} · {bucket.candidateCount} 例
              </td>
              <td>
                {bucket.candidateRate < bucket.baselineRate
                  ? "下降"
                  : bucket.candidateRate > bucket.baselineRate
                    ? "上升"
                    : "持平"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
