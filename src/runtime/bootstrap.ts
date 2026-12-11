import fs from "node:fs/promises";
import path from "node:path";
import { watch, type FSWatcher } from "node:fs";
import { Core } from "../core/core";
import { MachineStore } from "../core/machines";
import { InferenceServices } from "../core/inferenceServices";
import { Profiler } from "../core/log";
import { EXIT_GRACE_MS } from "../core/lifecycle";
import { Bridge } from "../mcp/bridge";
import type { EndpointConfig, Ref } from "../shared/types";

/** Resource budget read from the host's settings before assembly starts. */
export interface MapLimits {
  pageSize?: number;
  transferConcurrency?: number;
  jobQueueLimit?: number;
  endpointJobQueueLimit?: number;
  endpointTransferConcurrency?: number;
  monitorPython?: string;
  resourceRecordingDirectory?: string;
}

export interface BootstrapInput {
  /** Map state root. Ownership of this directory is decided by the caller. */
  storage: string;
  mapId: string;
  /** Absolute path to the endpoint helper (helpers/endpoint.py). */
  helper: string;
  /** Profile-level storage: machines, inference services. */
  globalStorage: string;
  workspaceName?: string;
  limits?: MapLimits;
  /** Endpoints from the caller's settings. */
  endpoints?: EndpointConfig[];
  /** SSH machines registered by other windows or the profile. */
  importEndpoints?: EndpointConfig[];
  trash?: (target: string) => Promise<void>;
  log?: (line: string) => void;
  /** Workspace roots published to MCP clients; recomputed on demand. */
  workspaceRoots?: (core: Core) => Ref[];
  /** Spawn the WSL/SSH MCP relay. Disabled for headless callers. */
  startMcp?: boolean;
  allowAgent?: (method: string) => boolean;
  /** Follow machines/*.json written by other windows. */
  watchMachines?: boolean;
}

export interface BootstrappedMap {
  core: Core;
  bridge: Bridge;
  profile: Profiler;
  machineStore: MachineStore;
  mapId: string;
  /** Merge newly written machine records and rename changed ones in place. */
  syncMachines(): Promise<void>;
  saveMachine(machine: EndpointConfig): Promise<void>;
  /** Publish the folders MCP clients may match this map against. */
  setRoots(refs: Ref[]): Ref[];
  dispose(deadline?: number): Promise<void>;
}

/**
 * Assemble one map runtime outside VS Code.
 *
 * The caller owns everything VS Code specific: settings, the window's
 * owner record, the trash adapter, the log channel and editor APIs. This
 * function owns the order Core expects: import machine records, resolve the
 * endpoint set, then initialise Core (which resumes interrupted journals).
 */
export async function bootstrapMap(
  input: BootstrapInput,
): Promise<BootstrappedMap> {
  const profile = new Profiler(input.log ?? (() => {}));
  const limits = input.limits ?? {};
  await fs.mkdir(input.storage, { recursive: true, mode: 0o700 });

  const core = new Core(input.storage, input.helper, profile, {
    pageSize: limits.pageSize,
    transferConcurrency: limits.transferConcurrency,
    jobCapacity: {
      queued: limits.jobQueueLimit ?? 256,
      queuedPerEndpoint: limits.endpointJobQueueLimit ?? 64,
      ...(limits.endpointTransferConcurrency &&
      limits.endpointTransferConcurrency > 0
        ? { runningTransfersPerEndpoint: limits.endpointTransferConcurrency }
        : {}),
    },
    monitorPython: limits.monitorPython || undefined,
    resourceRecordingDirectory: limits.resourceRecordingDirectory || undefined,
    trash: input.trash,
  });
  core.inferenceServices = new InferenceServices(
    input.globalStorage,
    core.endpoints,
  );
  const machineStore = new MachineStore(input.globalStorage);
  await machineStore.prepare();
  const existing = new Set(
    (await machineStore.list()).map((machine) => machine.id),
  );
  for (const machine of input.importEndpoints ?? []) {
    if (machine.kind !== "ssh" || existing.has(machine.id)) continue;
    try {
      await machineStore.save(machine, true);
    } catch (error) {
      profile.record("machines.import", {
        id: machine.id,
        error: String(error),
      });
    }
  }
  const configured = new Map(
    (input.endpoints ?? []).map((endpoint) => [endpoint.id, endpoint]),
  );
  for (const machine of await machineStore.list())
    configured.set(machine.id, machine);
  await core.init([...configured.values()]);

  let machineSync = Promise.resolve();
  let watchingMachines = input.watchMachines !== false;
  const syncMachines = () =>
    (machineSync = machineSync
      .catch(() => {})
      .then(async () => {
        let changed = false;
        const machines = await machineStore.list();
        if (!watchingMachines) return;
        for (const machine of machines) {
          const previous = core.endpoints.items.get(machine.id);
          if (!previous) {
            core.endpoints.add(machine);
            changed = true;
          } else if (previous.config.name !== machine.name) {
            // Rename in place. Keep any running endpoint operation and explicit disconnect.
            previous.config.name = machine.name;
            changed = true;
          }
        }
        if (changed)
          core.emit("event", {
            type: "endpoints",
            endpoints: core.endpoints.configs(),
          });
      }));
  let machineWatch: FSWatcher | undefined;
  if (watchingMachines) {
    machineWatch = watch(
      machineStore.directory,
      { persistent: false },
      (_event, name) => {
        if (!name || name.toString().endsWith(".json"))
          void syncMachines().catch((error) =>
            profile.record("machines.sync", { error: String(error) }),
          );
      },
    );
    machineWatch.on("error", (error) =>
      profile.record("machines.watch", { error: String(error) }),
    );
  }
  const saveMachine = async (machine: EndpointConfig) => {
    await machineStore.save(machine);
    await syncMachines();
  };
  await syncMachines();

  // Roots are what MCP clients match a project directory against. A Host cannot
  // see VS Code's folders, so the caller pushes them; a window still computes
  // them from its own folders each time they are asked for.
  let pushedRoots: Ref[] | undefined;
  const bridge = new Bridge(
    core,
    path.dirname(input.helper),
    input.workspaceName ?? input.mapId,
    input.mapId,
    () => pushedRoots ?? input.workspaceRoots?.(core) ?? [],
    input.allowAgent,
  );
  core.agentStats = () => bridge.stats();
  if (input.startMcp !== false) void bridge.start();

  let closing: Promise<void> | undefined;
  const dispose = (deadline = Date.now() + EXIT_GRACE_MS) =>
    (closing ??= close(deadline));
  const close = async (deadline: number) => {
    watchingMachines = false;
    machineWatch?.close();
    bridge.stopIngress();
    try {
      await core.dispose();
    } finally {
      await bridge.dispose(deadline);
    }
  };
  return {
    core,
    bridge,
    profile,
    machineStore,
    mapId: input.mapId,
    syncMachines,
    saveMachine,
    setRoots(refs: Ref[]) {
      pushedRoots = refs;
      bridge.publishRoots();
      return refs;
    },
    dispose,
  };
}
