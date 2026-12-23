import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { restoreDesktop, useDesktopForTest } from "../../src/adapters/desktop/desktop-port.ts";
import { assetFilesPort, createAssetFilesPort } from "../../src/bootstrap/wiring/ports/asset-files.ts";

type Dependencies = Parameters<typeof createAssetFilesPort>[0];

function harness(desktop: Dependencies["desktop"] = () => null) {
  const writeClipboard = mock.fn<Dependencies["writeClipboard"]>(async () => {});
  const openWindow = mock.fn<Dependencies["openWindow"]>();
  const showNotice = mock.fn<Dependencies["showNotice"]>();
  const port = createAssetFilesPort({ desktop, writeClipboard, openWindow, showNotice });
  return { ...port, writeClipboard, openWindow, showNotice };
}

const assetPath = "edit/gfx/title-card.mogrt";
const rejectedLinks = ["javascript:alert(1)", "file:///tmp/secret", "/relative", "https:example.com", " "];

test("desktop asset picking and reveal delegate to the current bridge", async () => {
  const pickAssetPath = mock.fn(async () => assetPath);
  const revealPath = mock.fn<(path: string) => Promise<{ ok: true }>>(async () => ({ ok: true }));
  const supported = { pickAssetPath, revealPath };
  let desktop: Partial<typeof supported> = {};
  const port = harness(() => desktop);

  assert.equal(port.files.canPick(), false);
  assert.equal(await port.files.pick(), null);
  desktop = supported;
  assert.equal(port.files.canPick(), true);
  assert.equal(await port.files.pick(), assetPath);
  assert.equal(pickAssetPath.mock.callCount(), 1);
  await port.files.reveal(" ");
  await port.files.reveal("  " + assetPath + " ");
  assert.deepEqual(revealPath.mock.calls.map((call) => call.arguments), [[assetPath]]);
  assert.equal(port.showNotice.mock.callCount(), 0);
  assert.equal(port.writeClipboard.mock.callCount(), 0);
  assert.equal(port.openWindow.mock.callCount(), 0);
});

test("desktop reveal accepts a path pasted from Windows Copy as path", async () => {
  const path = "C:\\Rushes\\Day 1\\harbour.mov";
  const revealPath = mock.fn<(path: string) => Promise<{ ok: true }>>(async () => ({ ok: true }));
  const port = harness(() => ({ revealPath }));
  await port.files.reveal('  "' + path + '"  ');
  assert.deepEqual(revealPath.mock.calls.map(call => call.arguments), [[path]]);
});

for (const [code, message] of [
  ["GONE", "File not found"],
  ["REFUSED", "Cannot open that path"],
  ["OPEN_FAILED", "Could not open in file manager"]
] as const) {
  test("desktop reveal reports " + code, async () => {
    const port = harness(() => ({ revealPath: async () => ({ ok: false, code }) }));

    await port.files.reveal(assetPath);

    assert.deepEqual(port.showNotice.mock.calls.map((call) => call.arguments), [[message, "warn"]]);
    assert.equal(port.writeClipboard.mock.callCount(), 0);
    assert.equal(port.openWindow.mock.callCount(), 0);
  });
}

test("desktop reveal reports a rejected bridge call", async () => {
  const port = harness(() => ({ revealPath: async () => { throw new Error("IPC unavailable"); } }));

  await port.files.reveal(assetPath);

  assert.deepEqual(port.showNotice.mock.calls.map((call) => call.arguments), [["Could not open in file manager", "warn"]]);
});

test("desktop reveal falls back to copying when the bridge reports UNAVAILABLE", async () => {
  const port = harness(() => ({ revealPath: async () => ({ ok: false, code: "UNAVAILABLE" }) }));

  await port.files.reveal("  " + assetPath + "  ");

  assert.deepEqual(port.writeClipboard.mock.calls.map((call) => call.arguments), [[assetPath]]);
  assert.deepEqual(port.showNotice.mock.calls.map((call) => call.arguments), [["Path copied — open it from your file manager", "ok"]]);
  assert.equal(port.openWindow.mock.callCount(), 0);
});

test("browser asset reveal copies a trimmed path and handles clipboard rejection", async () => {
  const port = harness();
  assert.equal(port.files.canPick(), false);
  assert.equal(await port.files.pick(), null);
  await port.files.reveal(" ");
  await port.files.reveal("  " + assetPath + " ");
  port.writeClipboard.mock.mockImplementationOnce(async () => { throw new Error("Clipboard denied"); });
  await port.files.reveal(assetPath);

  assert.deepEqual(port.writeClipboard.mock.calls.map((call) => call.arguments), [[assetPath], [assetPath]]);
  assert.deepEqual(port.showNotice.mock.calls.map((call) => call.arguments), [
    ["Path copied — open it from your file manager", "ok"],
    ["Copy the path to open it from your file manager", "warn"]
  ]);
  assert.equal(port.openWindow.mock.callCount(), 0);
});

test("only HTTP and HTTPS URLs open through the desktop bridge", () => {
  const openExternal = mock.fn<(url: unknown) => void>();
  const port = harness(() => ({ openExternal }));
  port.links.open("  https://example.com  ");
  port.links.open("http://example.com");
  for (const url of rejectedLinks) port.links.open(url);

  assert.deepEqual(openExternal.mock.calls.map((call) => call.arguments), [["https://example.com"], ["http://example.com"]]);
  assert.equal(port.openWindow.mock.callCount(), 0);
});

test("only HTTP and HTTPS URLs open in a separate browser tab", () => {
  const port = harness();
  port.links.open("  https://example.com  ");
  port.links.open("http://example.com");
  for (const url of rejectedLinks) port.links.open(url);

  assert.deepEqual(port.openWindow.mock.calls.map((call) => call.arguments), [
    ["https://example.com", "_blank", "noopener,noreferrer"],
    ["http://example.com", "_blank", "noopener,noreferrer"]
  ]);
});

test("the default asset port follows desktop bridge attachment", async () => {
  useDesktopForTest(null);
  const { files } = assetFilesPort();
  try {
    assert.equal(files.canPick(), false);
    useDesktopForTest({ pickAssetPath: async () => assetPath });
    assert.equal(files.canPick(), true);
    assert.equal(await files.pick(), assetPath);
    useDesktopForTest(null);
    assert.equal(await files.pick(), null);
  } finally {
    restoreDesktop();
  }
});
