import * as vscode from "vscode";
import type { HostChannel } from "../runtime/hostChannel";
import { pathApi } from "../shared/paths";
import type { EndpointConfig, Entry, Ref } from "../shared/types";

const LIMIT = 64 * 1048576;

/**
 * Read-only file provider for a map owned by a Host.
 *
 * The trial path opens metadata and bounded chunks; every mutation stays with
 * the original window mode until it is wired to the same job lock on the Host.
 * Refusing writes here is deliberate: it keeps a second writer from reaching
 * the map through an API the Host never arbitrates.
 */
export class HostFileProvider
  implements vscode.FileSystemProvider, vscode.Disposable
{
  private events = new vscode.EventEmitter<vscode.FileChangeEvent[]>();
  readonly onDidChangeFile = this.events.event;
  constructor(
    private channel: HostChannel,
    private endpoints: () => EndpointConfig[],
  ) {}
  private kind(endpoint: string) {
    return this.endpoints().find((e) => e.id === endpoint)?.kind;
  }
  uri(r: Ref) {
    const windows = this.kind(r.endpoint) === "windows";
    return vscode.Uri.from({
      scheme: windows ? "workspacemap-win" : "workspacemap",
      authority: r.endpoint,
      path: windows ? "/" + r.path.replaceAll("\\", "/") : r.path,
    });
  }
  private ref(uri: vscode.Uri): Ref {
    return {
      endpoint: uri.authority,
      path:
        uri.scheme === "workspacemap-win"
          ? uri.path.slice(1).replaceAll("/", "\\")
          : uri.path,
    };
  }
  private type(e: Entry) {
    return e.kind === "directory"
      ? vscode.FileType.Directory
      : e.kind === "symlink"
        ? vscode.FileType.SymbolicLink |
          (e.targetKind === "directory"
            ? vscode.FileType.Directory
            : vscode.FileType.File)
        : e.kind === "file"
          ? vscode.FileType.File
          : vscode.FileType.Unknown;
  }
  async stat(uri: vscode.Uri): Promise<vscode.FileStat> {
    const s = await this.channel.stat(this.ref(uri));
    return { type: this.type(s), ctime: s.ctime, mtime: s.mtime, size: s.size };
  }
  async readDirectory(uri: vscode.Uri): Promise<[string, vscode.FileType][]> {
    const ref = this.ref(uri);
    const result: [string, vscode.FileType][] = [];
    let cursor: string | undefined;
    do {
      const page = await this.channel.list(ref, cursor);
      result.push(
        ...page.entries.map(
          (e) => [e.name, this.type(e)] as [string, vscode.FileType],
        ),
      );
      cursor = page.cursor;
    } while (cursor);
    return result;
  }
  async readFile(uri: vscode.Uri): Promise<Uint8Array> {
    const ref = this.ref(uri);
    const s = await this.channel.stat(ref);
    if (s.size > LIMIT)
      throw vscode.FileSystemError.Unavailable(
        "文件大于 64 MiB；使用文件传输到本机后打开",
      );
    const parts: Buffer[] = [];
    for (let offset = 0; offset < s.size; offset += 1048576)
      parts.push(
        await this.channel.read(
          ref,
          offset,
          Math.min(1048576, s.size - offset),
        ),
      );
    return Buffer.concat(parts);
  }
  private locked() {
    return vscode.FileSystemError.NoPermissions(
      "试用模式只读：写入沿用原窗口模式，或在前述 PR 接到 Host 的同一作业锁后再开放",
    );
  }
  async writeFile() {
    throw this.locked();
  }
  async createDirectory() {
    throw this.locked();
  }
  async delete() {
    throw this.locked();
  }
  async rename() {
    throw this.locked();
  }
  watch(uri: vscode.Uri): vscode.Disposable {
    // The Host publishes job events, not per-directory watches; a reopened
    // directory re-reads through stat/list, so no synthetic events are needed.
    void uri;
    return { dispose() {} };
  }
  /** Tell the editor that a job touched this directory, if it is open. */
  invalidate(ref: Ref) {
    try {
      this.events.fire([
        { type: vscode.FileChangeType.Changed, uri: this.uri(ref) },
      ]);
    } catch {}
  }
  parent(r: Ref): Ref | undefined {
    const config = this.endpoints().find((e) => e.id === r.endpoint);
    if (!config) return undefined;
    const dir = pathApi(config).dirname(r.path);
    if (!dir || dir === r.path) return undefined;
    return { endpoint: r.endpoint, path: dir };
  }
  dispose() {
    this.events.dispose();
  }
}
