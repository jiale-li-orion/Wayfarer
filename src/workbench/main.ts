import path from "node:path";
import { HostChannel } from "../runtime/hostChannel";
import { WorkbenchServer } from "./server";
import type { EndpointConfig } from "../shared/types";

/**
 * Standalone Workbench: attach to the Host that owns a map, serve the page on
 * loopback, print one JSON line with the URL. Closing this process leaves the
 * Host and its jobs untouched.
 */
function parse(argv: string[]) {
  const args: Record<string, string | true> = {};
  for (let index = 0; index < argv.length; index++) {
    const token = argv[index];
    if (!token.startsWith("--")) continue;
    const next = argv[index + 1];
    if (next === undefined || next.startsWith("--")) {
      args[token.slice(2)] = true;
      continue;
    }
    args[token.slice(2)] = next;
    index++;
  }
  return args;
}

async function main() {
  const args = parse(process.argv.slice(2));
  const storage = typeof args.storage === "string" ? args.storage : undefined;
  const mapId = typeof args["map-id"] === "string" ? args["map-id"] : undefined;
  if (!storage || !mapId) {
    process.stdout.write(
      JSON.stringify({
        error: "usage: --storage <dir> --map-id <id> [--endpoints <json>] [--port <n>]",
      }) + "\n",
    );
    process.exitCode = 2;
    return;
  }
  const endpoints =
    typeof args.endpoints === "string"
      ? (JSON.parse(args.endpoints) as EndpointConfig[])
      : [];
  const channel = await HostChannel.open({
    storage,
    mapId,
    client: "workbench",
    extensionPath: path.resolve(__dirname, ".."),
    mcp: true,
    helper: typeof args.helper === "string" ? path.resolve(args.helper) : undefined,
    endpoints,
    idleMs: 5000,
    timeoutMs: 15000,
  });
  const server = await WorkbenchServer.start({
    channel,
    mapId,
    port: typeof args.port === "string" ? Number(args.port) : 0,
    token: typeof args.token === "string" ? args.token : undefined,
    log: (line) => process.stderr.write(line + "\n"),
  });
  process.stdout.write(
    JSON.stringify({
      ready: {
        url: server.url,
        token: server.token,
        mapId,
        pid: channel.pid,
        host: channel.generation,
      },
    }) + "\n",
  );
  const stop = async () => {
    await server.close();
    process.exit(0);
  };
  for (const signal of ["SIGINT", "SIGTERM"] as const)
    process.on(signal, () => void stop());
}

void main().catch((error) => {
  process.stdout.write(JSON.stringify({ error: String(error?.stack ?? error) }) + "\n");
  process.exitCode = 1;
});
