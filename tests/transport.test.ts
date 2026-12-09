import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { getEventListeners } from "node:events";
import { RemoteEndpoint } from "../src/adapters/remote";

test("transfer channel shares a task lease, remains independent of browsing and exits after last release", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "workspace-map-lane-"));
  const oldPath = process.env.PATH;
  const ssh = path.join(root, "ssh");
  await fs.writeFile(
    ssh,
    '#!/bin/sh\nfor arg do last="$arg"; done\nexec /bin/sh -c "$last"\n',
    { mode: 0o700 },
  );
  process.env.PATH = root + path.delimiter + oldPath;
  const e = new RemoteEndpoint(
    {
      id: "fake-ssh",
      kind: "ssh",
      name: "Helper lifecycle fixture",
      host: "fixture",
      root,
    },
    path.resolve("helpers/endpoint.py"),
  );
  let bulkPid: number | undefined;
  try {
    const one = e.openTransfer(),
      two = e.openTransfer();
    assert.equal(one.endpoint, two.endpoint);
    const control = await e.call("info"),
      bulk = await one.endpoint.call("info");
    bulkPid = bulk.pid;
    assert.notEqual(control.pid, bulk.pid);
    const resource = await e.call("resources");
    assert.equal(resource.transferUsers, 2);
    assert.equal(resource.transfer.pid, bulk.pid);
    assert.ok(resource.transfer.rss > 0);
    const process = await one.endpoint.call("execStart", {
      argv: ["python3", "-c", "import time;time.sleep(60)"],
      cwd: root,
    });
    one.release();
    one.release();
    assert.equal((await e.call("resources")).transferUsers, 1);
    assert.equal((await e.call("list", { path: root })).entries.length, 1);
    two.release();
    const after = await e.call("resources");
    assert.equal(after.transferUsers, 0);
    assert.equal(after.transfer, undefined);
    assert.ok(after.lastTransferTransport.calls > 0);
    for (let n = 0; n < 100; n++) {
      if (
        !(await fs.stat("/proc/" + bulk.pid).then(
          () => true,
          () => false,
        ))
      )
        break;
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(
      await fs.stat("/proc/" + bulk.pid).then(
        () => true,
        () => false,
      ),
      false,
    );
    assert.equal(
      await fs.stat("/proc/" + process.pid).then(
        () => true,
        () => false,
      ),
      false,
    );
    assert.equal((await e.call("info")).pid, control.pid);
    const next = e.openTransfer();
    assert.notEqual((await next.endpoint.call("info")).pid, bulkPid);
    next.release();
  } finally {
    e.dispose();
    process.env.PATH = oldPath;
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("an expired RPC frees its waiter while late replies and siblings use the same connection", { timeout: 8000 }, async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "workspace-map-rpc-deadline-"));
  const helper = path.join(root, "fixture.py");
  await fs.writeFile(helper, `
import json, os, sys

held = {}
def reply(id, result):
    print(json.dumps({"id": id, "result": result}), flush=True)

for line in sys.stdin:
    req = json.loads(line)
    id, method = req["id"], req["method"]
    if method == "hold":
        held[req["args"]["key"]] = id
    elif method == "release":
        key = req["args"]["key"]
        reply(held.pop(key), key)
        reply(id, {"pid": os.getpid()})
    else:
        reply(id, {"pid": os.getpid(), "held": list(held)})
`);
  const endpoint = new RemoteEndpoint(
    { id: "fixture", kind: "local", name: "Deadline fixture", root },
    helper,
  );
  const controller = new AbortController();
  const expired = new DOMException("fixture RPC deadline", "TimeoutError");
  try {
    const stalled = endpoint.call("hold", { key: "expired" }, controller.signal).catch((e) => e);
    const sibling = endpoint.call("hold", { key: "sibling" }).catch((e) => e);
    const before = await endpoint.call("info");
    assert.deepEqual(before.held, ["expired", "sibling"]);
    assert.equal(endpoint.transportStats().pending, 2);
    controller.abort(expired);
    assert.equal(endpoint.transportStats().pending, 1, "the expired request must leave the pending map");
    assert.equal(await stalled, expired);
    const count = endpoint.transportStats().calls;
    await assert.rejects(endpoint.call("hold", { key: "unsent" }, controller.signal), (e) => e === expired);
    assert.equal(endpoint.transportStats().calls, count);

    assert.equal((await endpoint.call("release", { key: "expired" })).pid, before.pid);
    assert.equal(endpoint.transportStats().pending, 1);
    assert.equal((await endpoint.call("release", { key: "sibling" })).pid, before.pid);
    assert.equal(await sibling, "sibling");
    assert.equal(endpoint.transportStats().pending, 0);
    const successful = new AbortController();
    assert.equal((await endpoint.call("info", {}, successful.signal)).pid, before.pid);
    assert.equal(getEventListeners(successful.signal, "abort").length, 0);
  } finally {
    await endpoint.dispose();
    await fs.rm(root, { recursive: true, force: true });
  }
});
