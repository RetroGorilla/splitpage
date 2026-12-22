import { mimeForFilename } from "../../../shared/file-names.ts";
import { concatBytes, strBytes } from "../formats/bytes.ts";
import { desktopPort } from "./desktop-port.ts";
import type { DesktopFileEntry, DesktopPort } from "./desktop-port.ts";

export interface DesktopWritable {
  readonly write: (chunk: unknown) => Promise<void>;
  readonly close: () => Promise<{ readonly lastModified: number } | undefined>;
}

export interface DesktopFileHandle {
  readonly kind: "file";
  name: string;
  readonly _desktopId: string;
  readonly getFile: () => Promise<File>;
  readonly createWritable: () => Promise<DesktopWritable>;
  readonly queryPermission: () => Promise<"granted">;
  readonly requestPermission: () => Promise<"granted">;
  readonly isSameEntry: (other: unknown) => Promise<boolean>;
  readonly stat: () => Promise<{ readonly lastModified: number; readonly size: number } | null>;
  readonly holdSave: () => void;
  readonly releasePick: () => void;
}

function bundleRefusalReason(refused: { readonly reason: string; readonly folder: string; readonly name: string; readonly count?: number }): string {
  const folder = "“" + refused.folder + "”";
  if (refused.reason === "missing") {
    const n = typeof refused.count === "number" && refused.count > 1 ? refused.count : 1;
    return (n === 1 ? "1 linked file is" : n + " linked files are") + " missing from " + folder + ". Restore " + (n === 1 ? "it" : "them") +
      ", or remove " + (n === 1 ? "its link" : "their links") + ", then save again";
  }
  if (refused.reason === "unlinkable") return "“" + refused.name + "” in " + folder + " is on a network share, so the new script cannot link to it there. Save again and copy the files";
  if (refused.reason === "clash") return folder + " already has a different “" + refused.name + "”. Rename or move that file, then save again";
  if (refused.reason === "cancelled") return "copying the files to " + folder + " was stopped, so the script was not saved there";
  return "“" + refused.name + "” could not be copied to " + folder + ", so the script was not saved there";
}

export function bundleRefusalText(refused: { readonly reason: string; readonly folder: string; readonly name: string; readonly copied: number; readonly count?: number }): string {
  const reason = bundleRefusalReason(refused);
  const copied = refused.copied;
  if (!(copied > 0)) return reason;
  return reason + ". " + (copied === 1 ? "1 file was" : copied + " files were") + " already copied to “" + refused.folder + "” and " +
    (copied === 1 ? "is" : "are") + " still there";
}

function bridge(): DesktopPort {
  const port = desktopPort();
  if (!port) throw new Error("The desktop bridge is not available");
  return port;
}

function chunkBytes(chunk: unknown): Uint8Array | Promise<Uint8Array> {
  if (typeof chunk === "string") return strBytes(chunk);
  if (chunk instanceof Blob) return chunk.arrayBuffer().then(function (buf) { return new Uint8Array(buf); });
  if (chunk instanceof ArrayBuffer) return new Uint8Array(chunk);
  if (ArrayBuffer.isView(chunk)) return new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  return strBytes(String(chunk));
}

export function makeDesktopHandle(entry: Pick<DesktopFileEntry, "id" | "name"> | undefined): DesktopFileHandle {
  const id = (entry as NonNullable<typeof entry>).id;
  let name = (entry as NonNullable<typeof entry>).name;
  const handle: DesktopFileHandle = {
    kind: "file",
    name: name,
    _desktopId: id,
    getFile: function () {
      return bridge().readFile(id).then(function (fresh) {
        name = fresh.name || name;
        handle.name = name;
        const bytes = fresh.bytes instanceof Uint8Array ? fresh.bytes : new Uint8Array(fresh.bytes || []);
        return new File([bytes as BlobPart], name, { lastModified: fresh.lastModified, type: mimeForFilename(name) as string });
      });
    },
    createWritable: function () {
      const chunks: Uint8Array[] = [];
      return Promise.resolve({
        write: function (chunk: unknown) {
          const bytes = chunkBytes(chunk);
          if (bytes instanceof Uint8Array) {
            chunks.push(bytes);
            return Promise.resolve();
          }
          return bytes.then(function (b) { chunks.push(b); });
        },
        close: function () {
          return bridge().writeFile(id, concatBytes(chunks)).then(function (written) {
            const refused = written && written.bundleRefused;
            if (refused) throw new Error(bundleRefusalText(refused));
            const stamp = written && written.lastModified;
            return typeof stamp === "number" && isFinite(stamp) ? { lastModified: stamp } : undefined;
          });
        }
      });
    },
    queryPermission: function () { return Promise.resolve("granted" as const); },
    requestPermission: function () { return Promise.resolve("granted" as const); },
    isSameEntry: async function (other: unknown) {
      const otherId = other ? (other as { _desktopId?: unknown })._desktopId : null;
      if (typeof otherId !== "string") return false;
      return otherId === id || (await bridge().sameFile(id, otherId)) === true;
    },
    stat: function () { return bridge().statFile(id); },
    holdSave: function () { bridge().holdSaveFile(id); },
    releasePick: function () { bridge().releaseSavePick(id); }
  };
  return handle;
}
