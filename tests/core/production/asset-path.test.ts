import test from "node:test";
import assert from "node:assert/strict";
import { sendableAssetPath } from "../../../src/core/production/asset-path.ts";

test("a path on this computer is sent as its file name only", () => {
  for (const [path, name] of [
    ["C:\\Users\\someone\\Client\\end title.wav", "end title.wav"],
    ["d:/footage/matte.exr", "matte.exr"],
    ["C:matte.exr", "matte.exr"],
    ["\\\\studio-nas\\projects\\mix.wav", "mix.wav"],
    ["//studio-nas/projects/mix.wav", "mix.wav"],
    ["/Users/someone/Movies/plate.mov", "plate.mov"],
    ["~/Movies/plate.mov", "plate.mov"],
    ["file:///C:/Users/someone/plate.mov", "plate.mov"],
    ["\"C:\\Users\\someone\\copied as path.wav\"", "copied as path.wav"],
    [" /Users/someone/stems/ ", "stems"],
    ["C:\\", ""]
  ] as const) assert.equal(sendableAssetPath(path), name, path);
});

test("links and paths beside the script are sent as written", () => {
  for (const path of ["https://example.org/fx?a=1|2&b=3", "dropbox://team/fx.mov", "assets/plates & mattes/title.exr",
    "edit\\rain.wav", "rain.wav", "=formula.wav", "\"quoted name\".wav", ""]) {
    assert.equal(sendableAssetPath(path), path);
  }
});
