import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const { registerHandoffScheme, writeHandoffEntry } = require(path.join(here, "..", "handoff-registration.ts"));

const home = "/home/writer";
const appImage = "/opt/apps/Splitpage-0.6.0.AppImage";
const execPath = "/tmp/.mount_SplitAB/splitpage";
const appDir = "/src/splitpage/desktop";
const applications = "/home/writer/.local/share/applications";

function world({ platform = "linux", packaged = true, scheme = "splitpage", productName = "Splitpage", env = {}, failWrite = false, dir = appDir } = {}) {
  const calls = { protocolClient: [], written: [], xdgMime: [] };
  const app = {
    isPackaged: packaged,
    setAsDefaultProtocolClient: (...args) => { calls.protocolClient.push(args); return true; }
  };
  const options = {
    platform, app, scheme, productName, execPath, appDir: dir, env, home,
    writeFile: async (file, text) => {
      if (failWrite) throw new Error("read-only home");
      calls.written.push({ file, text });
    },
    runXdgMime: (args) => calls.xdgMime.push(args)
  };
  return { calls, register: () => registerHandoffScheme(options) };
}

const entry = (exec, scheme = "splitpage", name = "Splitpage") => [
  "[Desktop Entry]",
  "Type=Application",
  `Name=${name}`,
  `Exec=${exec} %u`,
  "Terminal=false",
  "NoDisplay=true",
  `MimeType=x-scheme-handler/${scheme};`,
  ""
].join("\n");

for (const platform of ["win32", "darwin"]) {
  test(`${platform} registers the packaged app through Electron`, async () => {
    const { calls, register } = world({ platform });
    await register();
    assert.deepEqual(calls.protocolClient, [["splitpage"]]);
    assert.deepEqual(calls.written, []);
    assert.deepEqual(calls.xdgMime, []);
  });

  test(`${platform} registers a development run with its own scheme and the app folder`, async () => {
    const { calls, register } = world({ platform, packaged: false, scheme: "splitpage-dev" });
    await register();
    assert.deepEqual(calls.protocolClient, [["splitpage-dev", execPath, [appDir]]]);
  });
}

test("an AppImage writes a handler entry that starts the AppImage file and makes it the default", async () => {
  const { calls, register } = world({ env: { APPIMAGE: appImage } });
  await register();
  assert.deepEqual(calls.written, [{ file: `${applications}/splitpage-handoff.desktop`, text: entry(`"${appImage}"`) }]);
  assert.deepEqual(calls.xdgMime, [["default", "splitpage-handoff.desktop", "x-scheme-handler/splitpage"]]);
  assert.deepEqual(calls.protocolClient, []);
});

test("the development build keeps its own scheme and entry on Linux", async () => {
  const { calls, register } = world({ scheme: "splitpage-dev", productName: "Splitpage 4.1 Dev Build", env: { APPIMAGE: appImage } });
  await register();
  assert.equal(calls.written[0].file, `${applications}/splitpage-dev-handoff.desktop`);
  assert.equal(calls.written[0].text, entry(`"${appImage}"`, "splitpage-dev", "Splitpage 4.1 Dev Build"));
  assert.deepEqual(calls.xdgMime, [["default", "splitpage-dev-handoff.desktop", "x-scheme-handler/splitpage-dev"]]);
});

test("an absolute XDG_DATA_HOME holds the entry and a relative one is ignored", async () => {
  const absolute = world({ env: { APPIMAGE: appImage, XDG_DATA_HOME: "/data/writer" } });
  await absolute.register();
  assert.equal(absolute.calls.written[0].file, "/data/writer/applications/splitpage-handoff.desktop");
  const relative = world({ env: { APPIMAGE: appImage, XDG_DATA_HOME: "data" } });
  await relative.register();
  assert.equal(relative.calls.written[0].file, `${applications}/splitpage-handoff.desktop`);
});

test("a packaged Linux app outside an AppImage starts its own executable", async () => {
  const { calls, register } = world();
  await register();
  assert.equal(calls.written[0].text, entry(`"${execPath}"`));
});

test("a Linux development run starts Electron with the app folder", async () => {
  const { calls, register } = world({ packaged: false, scheme: "splitpage-dev" });
  await register();
  assert.equal(calls.written[0].text, entry(`"${execPath}" "${appDir}"`, "splitpage-dev"));
});

test("a Linux development run ignores an APPIMAGE inherited from another program", async () => {
  const { calls, register } = world({ packaged: false, scheme: "splitpage-dev", env: { APPIMAGE: "/opt/OtherEditor.AppImage" } });
  await register();
  assert.equal(calls.written[0].text, entry(`"${execPath}" "${appDir}"`, "splitpage-dev"));
});

test("the Exec line quotes and escapes reserved characters in the path", async () => {
  const { calls, register } = world({ env: { APPIMAGE: "/opt/My Apps/a\"b`c$d\\e.AppImage" } });
  await register();
  assert.equal(calls.written[0].text, entry('"/opt/My Apps/a\\\\"b\\\\`c\\\\$d\\\\\\\\e.AppImage"'));
});

test("a percent sign in an argument after the executable is escaped", async () => {
  const { calls, register } = world({ packaged: false, scheme: "splitpage-dev", dir: "/src/100%/desktop" });
  await register();
  assert.equal(calls.written[0].text, entry(`"${execPath}" "/src/100%%/desktop"`, "splitpage-dev"));
});

const refused = {
  "a newline in the AppImage path": { env: { APPIMAGE: `${appImage}\nExec=evil` } },
  "a relative AppImage path": { env: { APPIMAGE: "Splitpage.AppImage" } },
  "a percent sign in the AppImage path": { env: { APPIMAGE: "/opt/Splitpage 100%.AppImage" } },
  "an equals sign in the AppImage path": { env: { APPIMAGE: "/opt/version=1/Splitpage.AppImage" } },
  "a control character in the product name": { productName: "Splitpage\nExec=evil", env: { APPIMAGE: appImage } },
  "an empty product name": { productName: "", env: { APPIMAGE: appImage } }
};

for (const [label, options] of Object.entries(refused)) {
  test(`Linux registers nothing for ${label}`, async () => {
    const { calls, register } = world(options);
    await register();
    assert.deepEqual(calls.written, []);
    assert.deepEqual(calls.xdgMime, []);
    assert.deepEqual(calls.protocolClient, []);
  });
}

test("a failed entry write neither throws nor changes the default handler", async () => {
  const { calls, register } = world({ env: { APPIMAGE: appImage }, failWrite: true });
  await register();
  assert.deepEqual(calls.xdgMime, []);
});

test("other platforms register nothing", async () => {
  const { calls, register } = world({ platform: "freebsd", env: { APPIMAGE: appImage } });
  await register();
  assert.deepEqual(calls, { protocolClient: [], written: [], xdgMime: [] });
});

test("the entry is written beside its final name and renamed into place", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "handoff-entry-"));
  try {
    const file = path.join(dir, "applications", "splitpage-handoff.desktop");
    await writeHandoffEntry(fs.promises, file, "first", "7");
    await writeHandoffEntry(fs.promises, file, "second", "7");
    assert.equal(fs.readFileSync(file, "utf8"), "second");
    assert.deepEqual(fs.readdirSync(path.dirname(file)), ["splitpage-handoff.desktop"]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("an existing symlink at the entry is replaced, and its target is left alone", async () => {
  const files = new Map([["/data/other.txt", "keep"]]);
  const links = new Map([["/data/applications/splitpage-handoff.desktop", "/data/other.txt"]]);
  const resolve = (file) => links.get(file) ?? file;
  const fakeFs = {
    mkdir: async () => {},
    writeFile: async (file, text, { flag }) => {
      assert.equal(flag, "wx");
      if (files.has(resolve(file)) || links.has(file)) throw Object.assign(new Error("exists"), { code: "EEXIST" });
      files.set(resolve(file), text);
    },
    rename: async (from, to) => {
      links.delete(to);
      files.set(to, files.get(from));
      files.delete(from);
    },
    rm: async (file) => { files.delete(file); }
  };
  await writeHandoffEntry(fakeFs, "/data/applications/splitpage-handoff.desktop", "entry", "7");
  assert.equal(files.get("/data/other.txt"), "keep");
  assert.equal(files.get("/data/applications/splitpage-handoff.desktop"), "entry");
  assert.equal(links.size, 0);
});
