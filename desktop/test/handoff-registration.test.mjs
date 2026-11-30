import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const { registerHandoffScheme } = require(path.join(here, "..", "handoff-registration.ts"));

const home = "/home/writer";
const appImage = "/opt/apps/Splitpage-0.6.0.AppImage";
const execPath = "/tmp/.mount_SplitAB/splitpage";
const appDir = "/src/splitpage/desktop";
const applications = "/home/writer/.local/share/applications";

function world({ platform = "linux", packaged = true, scheme = "splitpage", productName = "Splitpage", env = {}, failWrite = false } = {}) {
  const calls = { protocolClient: [], written: [], xdgMime: [] };
  const app = {
    isPackaged: packaged,
    setAsDefaultProtocolClient: (...args) => { calls.protocolClient.push(args); return true; }
  };
  const options = {
    platform, app, scheme, productName, execPath, appDir, env, home,
    writeFile: (file, text) => {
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
  test(`${platform} registers the packaged app through Electron`, () => {
    const { calls, register } = world({ platform });
    register();
    assert.deepEqual(calls.protocolClient, [["splitpage"]]);
    assert.deepEqual(calls.written, []);
    assert.deepEqual(calls.xdgMime, []);
  });

  test(`${platform} registers a development run with its own scheme and the app folder`, () => {
    const { calls, register } = world({ platform, packaged: false, scheme: "splitpage-dev" });
    register();
    assert.deepEqual(calls.protocolClient, [["splitpage-dev", execPath, [appDir]]]);
  });
}

test("an AppImage writes a handler entry that starts the AppImage file and makes it the default", () => {
  const { calls, register } = world({ env: { APPIMAGE: appImage } });
  register();
  assert.deepEqual(calls.written, [{ file: `${applications}/splitpage-handoff.desktop`, text: entry(`"${appImage}"`) }]);
  assert.deepEqual(calls.xdgMime, [["default", "splitpage-handoff.desktop", "x-scheme-handler/splitpage"]]);
  assert.deepEqual(calls.protocolClient, []);
});

test("the development build keeps its own scheme and entry on Linux", () => {
  const { calls, register } = world({ scheme: "splitpage-dev", productName: "Splitpage 4.1 Dev Build", env: { APPIMAGE: appImage } });
  register();
  assert.equal(calls.written[0].file, `${applications}/splitpage-dev-handoff.desktop`);
  assert.equal(calls.written[0].text, entry(`"${appImage}"`, "splitpage-dev", "Splitpage 4.1 Dev Build"));
  assert.deepEqual(calls.xdgMime, [["default", "splitpage-dev-handoff.desktop", "x-scheme-handler/splitpage-dev"]]);
});

test("an absolute XDG_DATA_HOME holds the entry and a relative one is ignored", () => {
  const absolute = world({ env: { APPIMAGE: appImage, XDG_DATA_HOME: "/data/writer" } });
  absolute.register();
  assert.equal(absolute.calls.written[0].file, "/data/writer/applications/splitpage-handoff.desktop");
  const relative = world({ env: { APPIMAGE: appImage, XDG_DATA_HOME: "data" } });
  relative.register();
  assert.equal(relative.calls.written[0].file, `${applications}/splitpage-handoff.desktop`);
});

test("a packaged Linux app outside an AppImage starts its own executable", () => {
  const { calls, register } = world();
  register();
  assert.equal(calls.written[0].text, entry(`"${execPath}"`));
});

test("a Linux development run starts Electron with the app folder", () => {
  const { calls, register } = world({ packaged: false, scheme: "splitpage-dev" });
  register();
  assert.equal(calls.written[0].text, entry(`"${execPath}" "${appDir}"`, "splitpage-dev"));
});

test("the Exec line quotes and escapes reserved characters in the path", () => {
  const { calls, register } = world({ env: { APPIMAGE: "/opt/My Apps/a\"b`c$d\\e%f.AppImage" } });
  register();
  assert.equal(calls.written[0].text, entry('"/opt/My Apps/a\\\\"b\\\\`c\\\\$d\\\\\\\\e%%f.AppImage"'));
});

const refused = {
  "a newline in the AppImage path": { env: { APPIMAGE: `${appImage}\nExec=evil` } },
  "a relative AppImage path": { env: { APPIMAGE: "Splitpage.AppImage" } },
  "a control character in the product name": { productName: "Splitpage\nExec=evil", env: { APPIMAGE: appImage } },
  "an empty product name": { productName: "", env: { APPIMAGE: appImage } }
};

for (const [label, options] of Object.entries(refused)) {
  test(`Linux registers nothing for ${label}`, () => {
    const { calls, register } = world(options);
    register();
    assert.deepEqual(calls.written, []);
    assert.deepEqual(calls.xdgMime, []);
    assert.deepEqual(calls.protocolClient, []);
  });
}

test("a failed entry write neither throws nor changes the default handler", () => {
  const { calls, register } = world({ env: { APPIMAGE: appImage }, failWrite: true });
  assert.doesNotThrow(register);
  assert.deepEqual(calls.xdgMime, []);
});

test("other platforms register nothing", () => {
  const { calls, register } = world({ platform: "freebsd", env: { APPIMAGE: appImage } });
  register();
  assert.deepEqual(calls, { protocolClient: [], written: [], xdgMime: [] });
});
