import assert from "node:assert/strict";
import { test } from "node:test";
import { desktopHandoffHref, desktopHandoffScheme, readDesktopHandoff } from "../../shared/shared-script.ts";

const ids = { deployment: "Relay_1", script: "Script-2" };
const path = "splitpage://open";
const query = "deployment=Relay_1&script=Script-2";
const link = `${path}?${query}`;

test("only the packaged release identity uses the production scheme", () => {
  assert.equal(desktopHandoffScheme(true, "Splitpage"), "splitpage");
  assert.equal(desktopHandoffScheme(false, "Splitpage"), "splitpage-dev");
  assert.equal(desktopHandoffScheme(true, "Splitpage 4.1 Dev Build"), "splitpage-dev");
});

test("handoff links carry only the deployment and script IDs", () => {
  assert.equal(desktopHandoffHref({ ...ids, token: "private", relayUrl: "https://example.com" }), link);
  assert.equal(desktopHandoffHref({ ...ids, script: "with a space" }), null);
  assert.deepEqual(readDesktopHandoff(["--flag", link, "local.md"], "splitpage"), ids);
  assert.deepEqual(readDesktopHandoff([`${path}/?script=Script-2&deployment=Relay_1`], "splitpage"), ids);
  const longest = "x".repeat(64);
  assert.deepEqual(readDesktopHandoff([`${path}/?script=${longest}&deployment=${longest}`], "splitpage"),
    { script: longest, deployment: longest });
});

test("a launch takes exactly one handoff argument for the build's own scheme", () => {
  const dev = link.replace("splitpage:", "splitpage-dev:");
  assert.deepEqual(readDesktopHandoff([dev], "splitpage-dev"), ids);
  for (const args of [[], [dev], [link, link], [link, dev], [link, "splitpage://app/index.html"]]) {
    assert.equal(readDesktopHandoff(args, "splitpage"), null);
  }
  assert.equal(readDesktopHandoff([link], "splitpage-dev"), null);
});

const refused = {
  "internal app page": `splitpage://app/index.html?${query}`,
  "internal tab strip": `splitpage://tabstrip/index.html?${query}`,
  "Markdown extension": `${path}?${query}.md`,
  "external host": `splitpage://open.example.com?${query}`,
  "host case": `splitpage://Open?${query}`,
  "noncanonical scheme": `Splitpage://open?${query}`,
  "unrelated scheme": `https://open?${query}`,
  port: `${path}:443?${query}`,
  path: `${path}/nested?${query}`,
  "path normalization": `${path}/./?${query}`,
  userinfo: `splitpage://user@open?${query}`,
  credentials: `splitpage://user:password@open?${query}`,
  "empty userinfo": `splitpage://@open?${query}`,
  fragment: `${link}#token`,
  "empty fragment": `${link}#`,
  "missing script": `${path}?deployment=Relay_1`,
  "missing deployment": `${path}?script=Script-2`,
  "empty script": `${path}?deployment=Relay_1&script=`,
  "unknown field": `${path}?${query}&relay=elsewhere`,
  "unknown field instead of script": `${path}?deployment=Relay_1&token=private`,
  "duplicate script": `${link}&script=another`,
  "duplicate deployment with two fields": `${path}?deployment=Relay_1&deployment=another`,
  "trailing separator": `${link}&`,
  "percent-encoded key": `${path}?deployment=Relay_1&%73cript=Script-2`,
  "percent-encoded fragment": `${link}%23token`,
  "trailing newline": `${link}\n`,
  "leading whitespace": ` ${link}`,
  "too-long ID": `${path}?deployment=Relay_1&script=${"s".repeat(65)}`,
  "oversized input": `${link}${"x".repeat(65_536)}`
};

for (const [label, argument] of Object.entries(refused)) {
  test(`handoff rejects ${label}`, () => assert.equal(readDesktopHandoff([argument], "splitpage"), null));
}
