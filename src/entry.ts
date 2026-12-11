import * as vscode from "vscode";
import path from "node:path";
import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { activate as activateWindow, deactivate as deactivateWindow } from "./extension";
import { activateHostMap, stopHostMap } from "./runtime/hostMode";
import { handoffHost } from "./runtime/hostChannel";
import type { EndpointConfig } from "./shared/types";

/**
 * Extension entry. It only decides where the map lives.
 *
 * `window` is the existing extension, unchanged: the window owns the map.
 * `host` hands the map to a Host process and keeps only the client side here,
 * so a closed window cannot cancel accepted work. The choice is explicit —
 * `workspaceMap.runtime.mode` — never inferred from a running process.
 */
export async function activate(context: vscode.ExtensionContext) {
  const config = vscode.workspace.getConfiguration("workspaceMap");
  const mapId = context.workspaceState.get<string>("mapStorageId") ??
    context.workspaceState.get<string>("hostMapId") ?? randomUUID();
  const storage = path.join(context.globalStorageUri.fsPath, mapId);
  const previousPreview = context.workspaceState.get<string>("hostMapId");
  if (previousPreview && previousPreview !== mapId)
    void vscode.window.showWarningMessage("旧试用版曾使用独立地图，其作业保留在 " +
      path.join(context.globalStorageUri.fsPath, previousPreview));
  await context.workspaceState.update("mapStorageId", mapId);
  if (config.get<string>("runtime.mode", "window") !== "host") {
    await handoffHost(storage, mapId);
    return activateWindow(context, mapId);
  }
  await fs.mkdir(storage, { recursive: true });
  const output = vscode.window.createOutputChannel("Workspace Map", { log: true });
  context.subscriptions.push(output);
  output.info("trial mode: map " + mapId + " via Host at " + storage);
  await activateHostMap(context, output, {
    storage,
    mapId,
    helper: path.join(context.extensionPath, "dist/helpers/endpoint.py"),
    endpoints: config.get<EndpointConfig[]>("endpoints") ?? [],
    limits: {
      pageSize: config.get<number>("pageSize"),
      transferConcurrency: config.get<number>("transferConcurrency"),
      jobQueueLimit: config.get<number>("jobQueueLimit"),
      endpointJobQueueLimit: config.get<number>("endpointJobQueueLimit"),
      endpointTransferConcurrency: config.get<number>(
        "endpointTransferConcurrency",
        0,
      ),
      monitorPython: config.get<string>("monitorPython"),
      resourceRecordingDirectory: config.get<string>(
        "resourceRecordingDirectory",
      ),
    },
    idleMs: config.get<number>("runtime.hostIdleMs", 5000),
  });
}

export async function deactivate() {
  // In trial mode this drops the client only; the Host finishes its work and
  // exits on its own when idle. Window mode disposes its own map.
  await stopHostMap();
  return deactivateWindow();
}
