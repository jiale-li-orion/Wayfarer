import * as vscode from "vscode";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { HostChannel } from "./hostChannel";
import { HostFileProvider } from "../filesystem/hostProvider";
import { WorkbenchServer } from "../workbench/server";
import { renderMapWebview } from "./webview";
import { capabilities } from "../packages/catalog";
import type { EndpointConfig, Job, Ref } from "../shared/types";

/**
 * Trial entry: the same canvas, backed by a map owned by a Host process.
 *
 * The window still owns what only it can do — settings, the recycle bin, the
 * output channel and the editor API. Everything that reads or changes the map
 * goes through the Host, so closing this window does not touch the work.
 * Capabilities that are not wired yet answer with an explicit message instead
 * of silently falling back to a second writer.
 */
export interface HostMapInput {
  storage: string;
  mapId: string;
  helper: string;
  endpoints: EndpointConfig[];
  limits?: unknown;
  idleMs?: number;
}

/**
 * The folders MCP clients may match this map against, in the same shape the
 * window mode publishes. A Host has no workspace, so the window hands them over.
 */
function rootsOf(
  configs: EndpointConfig[],
  folders: readonly vscode.WorkspaceFolder[],
): Ref[] {
  return folders.flatMap((folder) => {
    const uri = folder.uri;
    if (uri.scheme === "workspacemap" || uri.scheme === "workspacemap-win")
      return [
        {
          endpoint: uri.authority,
          path: uri.scheme.endsWith("-win")
            ? uri.path.slice(1).replaceAll("/", "\\")
            : uri.path,
        },
      ];
    if (uri.scheme !== "file") return [];
    const path = uri.fsPath;
    const windows = configs.find(
      (config) =>
        config.kind === "windows" &&
        typeof (config as any).root === "string" &&
        path.toLowerCase().startsWith((config as any).root.toLowerCase()),
    );
    const endpoint = windows ?? configs.find((config) => config.kind === "local");
    return endpoint ? [{ endpoint: endpoint.id, path }] : [];
  });
}

const NOT_WIRED = [
  "surfaceSnapshot",
  "surfaceAction",
  "surfaceReport",
  "favoriteDirectory",
  "storageView",
  "testingView",
  "environmentView",
];

export async function activateHostMap(
  context: vscode.ExtensionContext,
  output: { info(line: string): void; error(line: string): void; show(): void },
  input: HostMapInput,
) {
  const channel = await HostChannel.open({
    storage: input.storage,
    mapId: input.mapId,
    extensionPath: context.extensionPath,
    helper: input.helper,
    endpoints: input.endpoints,
    limits: input.limits,
    idleMs: input.idleMs ?? 0,
    client: "vscode",
    // Agents must find this map after the window closes, so the relay and the
    // folders it matches against belong to the Host, not to this window.
    mcp: true,
    roots: rootsOf(input.endpoints, vscode.workspace.workspaceFolders ?? []),
    log: (line) => output.info(line),
  });
  let endpoints = input.endpoints;
  const provider = new HostFileProvider(channel, () => endpoints);
  context.subscriptions.push(
    provider,
    vscode.workspace.registerFileSystemProvider("workspacemap", provider, {
      isCaseSensitive: true,
    }),
    vscode.workspace.registerFileSystemProvider("workspacemap-win", provider, {
      isCaseSensitive: false,
    }),
  );
  await channel.subscribe(["job", "view", "endpoints", "offline"]).catch(() => {});
  // Folder changes only republish the match list; the Host keeps running.
  context.subscriptions.push(
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      void channel
        .setRoots(rootsOf(input.endpoints, vscode.workspace.workspaceFolders ?? []))
        .catch((error) => output.error("roots " + String(error)));
    }),
  );

  const status = vscode.window.createStatusBarItem(
    vscode.StatusBarAlignment.Right,
    100,
  );
  status.text = "$(server-process) Host " + channel.pid;
  status.tooltip =
    "Wayfarer 试用模式：地图由 Host " +
    channel.mapId +
    " 持有（generation " +
    channel.generation +
    "）";
  status.command = "workspaceMap.hostStatus";
  status.show();
  context.subscriptions.push(status);

  // The receipt of the last durable call survives a closed window: it is
  // stored before the request leaves and read back by operationId.
  let receipt: { operationId: string; jobId?: string; state?: string } | undefined;
  const stored = context.workspaceState.get<{
    mapId: string;
    operationId: string;
  }>("hostOperation");
  if (stored?.operationId && stored.mapId === input.mapId) {
    const found = await channel
      .operation(stored.operationId)
      .catch(() => undefined);
    if (found?.id)
      receipt = {
        operationId: stored.operationId,
        jobId: found.id,
        state: found.state,
      };
    if (receipt)
      void vscode.window.showInformationMessage(
        "已接回上一个作业 " + receipt.jobId + "（" + receipt.state + "）",
      );
  }

  let panel: vscode.WebviewPanel | undefined;
  let ready = false;
  let jobsSubscribed = false;
  let pendingAction: string | undefined;
  let mapHadViewport = false;
  const flushAction = () => {
    if (ready && panel?.visible && pendingAction) {
      const action = pendingAction;
      pendingAction = undefined;
      void panel.webview.postMessage({ type: "uiAction", action });
    }
  };
  const open = (revived?: vscode.WebviewPanel) => {
    if (panel) {
      if (revived && revived !== panel) revived.dispose();
      panel.reveal();
      return;
    }
    panel =
      revived ??
      vscode.window.createWebviewPanel(
        "workspaceMap",
        "Workspace Map (Host)",
        vscode.ViewColumn.Active,
        {
          enableScripts: true,
          retainContextWhenHidden: false,
          localResourceRoots: [
            vscode.Uri.joinPath(context.extensionUri, "dist"),
          ],
        },
      );
    panel.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, "dist")],
    };
    panel.iconPath = new vscode.ThemeIcon("map");
    renderMapWebview(panel.webview, context.extensionUri);
    const owned = panel;
    const webview = panel.webview;
    const send = (event: any) => {
      if (panel !== owned || !owned.visible) return;
      if (event.type === "job" && !jobsSubscribed) return;
      void webview.postMessage(event);
    };
    const off = channel.onEvent((frame) => {
      const event = frame.event as any;
      if (event?.type === "resync") {
        void webview.postMessage({ type: "resync", reason: event.reason });
        return;
      }
      send(event);
    });
    context.subscriptions.push({ dispose: off });
    const endpointsOf = (eps: EndpointConfig[]) => {
      endpoints = eps;
      return eps;
    };
    const view = async () => {
      const current = await channel.view();
      endpointsOf(await channel.snapshot().then((s) => s.endpoints));
      return current;
    };
    webview.onDidReceiveMessage(async (m) => {
      try {
        let result: any;
        if (m.method === "setView" && m.args?.viewport) mapHadViewport = true;
        switch (m.method) {
          case "bootstrap": {
            const snapshot = await channel.snapshot();
            const current = await view();
            result = {
              endpoints: endpointsOf(snapshot.endpoints),
              machines: [],
              view: current,
              jobs: snapshot.jobs.active,
              projects: [],
              capabilities,
              restored: !!receipt || mapHadViewport,
              receipt: receipt ?? null,
              host: {
                mode: "host",
                pid: channel.pid,
                mapId: channel.mapId,
                generation: channel.generation,
                jobs: snapshot.jobs.total,
              },
            };
            break;
          }
          case "jobSubscription":
            jobsSubscribed = !!m.args.enabled;
            await channel
              .subscribe(
                jobsSubscribed ? ["job", "view", "endpoints"] : ["view", "endpoints"],
              )
              .catch(() => {});
            result = true;
            break;
          case "view":
            result = await view();
            break;
          case "setView":
            result = await channel.setView(m.args);
            break;
          case "navigate":
            result = await channel.navigate(m.args.ref);
            break;
          case "history":
            result = await channel.history(m.args.direction);
            break;
          case "list":
            result = await channel.list(m.args.ref, m.args.cursor, m.args.refresh);
            break;
          case "stat":
            result = await channel.stat(m.args.ref);
            break;
          case "read": {
            const data = await channel.read(
              m.args.ref,
              m.args.offset ?? 0,
              m.args.length,
            );
            result = {
              data: data.toString("base64"),
              encoding: "base64",
              offset: m.args.offset ?? 0,
            };
            break;
          }
          case "transfer": {
            const operationId = String(
              m.args.operationId ?? "transfer-" + randomUUID(),
            );
            // Stored before the call: a window that dies here still has an ID.
            await context.workspaceState.update("hostOperation", {
              mapId: channel.mapId,
              operationId,
            });
            const job = await channel.transfer(m.args, operationId);
            receipt = { operationId, jobId: job.id, state: job.state };
            result = job;
            break;
          }
          case "jobs":
            result = (await channel.snapshot()).jobs.active;
            break;
          case "jobsPage":
            result = await channel.jobsPage(m.args.cursor, m.args.limit);
            break;
          case "job":
            result = await channel.job(m.args.id, m.args.fields);
            break;
          case "jobControl":
            result = await channel.jobControl(m.args.id, m.args.action);
            break;
          case "operation":
            result = await channel.operation(String(m.args.operationId));
            break;
          case "jobDetails": {
            const job: Job = await channel.job(m.args.id);
            const doc = await vscode.workspace.openTextDocument({
              language: "json",
              content: JSON.stringify(job, null, 2),
            });
            await vscode.window.showTextDocument(doc, {
              preview: true,
              viewColumn: vscode.ViewColumn.Beside,
            });
            result = true;
            break;
          }
          case "parent": {
            const parent = provider.parent(m.args.ref as Ref);
            result = parent;
            break;
          }
          case "open": {
            const r = m.args.ref as Ref;
            const entry = await channel.stat(r);
            if (entry.kind === "directory") {
              await channel.navigate(r);
              open();
              result = true;
              break;
            }
            await vscode.commands.executeCommand("vscode.open", provider.uri(r));
            result = true;
            break;
          }
          case "promptAction": {
            if (m.args.action !== "locate")
              throw Error("试用模式未接线：" + m.args.action + "（用原窗口模式）");
            const picked = await vscode.window.showQuickPick(
              endpoints.map((e) => ({ label: e.name, description: e.root, id: e.id })),
              { title: "目标端点" },
            );
            if (!picked) {
              result = undefined;
              break;
            }
            const target = await vscode.window.showInputBox({
              title: "目标目录绝对路径",
              value: endpoints.find((e) => e.id === picked.id)?.root,
            });
            if (!target) {
              result = undefined;
              break;
            }
            result = await channel.navigate({ endpoint: picked.id, path: target });
            break;
          }
          case "logs":
            output.show();
            result = true;
            break;
          case "command":
            result = await run(m.args.name);
            break;
          default:
            if (NOT_WIRED.includes(m.method))
              throw Error(
                "试用模式未接线：" + m.method + "（切回原窗口模式，或等待后续 PR）",
              );
            throw Error("Host 未提供方法 " + m.method);
        }
        await webview.postMessage({ id: m.id, result });
        if (m.method === "bootstrap") {
          ready = true;
          flushAction();
        }
      } catch (error) {
        await webview.postMessage({ id: m.id, error: String(error) });
      }
    });
    panel.onDidChangeViewState((e) => {
      if (!e.webviewPanel.visible) {
        jobsSubscribed = false;
        ready = false;
      }
    });
    panel.onDidDispose(() => {
      off();
      panel = undefined;
      ready = false;
      jobsSubscribed = false;
      // The Host stays up: the work is not this window's to cancel.
    });
  };
  context.subscriptions.push(
    vscode.window.registerWebviewPanelSerializer("workspaceMap", {
      async deserializeWebviewPanel(revived) {
        open(revived);
      },
    }),
  );

  const run = async (name: string): Promise<any> => {
    switch (name) {
      case "logs":
        output.show();
        return true;
      case "host": {
        const snapshot = await channel.snapshot();
        const answer = await vscode.window.showInformationMessage(
          "Host " +
            channel.pid +
            " · map " +
            channel.mapId +
            " · generation " +
            channel.generation.slice(0, 8) +
            " · jobs " +
            snapshot.jobs.total +
            " · connections " +
            snapshot.connections,
          "在 Host 上停下",
        );
        if (answer === "在 Host 上停下") {
          await channel.stop("vscode");
          status.text = "$(debug-disconnect) Host stopped";
          status.tooltip = "Host 已按请求退出；再次打开地图会重新启动。";
        }
        return snapshot;
      }
      default:
        throw Error("试用模式未接线：" + name + "（切回原窗口模式）");
    }
  };
  const register = (id: string, exec: (...args: any[]) => any) =>
    context.subscriptions.push(
      vscode.commands.registerCommand(id, async (...args: any[]) => {
        try {
          return await exec(...args);
        } catch (error) {
          output.error(String(error));
          void vscode.window.showErrorMessage(String(error));
        }
      }),
    );
  register("workspaceMap.open", () => open());
  register("workspaceMap.sidebar", () => open());
  register("workspaceMap.openLocation", async (ref: Ref) => {
    await channel.navigate(ref);
    open();
  });
  register("workspaceMap.home", async () => {
    await channel.navigate(undefined);
    open();
  });
  register("workspaceMap.back", async () => {
    await channel.history(-1);
    open();
  });
  register("workspaceMap.forward", async () => {
    await channel.history(1);
    open();
  });
  register("workspaceMap.parent", async () => {
    const current = await channel.view();
    const parent = current?.root ? provider.parent(current.root) : undefined;
    if (parent) await channel.navigate(parent);
    open();
  });
  for (const name of ["search", "tasks", "fit"])
    register("workspaceMap." + name, () => {
      pendingAction = name;
      open();
      flushAction();
    });
  register("workspaceMap.workloads", () => {
    pendingAction = "runs";
    open();
    flushAction();
  });
  register("workspaceMap.resources", () => {
    pendingAction = "machines";
    open();
    flushAction();
  });
  register("workspaceMap.logs", () => output.show());
  register("workspaceMap.hostStatus", () => run("host"));
  // The page uses its own connection: closing it must not disturb the window's
  // subscription, and both still reach the same Host and the same jobs.
  let bench: WorkbenchServer | undefined;
  register("workspaceMap.workbench", async () => {
    if (bench) {
      await vscode.env.openExternal(vscode.Uri.parse(bench.url));
      return bench.url;
    }
    const page = await HostChannel.open({
      storage: input.storage,
      mapId: input.mapId,
      extensionPath: context.extensionPath,
      helper: input.helper,
      endpoints,
      idleMs: input.idleMs ?? 0,
      client: "workbench",
      log: (line) => output.info(line),
    });
    bench = await WorkbenchServer.start({
      channel: page,
      mapId: input.mapId,
      log: (line) => output.info(line),
    });
    output.info("workbench " + bench.url);
    await vscode.env.openExternal(vscode.Uri.parse(bench.url));
    return bench.url;
  });
  context.subscriptions.push({
    dispose: () => {
      void bench?.close();
      bench = undefined;
    },
  });
  register("workspaceMap.favorites", () =>
    vscode.window.showInformationMessage(
      "试用模式：收藏仍由原窗口模式管理（" +
        path.join(context.globalStorageUri.fsPath, input.mapId) +
        "）",
    ),
  );
  context.subscriptions.push({ dispose: () => channel.close() });
  activeMap = { channel, mapId: input.mapId };
}

let activeMap: { channel: HostChannel; mapId: string } | undefined;

/** Closing the window releases the client only; the Host keeps the map. */
export async function stopHostMap() {
  const current = activeMap;
  activeMap = undefined;
  current?.channel.close();
}
