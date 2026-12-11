import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";

/**
 * Who may write one map directory.
 *
 * The window mode records itself in `owners/<token>.json`; a Host records the
 * same shape there and also holds `owner.lock.json`. The lock file is created
 * atomically (write a complete record to a temp file, then `link` it into
 * place), so a reader never sees a half-written owner. A stale lock from a dead
 * process is taken over by renaming it away first: only one of several racing
 * processes wins that rename.
 *
 * Acquisition order is: wait for the previous owner, take the lock, publish the
 * legacy record, re-check that no window claimed in the same instant, then let
 * Core load its journal. Release reverses it after Core has converged.
 */
export interface OwnerRecord {
  pid: number;
  token: string;
  mapId: string;
  kind: "host" | "window";
  generation: string;
  started: number;
}

export class OwnerConflict extends Error {
  constructor(
    readonly owner: OwnerRecord,
    readonly storage: string,
  ) {
    super(
      `Map ${owner.mapId} is already owned by ${owner.kind} pid ${owner.pid} (generation ${owner.generation})`,
    );
    this.name = "OwnerConflict";
  }
}

export interface ClaimOptions {
  mapId: string;
  kind?: OwnerRecord["kind"];
  /** Process generation published in the record and in the Host status file. */
  generation?: string;
  /** How long to wait for the previous owner to release before failing. */
  waitMs?: number;
  pollMs?: number;
  onWait?: (owner: OwnerRecord) => void;
}

export const lockFile = (storage: string) => path.join(storage, "owner.lock.json");
export const legacyDirectory = (storage: string) => path.join(storage, "owners");
export const legacyFile = (storage: string, token: string) =>
  path.join(legacyDirectory(storage), `${token}.json`);

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function alive(pid: number): Promise<boolean> {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error: any) {
    // EPERM means the process exists but belongs to another account.
    return error?.code === "EPERM";
  }
}

async function readRecord(file: string): Promise<OwnerRecord | undefined> {
  try {
    const parsed = JSON.parse(await fs.readFile(file, "utf8"));
    if (!Number.isInteger(parsed?.pid)) return undefined;
    return {
      pid: parsed.pid,
      token: String(parsed.token ?? ""),
      mapId: String(parsed.mapId ?? ""),
      kind: parsed.kind === "host" ? "host" : "window",
      generation: String(parsed.generation ?? parsed.token ?? ""),
      started: Number(parsed.started ?? 0),
    };
  } catch {
    return undefined;
  }
}

/** Live records written in the legacy layout, from windows or other Hosts. */
export async function liveOwners(
  storage: string,
  exceptToken?: string,
): Promise<OwnerRecord[]> {
  const files = [path.join(storage, "owner.json")];
  try {
    for (const name of await fs.readdir(legacyDirectory(storage)))
      if (name.endsWith(".json"))
        files.push(path.join(legacyDirectory(storage), name));
  } catch {}
  const live: OwnerRecord[] = [];
  for (const file of files) {
    const record = await readRecord(file);
    if (!record) continue;
    if (exceptToken && record.token === exceptToken) continue;
    if (await alive(record.pid)) live.push(record);
  }
  return live;
}

/** Write a complete record, then link it into place so it appears atomically. */
async function create(lock: string, record: OwnerRecord): Promise<boolean> {
  const temp = `${lock}.${record.token}.tmp`;
  await fs.writeFile(temp, JSON.stringify(record), { mode: 0o600 });
  try {
    await fs.link(temp, lock);
    return true;
  } catch (error: any) {
    if (error?.code === "EEXIST") return false;
    // Filesystems without hard links: fall back to exclusive create.
    try {
      await fs.writeFile(lock, JSON.stringify(record), {
        mode: 0o600,
        flag: "wx",
      });
      return true;
    } catch (fallback: any) {
      if (fallback?.code === "EEXIST") return false;
      throw fallback;
    }
  } finally {
    await fs.unlink(temp).catch(() => {});
  }
}

async function steal(lock: string): Promise<void> {
  const stale = `${lock}.stale-${randomUUID()}`;
  try {
    await fs.rename(lock, stale);
  } catch (error: any) {
    if (error?.code === "ENOENT") return;
    throw error;
  }
  await fs.unlink(stale).catch(() => {});
}

export class MapOwner {
  private released = false;
  private constructor(
    readonly storage: string,
    readonly record: OwnerRecord,
    private readonly lock: string,
    private readonly legacy: string,
  ) {}

  static async claim(storage: string, options: ClaimOptions): Promise<MapOwner> {
    const token = randomUUID();
    const record: OwnerRecord = {
      pid: process.pid,
      token,
      mapId: options.mapId,
      kind: options.kind ?? "host",
      generation: options.generation ?? token,
      started: Date.now(),
    };
    const lock = lockFile(storage);
    const legacy = legacyFile(storage, token);
    await fs.mkdir(storage, { recursive: true, mode: 0o700 });
    await fs.mkdir(legacyDirectory(storage), { recursive: true, mode: 0o700 });
    const deadline = Date.now() + (options.waitMs ?? 0);
    const poll = options.pollMs ?? 50;
    const wait = async (owner: OwnerRecord) => {
      options.onWait?.(owner);
      await delay(poll);
    };
    for (;;) {
      // A live owner in the legacy layout wins until it exits.
      const live = await liveOwners(storage, token);
      if (live.length) {
        if (Date.now() >= deadline) throw new OwnerConflict(live[0], storage);
        await wait(live[0]);
        continue;
      }
      if (!(await create(lock, record))) {
        const existing = await readRecord(lock);
        if (!existing) {
          // A record that cannot be parsed is a crash between create and write.
          await steal(lock);
          continue;
        }
        if (await alive(existing.pid)) {
          if (Date.now() >= deadline)
            throw new OwnerConflict(existing, storage);
          await wait(existing);
          continue;
        }
        await steal(lock);
        continue;
      }
      // Publish the legacy record so the window mode backs off, then re-check:
      // a window may have claimed in the instant before our record existed.
      await fs.writeFile(legacy, JSON.stringify(record), {
        mode: 0o600,
        flag: "wx",
      });
      const raced = await liveOwners(storage, token);
      if (raced.length) {
        await fs.unlink(legacy).catch(() => {});
        const held = await readRecord(lock);
        if (!held || held.token === token)
          await fs.unlink(lock).catch(() => {});
        throw new OwnerConflict(raced[0], storage);
      }
      return new MapOwner(storage, record, lock, legacy);
    }
  }

  describe() {
    return { ...this.record, storage: this.storage };
  }

  /** Remove only the records this process wrote. */
  async release(): Promise<void> {
    if (this.released) return;
    this.released = true;
    const legacy = await readRecord(this.legacy);
    if (!legacy || legacy.token === this.record.token)
      await fs.unlink(this.legacy).catch(() => {});
    const held = await readRecord(this.lock);
    if (!held || held.token === this.record.token)
      await fs.unlink(this.lock).catch(() => {});
  }
}

/** Read the current owner without claiming it. */
export async function describeOwner(
  storage: string,
): Promise<OwnerRecord | undefined> {
  const host = await readRecord(lockFile(storage));
  if (host && (await alive(host.pid))) return host;
  const live = await liveOwners(storage);
  return live[0];
}
