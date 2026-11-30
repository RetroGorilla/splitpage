import type * as Account from "../shared/relay-account.ts";
import type * as NodeCrypto from "node:crypto";
import type * as NodeFs from "node:fs";
import type * as NodePath from "node:path";

const { createHash }: typeof NodeCrypto = require("node:crypto");
const fs: typeof NodeFs = require("node:fs");
const { join }: typeof NodePath = require("node:path");

function createDesktopRelayAccount(userData: string, keyStore: {
  encryptString: (text: string) => Buffer;
  decryptString: (bytes: Buffer) => string;
  isEncryptionAvailable: () => boolean;
  getSelectedStorageBackend?: () => string;
}, account: typeof Account, origin: string, allowLoopback: boolean, request: typeof fetch = fetch) {
  const directory = join(userData, "relay-accounts");
  const pathFor = (key: string) => join(directory, createHash("sha256").update(key).digest("hex") + ".enc");
  function requireKeyStore() {
    if (!keyStore.isEncryptionAvailable() || keyStore.getSelectedStorageBackend?.() === "basic_text") {
      throw new Error("The operating system key store is unavailable.");
    }
  }
  return account.createRelayAccountClient({
    read(key) {
      requireKeyStore();
      try {
        const bytes = fs.readFileSync(pathFor(key));
        return account.readStoredRelayAccount(JSON.parse(keyStore.decryptString(bytes)));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
      }
    },
    save(key, record) {
      requireKeyStore();
      const path = pathFor(key);
      const pending = path + ".new";
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
      try {
        fs.writeFileSync(pending, keyStore.encryptString(JSON.stringify(record)), { mode: 0o600, flush: true });
        fs.renameSync(pending, path);
      } finally {
        fs.rmSync(pending, { force: true });
      }
    },
    erase(key) {
      fs.rmSync(pathFor(key), { force: true });
      fs.rmSync(pathFor(key) + ".new", { force: true });
    }
  }, {
    origin, request, parse: URL.parse, timeout: () => AbortSignal.timeout(15_000),
    allowHttp: url => allowLoopback && url.hostname === "127.0.0.1"
  });
}

export type { createDesktopRelayAccount };
module.exports = { createDesktopRelayAccount };
