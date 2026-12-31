import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer as createHttpServer, request } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { connect, createServer } from "node:net";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import process from "node:process";
import { test } from "node:test";
import { setTimeout as delayFor } from "node:timers/promises";
import { fileURLToPath, URL } from "node:url";
import { promisify } from "node:util";
import { build } from "../../../build.mjs";
import { seedRelaySession } from "../../../tests/adapters/collab/native/relay-harness.ts";
import { appendText, ORIGIN, serverHarness } from "../../../tests/adapters/collab/native/server-harness.ts";
import { imageRecordOf } from "../../../src/core/document/media.ts";

const exec = promisify(execFile);
const driver = fileURLToPath(new URL("./driver.mjs", import.meta.url));

test("two signed-in browsers claim and transfer ownership, then use the editor restore switch", { timeout: 75_000 }, async t => {
  const kit = serverHarness(t, 70_000);
  const origin = "http://127.0.0.1:" + await freePort();
  const deployment = randomUUID();
  await writeShell(kit.directory);
  const relay = kit.launch({ SPLITPAGE_PORT: new URL(origin).port, SPLITPAGE_ALLOWED_ORIGINS: origin,
    SPLITPAGE_DEPLOYMENT_ID: deployment, SPLITPAGE_APP_DIR: kit.directory });

  async function enrol(name, file) {
    const { accountId, code } = await createAccount(kit, relay, name);
    const grant = await relay.owner(`accounts/${accountId}/hosting`, { method: "PATCH", body: '{"canHost":true,"maxScripts":2}' });
    assert.equal(grant.status, 204);
    await writeFile(join(kit.directory, file), `<!doctype html><a id="enrol" href="${origin}/?enrol#${code}">Enrol</a>`);
    return { accountId, commands: [
      `open /${file}`, "click #enrol", "wait document.getElementById('settings-modal')?.hidden===false",
      "wait document.querySelector('#settings-account-enrol:not([aria-disabled=true])')", "click #settings-account-enrol",
      `wait document.querySelector('#settings-account-name')?.textContent===${JSON.stringify("Signed in as " + name)}`,
      "click #settings-modal [data-settings-action=close]", "wait document.querySelectorAll('#rows .row').length > 0",
      "eval window.samePage=true"
    ] };
  }

  const sender = await enrol("First Host", "first-host.html");
  const recipient = await enrol("Second Host", "second-host.html");
  const { scriptId, owner, guest } = await relay.createScriptWithCredentials(randomUUID(), kit.seed());
  kit.redact(owner.token, guest.token);
  const phases = new Set();
  const waiting = new Map();
  const probe = createHttpServer((request, response) => {
    response.setHeader("Access-Control-Allow-Origin", origin);
    const key = request.url;
    if (request.method === "POST") {
      phases.add(key);
      for (const pending of waiting.get(key) ?? []) pending.writeHead(204).end();
      waiting.delete(key);
    }
    if (phases.has(key)) response.writeHead(204).end();
    else waiting.set(key, [...(waiting.get(key) ?? []), response]);
  });
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  t.after(() => new Promise(resolve => { probe.close(resolve); probe.closeAllConnections(); }));
  const phase = key => `http://127.0.0.1:${probe.address().port}/${key}`;
  const mark = key => `expect fetch('${phase(key)}',{method:'POST'}).then(reply=>reply.status===204)`;
  const waitFor = key => `expect fetch('${phase(key)}',{signal:AbortSignal.timeout(12000)}).then(reply=>reply.status===204)`;
  const query = selector => `document.querySelector(${JSON.stringify(selector)})`;
  const enabled = selector => query(`${selector}:not([hidden]):not(:disabled)`);
  const panel = "[data-sharing-people]";
  const naming = "[data-sharing=naming]", restorePermission = "[data-restore-permission]";
  const restore = "[data-shared-history=restore]";
  const row = "#rows .cell-editable[data-field=audioText]";
  const status = query(`${panel} [role=status]`);
  const word = "window.__sharedTest.read().app.rows[0].audioText";
  const openHistory = ["click #btn-file", "click [data-file-action=history]", `wait ${query('[data-shared-version="1"]')}`,
    'click [data-shared-version="1"]', `wait ${query(restore)}`];
  const openSharing = ["click #shared-pill", `click ${panel} summary`];
  const senderSuite = [
    ...sender.commands,
    `eval window.entered=__sharedTest.enterRetained(${JSON.stringify({ deployment, script: scriptId,
      relayUrl: origin.replace("http:", "ws:"), invitation: { token: owner.token, guestLinkToken: guest.token, accountLevel: "owner" } })});true`,
    "expect entered.then(result=>result.ok)",
    `wait ${query("#shared-pill")}?.getAttribute('aria-label').includes('Connected')`,
    ...openSharing,
    `wait ${enabled("[data-ownership-claim]")}`,
    `expect ${query(naming)}.getAttribute('aria-checked')==='false' && ${query(restorePermission)}.getAttribute('aria-checked')==='false'`,
    "click [data-ownership-claim]", `wait ${status}.textContent==='This script now belongs to your account.'`,
    `wait ${enabled(naming)}`, `click ${naming}`, `wait ${query(naming)}.getAttribute('aria-checked')==='true'`,
    `expect ${query(restorePermission)}.getAttribute('aria-checked')==='false'`,
    `eval ${query("[data-ownership-account]")}.value=${JSON.stringify(recipient.accountId)};true`,
    "click [data-ownership-send]", `wait ${status}.textContent==='Ownership offered.'`,
    `expect ${query("[data-ownership-outgoing]")}.textContent.includes('From First Host') && ${query("[data-ownership-outgoing]")}.textContent.includes('to Second Host')`,
    "eval (()=>{const banner=document.getElementById('collab-access-banner');window.sawAccessBanner=!banner.hidden;new MutationObserver(()=>{window.sawAccessBanner||=!banner.hidden}).observe(banner,{attributes:true,attributeFilter:['hidden']});const original=fetch;window.fetch=async(url,init)=>{if(init?.method==='POST'&&String(url).endsWith('/account-credential'))await new Promise(resolve=>{window.releaseHandoff=resolve});return original(url,init)};return true})()",
    mark("offered"),
    "wait typeof releaseHandoff==='function'",
    "expect !sawAccessBanner && document.getElementById('collab-access-banner').hidden",
    "click [data-sharing=close]",
    `click ${row}`, "key End", "press x", `wait ${word}==='wordx'`,
    "eval releaseHandoff();true",
    `wait ${query("#shared-pill")}.getAttribute('aria-label').includes('Editor · Connected')`,
    `expect samePage && !sawAccessBanner && ${query("[data-sharing=stop]")}.hidden && ${query("[data-sharing-members]")}.hidden`,
    `expect ${word}==='wordx'`,
    ...openHistory, `expect ${query(restore)}.disabled`,
    `expect ${query("#history-list")}.textContent.includes('You don’t have permission to restore for everyone.')`,
    "click #history-close", mark("edited"), waitFor("allowed"),
    ...openHistory, `expect !${query(restore)}.disabled`, mark("ready-to-refuse"), waitFor("forbidden"),
    `click ${restore}`, "click [data-restore-confirm]",
    "wait document.body.textContent.includes('You don’t have permission to restore for everyone.')",
    `expect ${word}==='wordx'`, "click #history-close", mark("refused"), waitFor("allowed-again"),
    ...openHistory, `expect !${query(restore)}.disabled`, `click ${restore}`, "click [data-restore-confirm]", `wait ${word}==='word'`,
    `wait ${query('[aria-label="Recent restore backups"]')}?.textContent.includes('First Host restored')`, mark("finished"), "quit"
  ];
  const recipientSuite = [
    ...recipient.commands, waitFor("offered"),
    "click #btn-file", "click [data-file-action=sharing-and-people]",
    `wait ${enabled("[data-ownership-decision=accept]")}`,
    `expect ${query("[data-ownership-offers]")}.textContent.includes(${JSON.stringify("Script ID " + scriptId)})`,
    `expect ${query("[data-ownership-offers]")}.textContent.includes('From First Host') && ${query("[data-ownership-offers]")}.textContent.includes('to Second Host')`,
    "eval (()=>{const original=fetch;window.fetch=async(url,init)=>{const response=await original(url,init);if(init?.method==='POST'&&String(url).endsWith('/accept')&&response.status===201){window.replayedAcceptance=true;await response.body.cancel();return Response.json({reason:'accepted'},{status:409})}return response};return true})()",
    "click [data-ownership-decision=accept]",
    `wait ${enabled("[data-sharing=stop]")} && ${enabled(restorePermission)} && ${enabled(naming)}`,
    `expect samePage && replayedAcceptance && ${query(naming)}.getAttribute('aria-checked')==='true' && ${query(restorePermission)}.getAttribute('aria-checked')==='false'`,
    `wait ${query(`[data-member="${sender.accountId}"] select`)}?.value==='editor'`,
    `wait ${query(`[data-member="${recipient.accountId}"]`)}?.textContent.includes('Owner')`,
    waitFor("edited"), `wait ${word}==='wordx'`, `click ${restorePermission}`, `wait ${query(restorePermission)}.getAttribute('aria-checked')==='true'`,
    `expect ${query(naming)}.getAttribute('aria-checked')==='true'`,
    mark("allowed"), waitFor("ready-to-refuse"),
    `click ${restorePermission}`, `wait ${query(restorePermission)}.getAttribute('aria-checked')==='false'`,
    mark("forbidden"), waitFor("refused"),
    `click ${restorePermission}`, `wait ${query(restorePermission)}.getAttribute('aria-checked')==='true'`,
    mark("allowed-again"), waitFor("finished"), `wait ${word}==='word'`, "quit"
  ];
  async function drive(name, commands) {
    const suite = join(kit.directory, name);
    await writeFile(suite, commands.join("\n"));
    return exec(process.execPath, [driver, "--script", suite, "--port", "0", "--cdp-port", String(await freePort()),
      "--root", kit.directory, "--shot-dir", kit.directory, "--log-console"], { timeout: 55_000, signal: t.signal });
  }
  const browsers = await Promise.allSettled([drive("transfer-sender.txt", senderSuite), drive("transfer-recipient.txt", recipientSuite)]);
  const errors = browsers.flatMap(outcome => outcome.status === "rejected" ? [outcome.reason.stdout, outcome.reason.stderr] : []);
  assert.ok(errors.length === 0, errors.join("\n").replaceAll(owner.token, "[redacted]").replaceAll(guest.token, "[redacted]"));
  for (const outcome of browsers) {
    const result = outcome.value.stdout.match(/RESULT: \d+\/\d+ checks passed/);
    assert.ok(result);
    t.diagnostic(result[0]);
  }
});

test("browser enrolment strips the link fragment before confirmation and stores only the enrolled account", { timeout: 45_000 }, async t => {
  const kit = serverHarness(t, 40_000);
  const origin = "http://127.0.0.1:" + await freePort();
  const deployment = randomUUID();
  await writeShell(kit.directory);
  const relay = kit.launch({
    SPLITPAGE_PORT: new URL(origin).port, SPLITPAGE_ALLOWED_ORIGINS: origin,
    SPLITPAGE_DEPLOYMENT_ID: deployment, SPLITPAGE_APP_DIR: kit.directory
  });
  const { code } = await createAccount(kit, relay, "Browser account");
  await writeFile(join(kit.directory, "account-link.html"), `<!doctype html><a id="enrol" href="${origin}/?enrol#${code}">Open enrolment</a>`);
  const signedIn = "document.querySelector('#settings-account-name')?.textContent==='Signed in as Browser account'";
  const settings = ["click #btn-file", "click #file-menu [data-file-action=settings]", "wait " + signedIn];
  const suite = join(kit.directory, "account-enrolment.txt");
  await writeFile(suite, [
    "open /account-link.html", "click #enrol",
    "wait document.getElementById('settings-modal')?.hidden===false",
    "expect location.href===" + JSON.stringify(origin + "/"),
    "expect document.activeElement.id==='settings-account-enrol'",
    "expect document.querySelector('#settings-account-code').value===''",
    "expect indexedDB.databases().then(items=>!items.some(item=>item.name==='splitpage-relay-accounts'))",
    "click #settings-account-enrol", "wait " + signedIn,
    "wait document.querySelector('#settings-account-name+ul')?.textContent.includes('Browser (this device)')",
    "expect indexedDB.databases().then(items=>items.some(item=>item.name==='splitpage-relay-accounts'))",
    "eval history.back();true", "wait location.pathname==='/account-link.html'",
    "eval history.forward();true", "wait location.href===" + JSON.stringify(origin + "/") + "&&document.readyState==='complete'&&document.querySelectorAll('#rows .row').length>0",
    "eval if(document.getElementById('settings-modal')?.hidden===false)document.querySelector('#settings-modal [data-settings-action=close]').click();true",
    ...settings,
    "wait document.querySelector('[data-account-action=add-device]:not([aria-disabled=true])')",
    "click [data-account-action=add-device]",
    "wait document.querySelector('#settings-account-issued')?.value.startsWith(" + JSON.stringify(origin + "/?enrol#ae_") + ")",
    "eval fetch('/api/accounts/enrol',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({code:document.querySelector('#settings-account-issued').value.split('#')[1],label:'Old laptop'})}).then(reply=>{window.enrolled=reply.status;return true})",
    "expect window.enrolled===201",
    "key Escape", "wait document.getElementById('settings-modal')?.hidden===true", ...settings,
    "expect !document.querySelector('#settings-account-issued')",
    "wait document.querySelector('[aria-label=\"Remove Old laptop\"]:not([aria-disabled=true])')",
    "eval document.querySelector('#settings-account-sign-out').scrollIntoView({block:'center'});true", "shot add-a-device",
    "eval window.asked=[];window.confirm=text=>{window.asked.push(text);return true};true",
    "click [data-account-action=remove-device]",
    "wait document.querySelector('.settings-relay-account [role=status]').textContent.includes('Removed')",
    "expect document.activeElement.id==='settings-account-add-device'",
    "expect window.asked.length===1&&document.querySelectorAll('#settings-account-name+ul li').length===1",
    "wait document.querySelector('[data-account-action=sign-out]:not([aria-disabled=true])')",
    "click [data-account-action=sign-out]",
    "wait !document.querySelector('#settings-account-name')",
    "expect document.querySelector('#settings-account-form').parentElement.textContent.includes('Signed out on this device.')",
    "quit"
  ].join("\n"));
  const result = await exec(process.execPath, [driver, "--script", suite, "--port", "0", "--cdp-port", String(await freePort()),
    "--root", kit.directory, "--shot-dir", process.env.SPLITPAGE_LIST_SHOTS ?? kit.directory, "--log-console"], { timeout: 35_000, signal: t.signal }).catch(error => error);
  const logs = [result.stdout, result.stderr, relay.output(), relay.errors()].join("\n");
  assert.equal(logs.includes(code), false, "captured logs must exclude the enrolment code");
  assert.ok(!result.code && !result.killed, logs);
  assert.match(result.stdout, /RESULT: \d+\/\d+ checks passed/);
});

test("a guest approval shows no preview until the owner approves the device", { timeout: 45_000 }, async t => {
  const kit = serverHarness(t, 40_000);
  const origin = "http://127.0.0.1:" + await freePort();
  const state = kit.seed();
  await writeShell(kit.directory);
  const relay = kit.launch({
    SPLITPAGE_PORT: new URL(origin).port, SPLITPAGE_ALLOWED_ORIGINS: origin,
    SPLITPAGE_DEPLOYMENT_ID: randomUUID(), SPLITPAGE_APP_DIR: kit.directory
  });
  const { scriptId, owner, guest } = await relay.createScriptWithCredentials(randomUUID(), state);
  assert.ok(owner && guest);
  const scope = `scripts/${scriptId}/sharing-people`;
  const change = value => relay.owner(scope, { method: "PATCH", body: JSON.stringify(value) }, owner.token);
  assert.equal((await change(["policy", "approval"])).status, 200);
  const link = `${origin}/?join=${scriptId}#${guest.token}`;
  await writeFile(join(kit.directory, "approval-link.html"), `<!doctype html><a id="invite" href="${link}">Open invitation</a>`);
  const suite = join(kit.directory, "join-approval.txt");
  await writeFile(suite, [
    "open /approval-link.html", "click #invite",
    "wait document.querySelector('#join-script-modal [type=submit]')?.textContent==='Request to join'",
    "expect document.querySelector('#join-script-summary').hidden && !document.querySelector('#join-script-summary h3').textContent",
    "eval document.querySelector('#join-script-name').value='Browser reader';true",
    "click #join-script-modal [type=submit]",
    "wait document.querySelector('#join-script-status')?.textContent.includes('Waiting for the owner')",
    "expect document.querySelector('#join-script-summary').hidden",
    "wait document.querySelector('#join-script-summary').hidden===false",
    "expect document.querySelector('#join-script-summary h3').textContent.length>0",
    "click #join-script-modal [type=submit]",
    "wait !document.querySelector('#join-script-modal') && document.querySelector('#shared-pill')",
    "click #shared-pill",
    "expect document.querySelector('#shared-popover [data-connection]').textContent.includes('Viewer')",
    "quit"
  ].join("\n"));
  const browser = exec(process.execPath, [driver, "--script", suite, "--port", "0", "--cdp-port", String(await freePort()),
    "--root", kit.directory, "--shot-dir", kit.directory, "--log-console"], { timeout: 35_000, signal: t.signal });
  const outcome = browser.then(result => ({ result }), error => ({ error }));
  let pending;
  while (!pending) {
    const response = await relay.owner(scope, {}, owner.token);
    assert.equal(response.status, 200);
    pending = (await response.json()).requests.find(entry => entry.displayName === "Browser reader");
    if (!pending) {
      const complete = await Promise.race([outcome, delayFor(50, null, { signal: t.signal })]);
      if (complete) throw new Error("The browser ended before requesting access.", { cause: complete.error });
    }
  }
  assert.equal((await change(["request", pending.id, "viewer"])).status, 200);
  const { stdout, stderr } = await browser;
  assert.match(stdout, /RESULT: \d+\/\d+ checks passed/);
  assert.equal([stdout, stderr, relay.output(), relay.errors()].some(log => log.includes(guest.token)), false);
  t.diagnostic(stdout.match(/RESULT: \d+\/\d+ checks passed/)[0]);
});

for (const [scenario, title] of [
  ["editor", "reconnects once approved"],
  ["viewer", "reconnects as a viewer and keeps unsent edits"],
  ["reload", "reuses a pending approval after reloading"],
  ["storage", "reuses approval after the device fails to save access"]
]) test("an approved guest asks again after the owner sets a link password and " + title, { timeout: 60_000 }, async t => {
  const kit = serverHarness(t, 55_000);
  const port = await freePort();
  const origin = "http://127.0.0.1:" + port;
  const password = "Approval " + randomUUID();
  await writeShell(kit.directory);
  const relay = kit.launch({
    SPLITPAGE_PORT: new URL(origin).port, SPLITPAGE_ALLOWED_ORIGINS: [origin, ORIGIN].join(","),
    SPLITPAGE_DEPLOYMENT_ID: randomUUID(), SPLITPAGE_APP_DIR: kit.directory
  });
  const state = kit.seed();
  const { scriptId, owner, guest } = await relay.createScriptWithCredentials(randomUUID(), state);
  assert.ok(owner && guest);
  const scope = `scripts/${scriptId}/sharing-people`;
  const change = value => relay.owner(scope, { method: "PATCH", body: JSON.stringify(value) }, owner.token);
  assert.equal((await change(["policy", "approval"])).status, 200);
  const link = `${origin}/?join=${scriptId}#${guest.token}`;
  await writeFile(join(kit.directory, "approval-link.html"), `<!doctype html><a id="invite" href="${link}">Open invitation</a>`);
  const banner = "document.getElementById('collab-access-banner')";
  const recovery = "#collab-access-reenter-password";
  const reentryInput = "#link-password-modal input[type=password]";
  const audio = "window.__sharedTest?.read().app?.rows[0]?.audioText";
  const online = "document.getElementById('shared-pill')?.getAttribute('aria-label')?.includes('· Connected')";
  const connected = `${audio}==='word' && document.getElementById('shared-pill')?.getAttribute('aria-label')==='Shared · Connected'`;
  const refused = "!" + banner + ".hidden && !document.querySelector('" + recovery + "').hidden";
  const waiting = "document.querySelector('#link-password-modal [role=status]')?.textContent==='Waiting for the owner to approve this device.'";
  const submit = "click #link-password-modal [type=submit]";
  const reenter = ["click " + recovery,
    "wait document.querySelector(" + JSON.stringify(reentryInput + ":not(:disabled)") + ")",
    "focus " + reentryInput, "type " + password, submit];
  const reload = ["eval window.beforeApprovalReload=true;location.reload();true",
    "wait !window.beforeApprovalReload && performance.getEntriesByType('navigation')[0]?.type==='reload'"];
  const cell = '#rows .cell-editable[data-field="audioText"]';
  const viewer = "document.querySelector('#shared-popover [data-connection]')?.textContent==='Viewer (read-only) · Connected'";
  const suite = join(kit.directory, "approval-password.txt");
  await writeFile(suite, [
    "open /approval-link.html", "click #invite",
    "wait document.querySelector('#join-script-modal [type=submit]')?.textContent==='Request to join'",
    "eval document.querySelector('#join-script-name').value='Approved guest';true",
    "click #join-script-modal [type=submit]",
    "wait document.querySelector('#join-script-status')?.textContent.includes('Waiting for the owner')",
    'eval "approve"',
    "wait document.querySelector('#join-script-summary').hidden===false",
    "click #join-script-modal [type=submit]",
    "wait " + connected,
    'eval "set-password"',
    "wait " + refused,
    ...(scenario === "viewer" ? ["caret " + cell, "type local", "wait " + audio + "==='wordlocal'"] : []),
    ...reenter,
    "wait " + waiting,
    ...(scenario === "reload" ? ['eval "remember-request"', ...reload, "wait " + refused, ...reenter, "wait " + waiting] : []),
    ...(scenario === "storage" ? ["eval window.putInvitation=IDBObjectStore.prototype.put;IDBObjectStore.prototype.put=function(...args){if(this.name==='invitations')throw Error('Fixture write failure');return window.putInvitation.apply(this,args)};true"] : []),
    'eval "approve"',
    ...(scenario === "storage" ? [
      "wait document.querySelector('#link-password-modal [role=status]')?.textContent.startsWith('Could not save the new access')",
      ...reload, "wait " + refused, ...reenter, "wait (" + waiting + ") || (" + online + ")", 'eval "check-queue"'
    ] : []),
    "wait !document.querySelector('#link-password-modal')",
    ...(scenario === "viewer" ? ["click #shared-pill",
      "expect document.querySelector('#shared-popover [data-connection]')?.textContent.startsWith('Viewer (read-only)')"] : []),
    "wait " + (scenario === "viewer" ? online : connected),
    "expect !document.querySelector('#link-password-modal') && " + banner + ".hidden",
    ...(scenario === "viewer" ? [
      "expect " + viewer, "expect !document.querySelector('#shared-local-edits').hidden",
      `expect !document.querySelector(${JSON.stringify(cell)}).isContentEditable`,
      "expect " + audio + "==='wordlocal'",
      'eval "owner-edit"', "wait " + audio + ".includes('owner')", "expect " + audio + ".includes('local')",
      "wait document.getElementById('btn-save')?.dataset.dirty==='false'",
      ...reload, "wait " + online, "click #shared-pill", "expect " + viewer,
      `expect !document.querySelector(${JSON.stringify(cell)}).isContentEditable`,
      "expect " + audio + ".includes('owner') && " + audio + ".includes('local')"
    ] : []),
    "quit"
  ].join("\n"));
  const pendingRequests = async () => {
    const response = await relay.owner(scope, {}, owner.token);
    assert.equal(response.status, 200);
    return (await response.json()).requests;
  };
  let originalRequest;
  const approve = async level => {
    const pending = await pendingRequests();
    assert.equal(pending.length, 1, "the owner should see exactly one pending request");
    if (originalRequest) assert.equal(pending[0].id, originalRequest);
    assert.equal((await change(["request", pending[0].id, level])).status, 200);
  };
  const actions = [["approve", () => approve("editor")], ["set-password", async () => {
    const response = await relay.owner(`scripts/${scriptId}/password`, {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password })
    }, owner.token);
    assert.equal(response.status, 204);
  }], ...(scenario === "reload" ? [["remember-request", async () => {
    const pending = await pendingRequests();
    assert.equal(pending.length, 1);
    originalRequest = pending[0].id;
  }]] : []), ["approve", () => approve(scenario === "viewer" ? "viewer" : "editor")],
  ...(scenario === "storage" ? [["check-queue", async () => assert.equal((await pendingRequests()).length, 0)]] : []),
  ...(scenario === "viewer" ? [["owner-edit", async () => {
    const editor = kit.copy(port, { kind: "state", state }, scriptId, owner.token);
    await kit.until(() => editor.relay.status().firstSyncDone || undefined);
    appendText(editor.session, " owner", 4);
  }]] : [])];
  const running = exec(process.execPath, [driver, "--script", suite, "--port", "0", "--cdp-port", String(await freePort()),
    "--root", kit.directory, "--shot-dir", kit.directory, "--log-console"], { timeout: 50_000, signal: t.signal });
  let seen = 0;
  let work = Promise.resolve();
  let actionFailure;
  let buffer = "";
  running.child.stdout.on("data", chunk => {
    buffer += chunk;
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop();
    for (const line of lines) {
      if (line !== actions[seen]?.[0]) continue;
      const action = actions[seen++][1];
      work = work.then(action);
      void work.catch(error => { actionFailure = error; running.child.kill(); });
    }
  });
  const result = await running.catch(error => error);
  await work.catch(() => {});
  const logs = [result.stdout, result.stderr, relay.output(), relay.errors()].join("\n");
  const secrets = [password, guest.token, owner.token];
  const redacted = secrets.reduce((output, secret) => output.replaceAll(secret, "<redacted>"), logs);
  assert.equal(logs === redacted, true, "captured logs must exclude passwords and invitations\n" + redacted);
  if (actionFailure) throw actionFailure;
  assert.ok(!result.code && !result.killed, logs);
  assert.equal(seen, actions.length);
  assert.match(result.stdout, /RESULT: \d+\/\d+ checks passed/);
  t.diagnostic(result.stdout.match(/RESULT: \d+\/\d+ checks passed/)[0]);
});

test("Link policy prefers a signed-in viewer's role and makes a signed-in non-member a member by link", { timeout: 45_000 }, async t => {
  const kit = serverHarness(t, 40_000);
  const origin = "http://127.0.0.1:" + await freePort();
  const deployment = randomUUID();
  const state = kit.seed();
  await writeShell(kit.directory);
  const relay = kit.launch({
    SPLITPAGE_PORT: new URL(origin).port, SPLITPAGE_ALLOWED_ORIGINS: origin,
    SPLITPAGE_DEPLOYMENT_ID: deployment, SPLITPAGE_APP_DIR: kit.directory
  });
  const { accountId, code } = await createAccount(kit, relay, "Verified reader");
  const scripts = await Promise.all([true, false, true].map(async (isMember, index) => {
    const { scriptId, owner, guest } = await relay.createScriptWithCredentials(randomUUID(), state);
    assert.ok(owner && guest);
    if (isMember) {
      const response = await relay.owner(`scripts/${scriptId}/sharing-people`, {
        method: "PATCH", body: JSON.stringify(["member", accountId, "viewer"])
      }, owner.token);
      assert.equal(response.status, 200);
      assert.equal((await response.json()).policy, "link");
    }
    const link = `${origin}/?join=${scriptId}#${guest.token}`;
    const page = `/member-${index}.html`;
    await writeFile(join(kit.directory, page), `<!doctype html><a id="invite" href="${link}">Open invitation</a>`);
    return { scriptId, page, isMember, token: guest.token };
  }));
  await writeFile(join(kit.directory, "member-enrol.html"), `<!doctype html><a id="enrol" href="${origin}/?enrol#${code}">Enrol</a>`);
  const probe = createHttpServer((request, response) => {
    response.setHeader("Access-Control-Allow-Origin", origin);
    if (request.url === "/disable") {
      void relay.owner(`accounts/${accountId}`, { method: "PATCH", body: '{"enabled":false}' }).then(
        result => response.writeHead(result.status).end(), () => response.writeHead(500).end());
      return;
    }
    using db = new DatabaseSync(join(kit.directory, "relay.sqlite"), { readOnly: true });
    const row = db.prepare("SELECT count(*) AS count FROM invitations WHERE script = ? AND account_id = ?")
      .get(request.url?.slice(1) ?? "", accountId);
    response.end(String(row?.count));
  });
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  t.after(() => new Promise(resolve => { probe.close(resolve); probe.closeAllConnections(); }));
  const probeUrl = `http://127.0.0.1:${probe.address().port}`;
  const count = (script, expected) => `expect fetch('${probeUrl}/${script}').then(reply=>reply.text()).then(count=>count==='${expected}')`;
  const cancelPreview = ({ page, scriptId }, expected) => [
    "open " + page, "click #invite",
    "wait document.querySelector('#join-script-summary')?.hidden===false",
    "expect document.querySelector('#join-script-summary p').textContent==='Viewer (read-only)'",
    "expect document.querySelector('#join-script-modal [type=submit]').textContent==='Join script'",
    count(scriptId, expected),
    "click #join-script-modal [data-dialog-cancel]",
    "wait !document.querySelector('#join-script-modal')",
    count(scriptId, expected)
  ];
  const suite = join(kit.directory, "link-member.txt");
  const credential = "new Promise((resolve,reject)=>{const db=indexedDB.open('splitpage-native-replica-log');db.onerror=reject;db.onsuccess=()=>{const read=db.result.transaction('invitations').objectStore('invitations').get(scope);read.onerror=reject;read.onsuccess=()=>{resolve(read.result);db.result.close()}}})";
  const assertions = scripts.slice(0, 2).flatMap(({ scriptId, page, isMember }) => [
    "open " + page, "click #invite",
    "wait document.querySelector('#join-script-summary')?.hidden===false",
    "eval document.querySelector('#join-script-name').value='Unverified alias';true",
    "click #join-script-modal [type=submit]",
    "wait !document.querySelector('#join-script-modal') && document.querySelector('#shared-pill')",
    "click #shared-pill",
    "wait document.querySelector('#shared-popover [data-connection]').textContent.includes('Connected')",
    "expect document.querySelector('#shared-popover [data-connection]').textContent.includes('Viewer (read-only)')===" + isMember,
    "eval window.scope=" + JSON.stringify(deployment + "/" + scriptId) + ";true",
    ...(isMember ? [] : ["eval (async()=>{for(let turn=0;turn<100;turn++){if((await " + credential + ").accountEditor)return true;await new Promise(done=>setTimeout(done,50))}return false})()"]),
    "expect " + credential + ".then(grant=>grant.role===" + JSON.stringify(isMember ? "viewer" : "guest") + "&&!!grant.accountEditor===" + !isMember + ")",
    "wait document.querySelector('#shared-popover [data-connection]').textContent.includes('Connected')",
    "expect " + credential + ".then(grant=>fetch('/api/scripts/" + scriptId + "/history/v1',{headers:{Authorization:'Bearer '+grant.token}})).then(reply=>reply.json()).then(data=>data.accountDisplayName==='Verified reader')",
    ...(isMember ? [
      count(scriptId, 1), ...cancelPreview({ page, scriptId }, 1),
      "eval window.scope=" + JSON.stringify(deployment + "/" + scriptId) + ";true",
      "expect " + credential + ".then(grant=>grant.role==='viewer'&&fetch('/api/scripts/" + scriptId + "/history/v1',{headers:{Authorization:'Bearer '+grant.token}})).then(reply=>reply.status===200)"
    ] : [count(scriptId, 1)])
  ]);
  await writeFile(suite, [
    "open /member-enrol.html", "click #enrol", "wait document.getElementById('settings-modal')?.hidden===false",
    "wait document.querySelector('#settings-account-enrol:not([aria-disabled=true])')",
    "click #settings-account-enrol",
    "wait document.querySelector('#settings-account-name')?.textContent==='Signed in as Verified reader'",
    ...cancelPreview(scripts[0], 0), ...assertions, ...cancelPreview(scripts[2], 0),
    `expect fetch('${probeUrl}/disable').then(reply=>reply.status===204)`,
    "open " + scripts[0].page, "click #invite",
    "wait document.querySelector('#join-script-status')?.textContent.includes('Could not verify this relay account')",
    "expect document.querySelector('#join-script-summary').hidden && document.querySelector('#join-script-modal [type=submit]').hidden",
    "quit"
  ].join("\n"));
  const { stdout, stderr } = await exec(process.execPath, [driver, "--script", suite, "--port", "0", "--cdp-port", String(await freePort()),
    "--root", kit.directory, "--shot-dir", kit.directory, "--log-console"], { timeout: 35_000, signal: t.signal });
  assert.match(stdout, /RESULT: \d+\/\d+ checks passed/);
  const secrets = [code, ...scripts.map(script => script.token)];
  for (const [source, log] of Object.entries({ stdout, stderr, relayOut: relay.output(), relayErr: relay.errors() })) {
    for (const line of log.split("\n")) {
      if (secrets.some(secret => line.includes(secret))) {
        assert.fail(source + " included a credential: " + secrets.reduce((safe, secret) => safe.replaceAll(secret, "[redacted]"), line));
      }
    }
  }
  t.diagnostic(stdout.match(/RESULT: \d+\/\d+ checks passed/)[0]);
});

test("a signed-in browser lists its account's scripts on the start screen, opens one and keeps the list offline", { timeout: 60_000 }, async t => {
  const kit = serverHarness(t, 55_000);
  const origin = "http://127.0.0.1:" + await freePort();
  await writeShell(kit.directory);
  const relay = kit.launch({ SPLITPAGE_PORT: new URL(origin).port, SPLITPAGE_ALLOWED_ORIGINS: origin,
    SPLITPAGE_DEPLOYMENT_ID: randomUUID(), SPLITPAGE_APP_DIR: kit.directory });
  const { accountId, code } = await createAccount(kit, relay, "Two computers");
  const state = kit.seed();
  for (const level of ["editor", "viewer"]) {
    const { scriptId, owner } = await relay.createScriptWithCredentials(randomUUID(), state);
    kit.redact(owner.token);
    const added = await relay.owner(`scripts/${scriptId}/sharing-people`, {
      method: "PATCH", body: JSON.stringify(["member", accountId, level]) }, owner.token);
    assert.equal(added.status, 200);
  }
  await writeFile(join(kit.directory, "list-enrol.html"), `<!doctype html><a id="enrol" href="${origin}/?enrol#${code}">Enrol</a>`);
  const rows = "document.querySelectorAll('#newtab-shared-list .newtab-recent')";
  const menuOf = role => "eval Array.from(" + rows + ").find(row=>row.textContent.includes('" + role + "')).querySelector('[data-script-menu]').click();true";
  const choose = action => "eval document.querySelector('.newtab-menu [data-script-action=" + action + "]').click();true";
  const openDisk = "eval (async()=>{const folder=await navigator.storage.getDirectory();return window.__splitpageFormats.openFile(await (await folder.getFileHandle('disk.splitpage')).getFile(),await folder.getFileHandle('disk.splitpage'))})()";
  const signOutRemoving = ["jsclick #btn-file", "jsclick #file-menu [data-file-action=settings]",
    "wait document.querySelector('[data-account-action=sign-out]:not([aria-disabled=true])')",
    "eval if(!document.querySelector('#settings-account-remove-scripts').checked)document.querySelector('#settings-account-remove-scripts').click();true",
    "click [data-account-action=sign-out]"];
  const suite = join(kit.directory, "account-list.txt");
  await writeFile(suite, [
    "open /list-enrol.html", "click #enrol", "wait document.querySelector('#settings-account-enrol:not([aria-disabled=true])')",
    "eval window.__newTab.open();true", "expect document.querySelector('#newtab-shared').hidden",
    "click #settings-account-enrol", "wait document.querySelector('#settings-account-name')",
    "wait " + rows + ".length===2", "expect !!localStorage.getItem('splitpage-relay-account-changed')", "click #settings-modal [data-settings-action=close]",
    "expect document.querySelector('#newtab-recents').hidden",
    "expect Array.from(" + rows + ",row=>row.querySelector('.newtab-shared-meta').textContent).sort().join()==='Editor,Viewer'",
    "shot shared-list",
    "eval (async()=>{const folder=await navigator.storage.getDirectory();const file=await folder.getFileHandle('disk.splitpage',{create:true});const out=await file.createWritable();await out.write(JSON.stringify({schema:2,title:'On disk',rows:[{id:'r1',audioText:'File words.',visualText:''}]}));await out.close();return window.__splitpageFormats.openFile(await file.getFile(),file)})()",
    "wait window.__splitpageFormats.state().title==='On disk'",
    "eval window.__newTab.open();true", "wait " + rows + ".length===2",
    "eval Array.from(" + rows + ").find(row=>row.textContent.includes('Editor')).querySelector('button').click();true",
    "wait document.querySelector('#join-script-identity')?.hidden===false",
    "eval document.querySelector('#join-script-name').value='Tester';true", "click #join-script-modal [type=submit]",
    "wait !document.querySelector('#join-script-modal') && document.querySelector('#shared-pill')",
    "expect document.getElementById('newtab-page').hidden",
    "eval window.fetchWas=window.fetch;window.fetch=()=>Promise.reject(new TypeError('offline'));window.__newTab.open();true",
    "wait document.querySelector('#newtab-shared-note')?.textContent.startsWith('Offline')",
    "expect " + rows + ".length===2",
    "expect document.querySelectorAll('#newtab-shared-list [data-newtab-action=open-recent]').length===1",
    "expect document.querySelector('#newtab-shared-list [aria-disabled=true]').textContent.includes('Needs a connection')",
    "shot shared-list-offline",
    "eval window.fetch=window.fetchWas;window.firstPage=true;window.__newTab.refreshRecents();true",
    "wait document.querySelector('#newtab-shared-note').textContent===''",
    "eval sessionStorage.first=sessionStorage.getItem('splitpage-tab-shared-script');true",
    "eval document.querySelector('#newtab-shared-list [data-newtab-action=open-recent]').click();true",
    "wait document.getElementById('newtab-page').hidden",
    "expect window.firstPage && !!document.querySelector('#shared-pill')",
    "jsclick #btn-file", "jsclick #menu-start-screen", "wait !document.getElementById('newtab-page').hidden",
    "expect document.querySelector('[data-newtab-action=dismiss]').textContent == Back to your script",
    "wait document.querySelector('#newtab-shared-list [data-newtab-action=join-account-script]')",
    "eval window.addEventListener('beforeunload',window.stay=event=>event.preventDefault());true",
    "eval document.querySelector('#newtab-shared-list [data-newtab-action=join-account-script]').click();true",
    "wait document.querySelector('#toast-host').textContent.includes('last words are still being saved')",
    "expect window.firstPage && sessionStorage.getItem('splitpage-tab-chosen-script')===null",
    "eval window.removeEventListener('beforeunload',window.stay);true",
    "eval document.querySelector('#newtab-shared-list [data-newtab-action=join-account-script]').click();true",
    "wait !window.firstPage && document.querySelector('#shared-pill') && !document.querySelector('#join-script-modal')",
    "expect sessionStorage.getItem('splitpage-tab-shared-script')!==sessionStorage.first",
    "expect document.getElementById('newtab-page').hidden",
    // why: the copy stores the relay's answer a second after it arrives
    "eval new Promise(done=>setTimeout(()=>done(true),1500))",
    "eval window.secondPage=true;window.__newTab.open();true",
    "wait document.querySelectorAll('#newtab-shared-list [data-newtab-action=open-recent]').length===2",
    "eval Array.from(" + rows + ").find(row=>row.textContent.includes('Editor')).querySelector('button').click();true",
    "wait !window.secondPage && document.querySelector('#shared-pill')",
    "expect sessionStorage.getItem('splitpage-tab-shared-script')===sessionStorage.first",
    "eval window.confirm=text=>{window.asked=text;return true};window.__newTab.open();true",
    "wait document.querySelectorAll('#newtab-shared-list [data-newtab-action=open-recent]').length===2",
    menuOf("Viewer"), "expect document.activeElement.textContent == Remove from this device", "shot shared-list-menu",
    choose("remove"), "wait document.querySelector('#toast-host').textContent.includes('still in your shared scripts')",
    "wait document.querySelectorAll('#newtab-shared-list [data-newtab-action=join-account-script]').length===1",
    "expect window.asked===undefined && " + rows + ".length===2",
    menuOf("Editor"), choose("leave"), "wait document.querySelector('#toast-host').textContent.includes('open on this device')",
    "expect window.asked===undefined",
    menuOf("Viewer"), choose("leave"), "wait " + rows + ".length===1", "expect window.asked.startsWith('Leave')",
    "expect " + rows + "[0].textContent.includes('Editor')",
    "eval window.copies=()=>new Promise(done=>{const opening=indexedDB.open('splitpage-native-replica-log');opening.onsuccess=()=>{const db=opening.result;const reading=db.transaction('replicas').objectStore('replicas').count();reading.onsuccess=()=>{db.close();done(reading.result)}}});true",
    "expect window.copies().then(count=>count>0)",
    ...signOutRemoving,
    "wait document.querySelector('.settings-relay-account [role=status]').textContent.includes('is open on this device')",
    "expect !!document.querySelector('#settings-account-name')", "shot sign-out-blocked",
    "click #settings-modal [data-settings-action=close]", openDisk, "wait window.__splitpageFormats.state().title==='On disk'",
    "eval window.asked='';true", ...signOutRemoving, "wait !document.querySelector('#settings-account-name')",
    "expect window.asked===''",
    "expect document.querySelector('.settings-relay-account [role=status]').textContent == Your account’s scripts are no longer on this device.",
    "expect window.copies().then(count=>count===0)",
    "quit"
  ].join("\n"));
  const result = await exec(process.execPath, [driver, "--script", suite, "--port", "0", "--cdp-port", String(await freePort()),
    "--root", kit.directory, "--shot-dir", process.env.SPLITPAGE_LIST_SHOTS ?? kit.directory, "--log-console"], { timeout: 50_000, signal: t.signal }).catch(error => error);
  assert.ok(!result.code && !result.killed, [result.stdout, result.stderr, relay.errors()].join("\n"));
  t.diagnostic(result.stdout.match(/RESULT: \d+\/\d+ checks passed/)[0]);
});

async function createAccount(kit, relay, displayName) {
  const created = await relay.owner("accounts", { method: "POST", body: JSON.stringify({ displayName }) });
  assert.equal(created.status, 201);
  const { accountId } = await created.json();
  const minted = await relay.owner(`accounts/${accountId}/enrolments`, { method: "POST" });
  assert.equal(minted.status, 201);
  const { code } = await minted.json();
  kit.redact(code);
  return { accountId, code };
}

function actOnMarkers(child, actions, failed) {
  let seen = "";
  let work = Promise.resolve();
  child.stdout.on("data", chunk => {
    seen += chunk;
    for (const [marker, action] of actions) {
      if (!seen.split(/\r?\n/).includes(marker)) continue;
      actions.delete(marker);
      work = work.then(action);
      void work.catch(error => { failed(error); child.kill(); });
    }
  });
  return () => work;
}

// why: without a manifest the relay answers 503, which the browser logs against the page address, fragment included
async function writeShell(directory) {
  await writeFile(join(directory, "index.html"), build(true));
  await Promise.all(["manifest.webmanifest", "icon.svg", "icon-maskable.svg", "sw.js"].map(name =>
    copyFile(new URL("../../../" + name, import.meta.url), join(directory, name))));
}

async function freePort() {
  const listener = createServer().listen(0, "127.0.0.1");
  await once(listener, "listening");
  const { port } = listener.address();
  await new Promise((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
  return port;
}

async function membershipAbsent(scope) {
  const idb = globalThis.indexedDB;
  const name = "splitpage-native-replica-log";
  if (!(await idb.databases()).some(database => database.name === name)) return true;
  const read = request => new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const db = await read(idb.open(name));
  try {
    const transaction = db.transaction(["memberships", "invitations", "replicas", "journals", "shared-script-catalogue"], "readonly");
    const records = await Promise.all(["memberships", "invitations", "shared-script-catalogue"].map(store => read(transaction.objectStore(store).count(scope))));
    const replicas = await read(transaction.objectStore("replicas").count(IDBKeyRange.bound([scope, 0], [scope, Number.MAX_SAFE_INTEGER])));
    const journal = await read(transaction.objectStore("journals").count(scope));
    return records.every(count => count === 0) && replicas === 0 && journal === 0;
  } finally {
    db.close();
  }
}

function browserExpression(fn, argument) {
  return `(${fn.toString().replaceAll(/\s*\r?\n\s*/g, " ")})(${JSON.stringify(argument)})`;
}

async function relayIngress(t, port, relayPort, { tls, incompatible, unreachable }) {
  let reachable = !unreachable;
  const forward = (incoming, outgoing) => {
    if (!reachable && incoming.method === "HEAD" && incoming.url === "/index.html") {
      outgoing.writeHead(503).end();
      return;
    }
    const upstream = request({ host: "127.0.0.1", port: relayPort, path: incoming.url, method: incoming.method,
      headers: incoming.headers }, response => {
      outgoing.writeHead(response.statusCode, response.headers);
      response.pipe(outgoing);
    });
    upstream.on("error", () => { outgoing.writeHead(502); outgoing.end(); });
    incoming.pipe(upstream);
  };
  const proxy = tls ? createHttpsServer({
    key: await readFile(process.env.SPLITPAGE_TEST_TLS_KEY), cert: await readFile(process.env.SPLITPAGE_TEST_TLS_CERT)
  }, forward) : createHttpServer(forward);
  const upgrades = new Set();
  let attempts = 0;
  proxy.on("upgrade", (incoming, client, head) => {
    attempts++;
    const upstream = connect(relayPort, "127.0.0.1");
    upgrades.add(client);
    client.on("close", () => { upgrades.delete(client); upstream.destroy(); });
    client.on("error", () => upstream.destroy());
    upstream.on("error", () => client.destroy());
    upstream.on("close", () => client.destroy());
    const headers = [];
    for (let i = 0; i < incoming.rawHeaders.length; i += 2) headers.push(incoming.rawHeaders[i] + ": " + incoming.rawHeaders[i + 1]);
    const path = incompatible ? incoming.url.replace(/([?&])wire=1(?=&|$)/, "$1wire=2") : incoming.url;
    upstream.write([incoming.method + " " + path + " HTTP/1.1", ...headers, "", ""].join("\r\n"));
    upstream.write(head);
    upstream.pipe(client).pipe(upstream);
  });
  t.after(() => {
    for (const socket of upgrades) socket.destroy();
    proxy.closeAllConnections();
    return new Promise(resolve => proxy.close(resolve));
  });
  proxy.listen(port, "127.0.0.1");
  await once(proxy, "listening");
  return {
    attempts: () => attempts,
    restore() { reachable = true; },
    cutFirst() {
      const first = upgrades.values().next().value;
      assert.ok(first);
      first.destroy();
    }
  };
}

function phoneLayoutSteps({ summary, name, confirmJoin, joinSteps, leave, deployment, script }) {
  return [
    "open /invite.html", "viewport 320 640 mobile", "click #invite", summary,
    "eval window.$=selector=>document.querySelector(selector);window.fits=selector=>{const panel=$(selector),r=panel.getBoundingClientRect();return panel.checkVisibility()&&panel.clientWidth>0&&panel.scrollWidth<=panel.clientWidth+1&&r.left>=-1&&r.right<=innerWidth+1&&[...panel.querySelectorAll('button,input:not([type=radio]),.swatch')].filter(e=>e.checkVisibility()).every(e=>{const b=e.getBoundingClientRect();return b.width>0&&b.height>0&&b.left>=r.left&&b.right<=r.right})};true",
    "expect innerWidth===320&&document.documentElement.scrollWidth<=innerWidth&&fits('#join-script-modal [role=dialog]')",
    name, confirmJoin, ...joinSteps,
    "expect $('#collaboration-announcements').textContent==='Joined the shared script.'",
    "expect fits('#shared-pill')&&getComputedStyle($('.shared-avatars')).display==='none'&&$('#shared-pill .tally-dot').getBoundingClientRect().width>0",
    "click #shared-pill",
    "wait $('#shared-popover').matches(':popover-open')",
    "expect fits('#shared-popover')&&$('#shared-popover').getBoundingClientRect().bottom<=innerHeight+1&&$('#shared-pill').getAttribute('aria-expanded')==='true'",
    "expect $('#shared-popover').getAttribute('aria-modal')==='true'&&$('#root').inert",
    "expect $('[data-sharing=desktop-handoff]').checkVisibility()&&$('[data-sharing=desktop-handoff]').href===" +
      JSON.stringify(`splitpage://open?deployment=${deployment}&script=${script}`),
    "key shift Tab",
    "expect document.activeElement===$('#shared-popover [data-sharing=leave]')",
    "key Tab",
    "expect document.activeElement===$('#shared-popover [data-sharing=close]')",
    "key Escape",
    "expect document.activeElement===$('#shared-pill')&&$('#shared-pill').getAttribute('aria-expanded')==='false'&&!$('#root').inert",
    "click #btn-file", "eval $('[data-file-action=sharing-and-people]').scrollIntoView({block:'center'});true",
    "click [data-file-action=sharing-and-people]",
    "wait $('#shared-popover').matches(':popover-open')",
    "key Escape",
    "expect document.activeElement===$('#btn-file')",
    "click #btn-file", "click [data-file-action=history]",
    "wait $('[data-shared-version=\"2\"] strong')?.textContent==='Review draft'",
    "wait $('#history-panel').getBoundingClientRect().right<=innerWidth+1",
    "expect !$('#history-panel').hasAttribute('aria-modal')",
    "expect fits('#history-panel .history-scroll')",
    "expect !$('#history-list [data-cut]') && $('#history-list').textContent.includes('Older version')",
    "click [data-shared-history=named]",
    "expect document.querySelectorAll('[data-shared-version]').length===1",
    "click [data-shared-history=named]",
    'click [data-shared-version="2"]',
    "wait $('[aria-label=\"Read-only version\"] article')?.textContent.includes('word updated')",
    "expect window.__sharedTest.read().app.rows[0].audioText==='word updated'",
    "click [data-shared-history=changes]",
    "wait $('ins.diff-add')?.textContent===' updated'",
    "expect $('[data-shared-history=changes]').getAttribute('aria-pressed')==='true' && fits('#history-panel .history-scroll') && window.__sharedTest.read().app.rows[0].audioText==='word updated'",
    "click [data-shared-history=changes]",
    "expect !$('ins.diff-add') && $('[data-shared-history=changes]').getAttribute('aria-pressed')==='false'",
    "click [data-shared-history=back]",
    'wait $(\'[data-shared-version="1"]\')',
    'click [data-shared-version="1"]',
    "wait $('[aria-label=\"Read-only version\"] article')?.textContent.includes('word')",
    "expect !$('[aria-label=\"Read-only version\"] article').textContent.includes('updated') && window.__sharedTest.read().app.rows[0].audioText==='word updated'",
    "expect fits('#history-panel .history-scroll')&&document.activeElement===$('.shared-history-preview h3')",
    "key Escape",
    "expect $('#history-panel').hidden&&document.activeElement===$('#btn-file')",
    leave[0],
    "eval $('[data-file-action=leave-shared-script]').scrollIntoView({block:'center'});true",
    ...leave.slice(1),
    "wait $('#collaboration-announcements').textContent==='Left the shared script.'",
    "expect document.activeElement===$('#btn-file')&&!$('#shared-pill')",
    "eval window.S=window.__sharedTest;window.P=S.nativePeer;window.F=window.__splitpageFormats;F.openFile(new File([JSON.stringify({schema:2,title:'Offline review',paragraphsDecided:true,rows:[{id:'r1',audioText:'Start'},{id:'r2',audioText:'LongWord'.repeat(35)},{id:'r3',audioText:'End'}]})],'offline-review.splitpage'))",
    "wait F.state().title==='Offline review'",
    "eval S.enter()",
    "wait S.read().peer!==null",
    "eval P.hold('updates');true",
    'caret #rows .cell-editable[data-id="r2"][data-field="audioText"]',
    "key Backspace",
    "wait S.read().app.rows.find(row=>row.id==='r2')?.audioText==='LongWord'.repeat(35).slice(0,-1)",
    "expect P.removeBeat('r2').kind==='written'",
    "eval P.release('forward');true",
    "wait !S.read().app.rows.some(row=>row.id==='r2')",
    "eval P.reviewOfflineChanges();true",
    "wait $('#collab-offline-review').checkVisibility()",
    "eval window.scrollTo({top:0,behavior:'instant'});true",
    "click #collab-offline-review",
    "wait $('#offline-review [role=dialog]').checkVisibility()",
    "expect fits('#offline-review [role=dialog]')&&getComputedStyle($('#offline-review .merge-sides')).gridTemplateColumns.split(' ').length===1",
    "expect $('#collab-offline-review').getAttribute('aria-expanded')==='true'",
    "key Escape",
    "expect $('#offline-review').hidden&&document.activeElement===$('#collab-offline-review')"
  ];
}

for (const variant of ["accepted", "phone", "refused", "deleted", "pictures", "replacement", "restart", "unsupported-version", "retry"]) test(variant === "replacement"
  ? "replacing an invited script stops its pending picture download"
  : variant === "pictures"
  ? "a relay invitation hydrates initial pictures and keeps active transfers independent of entry"
  : variant === "accepted"
  ? "a browser joins a seeded relay invitation, opens shared history and reopens its retained copy"
  : variant === "phone" ? "collaboration screens fit a 320-pixel phone and return keyboard focus"
  : variant === "restart" ? "a dropped snapshot connection restarts exactly once and the browser joins"
  : variant === "unsupported-version" ? "the Join screen explains a real relay version refusal"
  : variant === "retry" ? "Try again checks the same invitation after the relay recovers and joins after another script opens"
  : "a browser scrubs a " + variant + " invitation without retaining membership", { timeout: 65_000 }, async t => {
  const accepted = !["refused", "deleted", "unsupported-version"].includes(variant);
  const pictures = variant === "pictures" || variant === "replacement" ? [1, 2, 3, 4].map(suffix => {
    const bytes = Buffer.concat([Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64"), Buffer.from([suffix])]);
    const ref = imageRecordOf(bytes);
    assert.ok(ref);
    return { ref, bytes };
  }) : [];
  const kit = serverHarness(t, 60_000);
  const port = await freePort();
  const tls = Boolean(process.env.SPLITPAGE_TEST_TLS_KEY);
  const useProxy = tls || ["restart", "unsupported-version", "retry"].includes(variant);
  const relayPort = useProxy ? await freePort() : port;
  const origin = (tls ? "https" : "http") + "://127.0.0.1:" + port;
  const deployment = randomUUID();
  const shell = join(kit.directory, "shell");
  const fixture = join(kit.directory, "browser");
  await Promise.all([mkdir(shell), mkdir(fixture)]);
  await Promise.all([writeShell(shell), writeFile(join(fixture, "index.html"), "<!doctype html>")]);
  let state = kit.seed();
  if (pictures.length) {
    const source = seedRelaySession();
    try {
      const id = source.document().rows[0].id;
      assert.equal(source.commands.setField({ kind: "gallery", id }, { imageRef: pictures[0].ref }).kind, "written");
      state = source.encodeState();
    } finally { source.close(); }
  }
  const run = kit.launch({
    SPLITPAGE_PORT: String(relayPort), SPLITPAGE_ALLOWED_ORIGINS: [origin, ORIGIN].join(","),
    SPLITPAGE_DEPLOYMENT_ID: deployment, SPLITPAGE_APP_DIR: shell, SPLITPAGE_TEST_REPORT_AUTH: "1"
  });
  const { scriptId: script, owner } = await run.createScriptWithCredentials(randomUUID(), state);
  if (variant === "accepted" || variant === "phone") kit.seedLegacyVersion(script, state, 1);
  if (variant === "phone") {
    assert.ok(owner);
    const editor = kit.copy(relayPort, { kind: "state", state }, script, owner.token);
    await kit.until(() => editor.relay.status().firstSyncDone || undefined);
    appendText(editor.session, " updated", 4);
    await kit.until(() => run.messages.includes(`stored:${script}`) || undefined);
    const named = await run.owner(`scripts/${script}/history/v1/2/name`, {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify("Review draft")
    }, owner.token);
    assert.equal(named.status, 204);
    editor.close();
  }
  const invitation = await run.owner(`scripts/${script}/invitations`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ role: "guest", label: "Browser fixture" })
  });
  assert.equal(invitation.status, 201);
  const { id, token } = await invitation.json();
  if (variant === "refused") assert.equal((await run.owner("invitations/" + id, { method: "DELETE" })).status, 204);
  if (variant === "deleted") {
    run.send("delete:" + script);
    await kit.until(() => run.messages.includes("deleted") || undefined);
  }
  if (variant === "accepted" || variant === "restart") {
    run.send("hold-invitation-load");
    await kit.until(() => run.messages.includes("load-armed") || undefined);
  }
  const ingress = useProxy ? await relayIngress(t, port, relayPort, {
    tls, incompatible: variant === "unsupported-version", unreachable: variant === "retry"
  }) : null;
  const target = origin + "/?join=" + script;
  await writeFile(join(fixture, "invite.html"), `<!doctype html><title>Invitation fixture</title><a id="invite" href="${target}#${token}">Open invitation</a>`);
  const exactUrl = `location.href===${JSON.stringify(origin + "/")}`;
  const seeded = 'window.__sharedTest?.read().app?.rows[0]?.audioText===' + JSON.stringify(variant === "phone" ? "word updated" : "word");
  const suite = join(kit.directory, "join.txt");
  const pictureUrl = index => origin + "/api/scripts/" + script + "/pictures/" + pictures[index].ref.sha256;
  const resources = index => `performance.getEntriesByName(${JSON.stringify(pictureUrl(index))})`;
  const pending = index => resources(index) + ".some(entry=>entry.responseStatus===404)";
  const rendered = index => `document.querySelector('#rows .visual-media img[data-blob="${pictures[index].ref.sha256}"]')?.naturalWidth===1`;
  const replace = `window.__splitpageFormats.openFile(new File([JSON.stringify({schema:2,title:"Separate script",paragraphsDecided:true,rows:[{id:"separate",audioText:"Separate narration"}]})],"separate.splitpage"))`;
  const reenter = ["open /invite.html", "click #invite", "wait " + exactUrl];
  const summary = "wait !document.querySelector('#join-script-summary')?.hidden && !!document.querySelector('#join-script-summary h3')?.textContent";
  const name = "eval {const name=document.querySelector('#join-script-name');name.value='Guest Editor';document.querySelector('input[name=join-colour][aria-label=Amber]').checked=true;}true";
  const confirmJoin = "click #join-script-modal [type=submit]";
  const cancel = "click #join-script-modal [data-dialog-cancel]";
  const leave = ["click #btn-file", "click [data-file-action=leave-shared-script]",
    "expect document.querySelector('[data-save-copy]')?.textContent.includes('Save a copy first')",
    "click #leave-script-modal [data-leave-script]"];
  const delay = ms => `eval new Promise(resolve=>setTimeout(()=>resolve(true),${ms}))`;
  const pictureSteps = variant === "replacement" ? [
    ...reenter, summary, name, confirmJoin,
    "wait " + pending(0),
    'eval "publish-initial"',
    "wait window.__sharedTest.invitationConnected()", "wait " + rendered(0),
    'eval "show-replacement-reference"',
    "wait " + pending(3), "eval " + replace,
    "wait !window.__sharedTest.invitationConnected()&&window.__splitpageFormats.state().title==='Separate script'",
    "eval window.getCount=" + resources(3) + ".length;true",
    delay(1_750),
    "expect window.getCount===" + resources(3) + ".length"
  ] : variant === "pictures" ? [
    ...reenter, summary, name, confirmJoin,
    "wait " + pending(0),
    "expect !window.__sharedTest.invitationSettled()&&!(" + seeded + ")",
    cancel,
    "wait window.__sharedTest.invitationSettled() && !document.querySelector('#join-script-modal')",
    "expect " + browserExpression(membershipAbsent, deployment + "/" + script),
    'eval "stream-initial-picture"',
    ...reenter, summary, confirmJoin,
    "wait document.querySelector('#join-script-status').textContent.startsWith('Downloading pictures')",
    delay(16_000),
    "expect document.querySelector('#join-script-status').textContent.startsWith('Downloading pictures')",
    "wait " + seeded, "wait window.__sharedTest.invitationConnected()", "wait " + rendered(0),
    'eval "verify-single-provider"',
    delay(15_250),
    'eval "show-late-reference"',
    "wait " + pending(1),
    `wait document.querySelector('#rows .visual-media img[data-blob="${pictures[1]?.ref.sha256}"]')?.alt==="Picture not uploaded yet"`,
    'eval "publish-late"',
    "wait " + rendered(1),
    'eval "show-leave-reference"',
    "wait " + pending(2),
    ...leave,
    "wait !window.__sharedTest.invitationConnected()",
    "expect " + browserExpression(membershipAbsent, deployment + "/" + script),
    "eval window.getCount=" + resources(2) + ".length;true",
    delay(1_750),
    "expect window.getCount===" + resources(2) + ".length"
  ] : null;
  const joinSteps = ["wait " + seeded, "wait window.__sharedTest.invitationConnected()",
    "expect !document.querySelector('#join-script-modal')"];
  const restartSteps = [
    ...reenter, "wait document.querySelector('#join-script-status')?.textContent.startsWith('Loading script')",
    'eval "restart-initial-snapshot"', summary, name, confirmJoin, ...joinSteps
  ];
  const retrySteps = [
    ...reenter, "wait document.querySelector('#join-script-status')?.textContent.startsWith('Could not reach the relay.')",
    "expect document.querySelector('#join-script-modal [type=submit]').textContent==='Try again'",
    'eval "restore-relay"', confirmJoin, summary,
    "eval " + replace, "wait window.__splitpageFormats.state().title==='Separate script'",
    name, confirmJoin, ...joinSteps
  ];
  const refusal = variant === "deleted" ? "was deleted" : variant === "unsupported-version"
    ? "needs a newer version of Splitpage" : "reset or revoked";
  const steps = pictureSteps ?? (variant === "phone" ? phoneLayoutSteps({ summary, name, confirmJoin, joinSteps, leave, deployment, script })
    : variant === "restart" ? restartSteps : variant === "retry" ? retrySteps : [
    "open /invite.html",
    ...(accepted ? ["eval window.open(document.querySelector('#invite').href,'join-peer');true"] : []),
    "click #invite",
    "wait " + exactUrl,
    "expect history.state===null&&history.length===3",
    ...(accepted ? [
      "wait document.querySelector('#join-script-status')?.textContent.startsWith('Loading script')",
      'eval "delay-initial-snapshot"', delay(16_100), summary,
      "expect document.querySelector('#join-script-summary p').textContent==='1 beat · 0 pictures'",
      "expect !document.querySelector('#join-script-identity').hidden",
      name, confirmJoin, "wait window.__sharedTest?.invitationSettled()",
      "wait " + seeded, "wait window.__sharedTest.invitationConnected()",
      "expect localStorage.getItem('splitpage-comment-author')==='Guest Editor'",
      "expect localStorage.getItem('splitpage-person-color')==='#F9B64F'",
      "wait document.querySelector('#btn-save')?.textContent==='Saved to server'",
      "click #btn-write",
      "click #btn-file",
      "expect document.querySelector('#fm-card-meta')?.textContent==='Saved to server · Shared script'",
      "click [data-file-action=leave-shared-script]",
      "wait document.querySelector('#leave-script-modal')",
      "expect document.querySelector('#leave-script-warning')?.hidden===true",
      "click #leave-script-modal [data-dialog-cancel]",
      "click #btn-split",
      "wait document.querySelector('#writer').hidden",
      "click #btn-file", "click [data-file-action=history]",
      "wait document.querySelector('[data-shared-version]')",
      "expect document.querySelector('#history-older').hidden",
      "click [data-shared-version]",
      "wait document.querySelector('[aria-label=\"Read-only version\"] article')?.textContent.includes('word')",
      "expect document.querySelector('[data-shared-history=save]').textContent==='Save a copy…'",
      "expect document.querySelector('[data-shared-history=put-back]').textContent==='Put this beat back'",
      "click [data-shared-history=back]", "wait document.querySelector('[data-shared-version]')",
      "click #history-close",
      "eval window.joinPeer=window.open('','join-peer');true",
      "wait window.joinPeer?.document.querySelector('#join-script-summary')?.hidden===false",
      "eval {const peer=window.joinPeer.document;peer.querySelector('#join-script-name').value='Other Editor';peer.querySelector('#join-script-modal [type=submit]').click();}true",
      "wait window.joinPeer.document.querySelector('#join-script-status')?.textContent==='This shared script is already open in another tab.'",
      "eval window.joinPeer.close();true"
    ] : [
      "wait window.__sharedTest?.invitationSettled()",
      "expect document.querySelector('#join-script-status').textContent.includes(" +
        JSON.stringify(refusal) + ")",
      "expect !(" + seeded + ")&&!window.__sharedTest.invitationConnected()",
      "expect " + browserExpression(membershipAbsent, deployment + "/" + script)
    ]),
    "eval history.back();true",
    'wait location.pathname==="/invite.html"',
    "eval history.forward();true",
    "wait " + exactUrl,
    "expect history.state===null",
    ...(accepted ? [
      "eval location.reload();true",
      "wait " + exactUrl + "&&performance.getEntriesByType('navigation')[0]?.type==='reload'&&(" + seeded + ")",
      "expect !document.querySelector('#join-script-modal')",
      "eval window.__newTab.open();true",
      "wait document.querySelector('#newtab-recents-label')?.textContent==='Shared scripts on this device'",
      "expect document.querySelector('#newtab-recents-list')?.textContent.includes('Your browser can clear local copies.')",
      "expect document.querySelector('#newtab-recents-list')?.textContent.includes('you need to be able to load this app')",
      "expect !!document.querySelector('#newtab-recents-list button[data-shared]')",
      "eval window.__newTab.isOpen() && document.querySelector('[data-newtab-action=dismiss]').click();true",
      ...leave,
      "wait !document.querySelector('#leave-script-modal')",
      "expect " + browserExpression(membershipAbsent, deployment + "/" + script)
    ] : ["expect " + browserExpression(membershipAbsent, deployment + "/" + script)])
  ]);
  await writeFile(suite, steps.join("\n"));
  let peer;
  const writeRef = async index => {
    peer ??= kit.copy(relayPort, { kind: "state", state }, script, token);
    await kit.until(() => peer.relay.status().firstSyncDone || undefined);
    const id = peer.session.document().rows[0].id;
    assert.equal(peer.session.commands.setField({ kind: "gallery", id }, { imageRef: pictures[index].ref }).kind, "written");
  };
  const publish = async index => {
    const response = await fetch(pictureUrl(index), {
      method: "PUT", headers: { Authorization: "Bearer " + token, "Content-Type": pictures[index].ref.mime },
      body: new Uint8Array(pictures[index].bytes)
    });
    assert.equal(response.status, 201);
  };
  const actions = new Map([
    ["delay-initial-snapshot", async () => {
      await kit.until(() => run.messages.includes("loading") || undefined);
      await delayFor(16_000, undefined, { signal: t.signal });
      run.send("release-invitation-load");
    }],
    ["restart-initial-snapshot", async () => {
      await kit.until(() => run.messages.includes("loading") || undefined);
      assert.equal(ingress?.attempts(), 1);
      ingress.cutFirst();
      await kit.until(() => run.messages.filter(message => message === "authentication-attempted").length === 2 || undefined);
      run.send("release-invitation-load");
    }],
    ["restore-relay", () => ingress.restore()],
    ["stream-initial-picture", async () => {
      run.send({ streamPicture: { sha: pictures[0].ref.sha256, base64: pictures[0].bytes.toString("base64") } });
      await kit.until(() => run.messages.includes("picture-stream-ready") || undefined);
    }],
    ["publish-initial", () => publish(0)], ["show-late-reference", () => writeRef(1)],
    ["publish-late", () => publish(1)], ["show-leave-reference", () => writeRef(2)],
    ["show-replacement-reference", () => writeRef(3)],
    ["verify-single-provider", async () => {
      const status = await (await run.owner("status")).json();
      assert.equal(status.connections.authenticated, 1);
    }]
  ]);
  for (const marker of actions.keys()) if (!steps.includes(`eval "${marker}"`)) actions.delete(marker);
  let result;
  let actionFailure;
  try {
    const running = exec(process.execPath, [driver, "--script", suite, "--port", "0", "--cdp-port", String(await freePort()),
      "--root", fixture, "--shot-dir", kit.directory, "--log-console"],
    { timeout: 55_000, signal: t.signal });
    const acted = actOnMarkers(running.child, actions, error => { actionFailure = error; });
    result = await running;
    await acted();
    assert.equal(actions.size, 0);
  } catch (error) {
    result = error;
  }
  let logs;
  try {
    await run.stop("clean");
  } finally {
    logs = [result.stdout, result.stderr, run.output(), run.errors()].join("\n");
    assert.equal(logs.includes(token), false, "captured browser and relay logs exclude the token");
  }
  if (actionFailure) throw actionFailure;
  assert.ok(!result.code && !result.killed, logs);
  if (variant === "restart") assert.equal(ingress?.attempts(), 3);
  if (variant === "pictures") assert.ok(run.messages.includes("picture-stream-started"));
  assert.match(result.stdout, /RESULT: \d+\/\d+ checks passed/);
  t.diagnostic(result.stdout.match(/RESULT: \d+\/\d+ checks passed/)[0]);
  assert.ok(run.messages.filter(message => message === "authentication-attempted").length >= (accepted ? 2 : variant === "deleted" ? 0 : 1));
});

test("a browser joins a passworded relay, re-enters after a live change and a restart, and loses access after reset", { timeout: 60_000 }, async t => {
  const kit = serverHarness(t, 55_000);
  const port = await freePort();
  const origin = "http://127.0.0.1:" + port;
  const deployment = randomUUID();
  const passwords = ["Initial", "Changed", "After reload"].map(prefix => prefix + " " + randomUUID());
  const [initial, changed, restarted] = passwords;
  await writeShell(kit.directory);
  const run = kit.launch({
    SPLITPAGE_PORT: String(port), SPLITPAGE_ALLOWED_ORIGINS: origin, SPLITPAGE_DEPLOYMENT_ID: deployment,
    SPLITPAGE_APP_DIR: kit.directory, SPLITPAGE_TEST_REPORT_AUTH: "1"
  });
  const { scriptId: script, owner, guest } = await run.createScriptWithCredentials(randomUUID(), kit.seed(), undefined, initial);
  const target = origin + "/?join=" + script;
  await writeFile(join(kit.directory, "invite.html"), `<!doctype html><a id="invite" href="${target}#${guest.token}">Open invitation</a>`);
  const banner = "document.getElementById('collab-access-banner')";
  const recovery = "#collab-access-reenter-password";
  const reentryInput = "#link-password-modal input[type=password]";
  const joinSubmit = "click #join-script-modal [type=submit]";
  const connected = "window.__sharedTest?.read().app?.rows[0]?.audioText==='word' && " +
    "document.getElementById('shared-pill')?.getAttribute('aria-label')==='Shared · Connected'";
  const standalone = `window.__splitpageFormats.openFile(new File([JSON.stringify({
    schema: 2, title: "Separate script", paragraphsDecided: true, rows: [{ id: "separate", audioText: "Separate narration" }]
  })], "separate.splitpage"))`.replaceAll(/\s*\r?\n\s*/g, " ");
  const fill = (selector, value) => `eval {document.querySelector(${JSON.stringify(selector)}).value=${JSON.stringify(value)};}true`;
  const reenter = password => [
    "click " + recovery, "wait document.querySelector(" + JSON.stringify(reentryInput + ":not(:disabled)") + ")",
    fill(reentryInput, password), "click #link-password-modal [type=submit]",
    "wait " + connected, "expect !document.querySelector('#link-password-modal') && " + banner + ".hidden"
  ];
  const commands = [
    "open /invite.html", "click #invite", "wait location.href===" + JSON.stringify(origin + "/"),
    "wait document.querySelector('#join-script-password-label')?.hidden===false",
    "expect document.activeElement.id==='join-script-password'",
    fill("#join-script-password", "wrong password"), joinSubmit,
    "wait document.querySelector('#join-script-status')?.textContent.startsWith('The password is incorrect')",
    "expect document.querySelector('#join-script-password').value===''",
    fill("#join-script-password", initial), joinSubmit,
    "wait document.querySelector('#join-script-summary')?.hidden===false",
    fill("#join-script-name", "Guest"), joinSubmit, "wait " + connected,
    'eval "change-live"', "wait !" + banner + ".hidden && !document.querySelector('" + recovery + "').hidden",
    ...reenter(changed),
    "eval location.reload();true",
    "wait performance.getEntriesByType('navigation')[0]?.type==='reload' && (" + connected + ")",
    "open /invite.html", "wait location.pathname==='/invite.html'",
    'eval "change-offline"', "wait fetch('/offline-ready.txt', {cache:'no-store'}).then(response=>response.ok)",
    "goto " + origin + "/", "wait window.__splitpageFormats",
    "eval window.trySeparate=()=>{if(window.openingSeparate)return false;window.openingSeparate=true;Promise.resolve(" +
      standalone + ").then(opened=>{window.separateOpened=opened;window.openingSeparate=false});return false};true",
    "wait window.separateOpened || window.trySeparate()",
    "wait window.__splitpageFormats.state().title==='Separate script' && !document.getElementById('shared-pill')",
    "eval window.__newTab.open();true",
    "wait document.querySelector('#newtab-recents-list button[data-shared]')",
    "click #newtab-recents-list button[data-shared]",
    "wait document.querySelector('#newtab-page')?.hidden === true",
    "wait window.__sharedTest?.read().app?.rows[0]?.audioText==='word'",
    "wait !" + banner + ".hidden && !document.querySelector('" + recovery + "').hidden",
    'eval "start-retry-check"', "eval new Promise(resolve=>setTimeout(()=>resolve(true), 2300))", 'eval "check-no-retry"',
    ...reenter(restarted),
    'eval "reset-link"', "wait !" + banner + ".hidden && document.querySelector('" + recovery + "').hidden",
    "expect !document.querySelector('#collab-access-export').hidden && !document.querySelector('#collab-access-leave').hidden",
    "expect document.querySelector('#collaboration-announcements')?.textContent.startsWith('Access removed.')",
    "quit"
  ];
  const suite = join(kit.directory, "password-join.txt");
  await writeFile(suite, commands.join("\n"));
  const change = async password => {
    const response = await run.owner(`scripts/${script}/password`, {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password })
    }, owner.token);
    assert.equal(response.status, 204);
  };
  const attempts = () => run.messages.filter(message => message === "authentication-attempted").length;
  let before = 0;
  const actions = new Map([
    ["change-live", () => change(changed)],
    ["change-offline", async () => {
      await change(restarted);
      await writeFile(join(kit.directory, "offline-ready.txt"), "ready");
    }],
    ["start-retry-check", () => { before = attempts(); }],
    ["check-no-retry", () => { assert.equal(attempts(), before); }],
    ["reset-link", async () => {
      assert.equal((await run.owner(`scripts/${script}/reset`, { method: "POST" }, owner.token)).status, 200);
    }]
  ]);
  const running = exec(process.execPath, [driver, "--script", suite, "--port", "0", "--cdp-port", String(await freePort()),
    "--root", kit.directory, "--shot-dir", kit.directory, "--log-console"], { timeout: 45_000, signal: t.signal });
  let actionFailure;
  const acted = actOnMarkers(running.child, actions, error => { actionFailure = error; });
  const result = await running.catch(error => error);
  await acted();
  await run.stop("clean");
  const logs = [result.stdout, result.stderr, run.output(), run.errors()].join("\n");
  for (const secret of [...passwords, guest.token, owner.token]) {
    assert.equal(logs.includes(secret), false, "captured logs must exclude passwords and invitations");
  }
  if (actionFailure) throw actionFailure;
  assert.ok(!result.code && !result.killed, logs);
  assert.equal(actions.size, 0);
  assert.match(result.stdout, /RESULT: \d+\/\d+ checks passed/);
});

test("a signed-in browser account shares only with a relay grant, cleans up interrupted uploads and invites a guest", { timeout: 120_000 }, async t => {
  const kit = serverHarness(t, 115_000);
  const origin = "http://127.0.0.1:" + await freePort();
  const deployment = randomUUID();
  const password = "Share " + randomUUID();
  await writeShell(kit.directory);
  const relay = kit.launch({
    SPLITPAGE_PORT: new URL(origin).port, SPLITPAGE_ALLOWED_ORIGINS: origin,
    SPLITPAGE_DEPLOYMENT_ID: deployment, SPLITPAGE_APP_DIR: kit.directory
  });
  const { accountId, code } = await createAccount(kit, relay, "Browser host");
  await writeFile(join(kit.directory, "host-enrol.html"), `<!doctype html><a id="enrol" href="${origin}/?enrol#${code}">Enrol</a>`);
  let link = "";
  const probe = createHttpServer(async (request, response) => {
    response.setHeader("Access-Control-Allow-Origin", origin);
    const [, action, value] = (request.url ?? "").split("/");
    if (action === "grant") {
      const grant = value === "none" ? { canHost: false, maxScripts: null } : { canHost: true, maxScripts: Number(value) };
      const result = await relay.owner(`accounts/${accountId}/hosting`, { method: "PATCH", body: JSON.stringify(grant) });
      response.writeHead(result.status).end();
      return;
    }
    if (action === "link") {
      for await (const chunk of request) link += chunk;
      kit.redact(link.split("#")[1]);
      response.writeHead(204).end();
      return;
    }
    if (action === "copied") {
      let copied = "";
      for await (const chunk of request) copied += chunk;
      response.writeHead(link && copied === link ? 204 : 409).end();
      return;
    }
    using db = new DatabaseSync(join(kit.directory, "relay.sqlite"), { readOnly: true });
    const row = db.prepare("SELECT status, editors_can_name AS naming FROM scripts WHERE name = ? AND owner_account_id = ?").get(value ?? "", accountId);
    response.end(String(action === "naming" ? row?.naming : row?.status));
  });
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  t.after(() => new Promise(resolve => { probe.close(resolve); probe.closeAllConnections(); }));
  const probeUrl = `http://127.0.0.1:${probe.address().port}`;
  const call = path => `expect fetch('${probeUrl}/${path}').then(reply=>reply.status===204)`;
  const shareItem = "document.querySelector('#file-menu [data-file-action=\"share-script\"]')";
  const menuOffers = `(${shareItem}!==null && !${shareItem}.closest('.menu-group').hidden)`;
  const status = "document.getElementById('share-script-status')?.textContent";
  const deleted = from => `expect (async()=>{const id=${from};for(let i=0;i<75;i++){` +
    `if(await fetch('${probeUrl}/status/'+id).then(reply=>reply.text())==='deleted')return true;` +
    "await new Promise(resolve=>setTimeout(resolve,200))}return false})()";
  const toggleMenu = "eval document.getElementById('btn-file').click();true";
  const openShare = [
    "eval document.querySelector('#file-menu:not([hidden])')||document.getElementById('btn-file').click();true",
    "wait " + menuOffers, "click #file-menu [data-file-action=\"share-script\"]",
    "wait document.querySelector('[data-share=\"start\"]')&&!document.querySelector('[data-share=\"start\"]').hidden"
  ];
  const refresh = "eval document.dispatchEvent(new Event('visibilitychange'));true";
  const gate = browserExpression(() => {
    const original = window.fetch;
    window.fetch = async function (input, init) {
      const mode = window.gateMode;
      if (!mode || init?.method !== "POST" || new URL(String(input), location.href).pathname !== "/api/scripts") return original.call(this, input, init);
      window.gateMode = null;
      const wait = () => new Promise(resolve => { window.gateReached = true; window.releaseGate = resolve; });
      if (mode === "before") await wait();
      const response = await original.call(this, input, init);
      if (mode === "after") {
        if (response.ok) sessionStorage.setItem("lastScript", (await response.clone().json()).scriptId);
        await wait();
      }
      return response;
    };
    return true;
  });
  const armed = mode => `eval window.gateReached=false;window.gateMode='${mode}';true`;
  const accountRecord = browserExpression(action => new Promise((resolve, reject) => {
    const open = indexedDB.open("splitpage-relay-accounts");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const store = open.result.transaction("credentials", "readwrite").objectStore("credentials");
      const done = request => { request.onsuccess = () => { open.result.close(); resolve(true); }; request.onerror = () => reject(request.error); };
      if (action === "restore") done(store.put(window.savedAccount.value, window.savedAccount.key));
      else {
        const cursor = store.openCursor();
        cursor.onsuccess = () => {
          window.savedAccount = { key: cursor.result.key, value: cursor.result.value };
          done(cursor.result.delete());
        };
      }
    };
  }), "remove").replace(/\("remove"\)$/, "(window.accountAction)");
  const secrets = browserExpression(() => new Promise((resolve, reject) => {
    const read = (name, store) => new Promise((done, fail) => {
      const open = indexedDB.open(name);
      open.onerror = () => fail(open.error);
      open.onsuccess = () => {
        const all = open.result.transaction(store).objectStore(store).getAll();
        all.onsuccess = () => { open.result.close(); done(all.result); };
        all.onerror = () => fail(all.error);
      };
    });
    Promise.all([read("splitpage-native-replica-log", "invitations"), read("splitpage-relay-accounts", "credentials")]).then(([invitations, accounts]) => {
      window.sharedSecrets = { invitations, tokens: [...invitations.flatMap(entry => [entry.token, entry.guestLinkToken]), ...accounts.map(entry => entry.token)].filter(Boolean) };
      resolve(true);
    }, reject);
  }));
  const membership = "window.sharedSecrets.invitations.length===1&&window.sharedSecrets.invitations[0].role==='owner'&&" +
    "window.sharedSecrets.invitations[0].linkPasswordRequired===true&&window.sharedSecrets.invitations[0].guestLinkToken===window.sharedLink.split('#')[1]&&" +
    "window.sharedSecrets.invitations[0].token!==window.sharedSecrets.invitations[0].guestLinkToken&&!JSON.stringify(window.sharedSecrets.invitations).includes('ad_')";
  const exported = "window.__appDataTest.build().then(bundle=>{const text=JSON.stringify(bundle);" +
    "return window.sharedSecrets.tokens.length===3&&window.sharedSecrets.tokens.every(token=>!text.includes(token))})";
  const suite = join(kit.directory, "browser-share.txt");
  await writeFile(suite, [
    "open /host-enrol.html", "click #enrol", "wait document.getElementById('settings-modal')?.hidden===false",
    "wait document.querySelector('#settings-account-enrol:not([aria-disabled=true])')", "click #settings-account-enrol",
    "wait document.querySelector('#settings-account-name')?.textContent==='Signed in as Browser host'",
    "click #settings-modal [data-settings-action=close]",
    "wait performance.getEntriesByType('resource').some(entry=>entry.name.endsWith('/hosting'))",
    "wait document.querySelectorAll('#rows .row').length > 0",
    toggleMenu, "expect !" + menuOffers, toggleMenu,
    call("grant/0"), refresh, ...openShare,
    "click [data-share=\"start\"]",
    `wait ${status}==='This relay account has reached its limit of shared scripts.'`,
    "expect document.querySelector('[data-share=\"start\"]').hidden", "click [data-share=\"close\"]",
    call("grant/10"), "eval " + gate,
    armed("after"), ...openShare, "click [data-share=\"start\"]", "wait window.gateReached",
    "click [data-share=\"close\"]", "eval window.releaseGate();true",
    "wait document.getElementById('share-script-modal')===null", deleted("sessionStorage.getItem('lastScript')"),
    armed("after"), ...openShare, "click [data-share=\"start\"]", "wait window.gateReached",
    "eval location.reload();true", "wait document.querySelectorAll('#rows .row').length > 0",
    deleted("sessionStorage.getItem('lastScript')"),
    "eval " + gate, armed("before"), ...openShare, "click [data-share=\"start\"]", "wait window.gateReached",
    call("grant/none"), "eval window.releaseGate();true",
    `wait ${status}==='This relay account can’t share scripts. Ask the relay operator to allow it.'`,
    "click [data-share=\"close\"]", toggleMenu, "wait !" + menuOffers, toggleMenu,
    call("grant/10"), refresh,
    armed("after"), ...openShare, "click [data-share=\"start\"]", "wait window.gateReached",
    "eval window.accountAction='remove';true", "expect " + accountRecord, "eval window.releaseGate();true",
    `wait ${status}==='The relay account changed during upload. Open Share again to share with the current account.'`,
    deleted("sessionStorage.getItem('lastScript')"), "click [data-share=\"close\"]",
    "eval window.accountAction='restore';true", "expect " + accountRecord, refresh,
    ...openShare, "click #share-script-protected",
    "eval document.getElementById('share-script-password').value=" + JSON.stringify(password) + ";true",
    "click [data-share=\"start\"]", "wait document.getElementById('share-script-link')?.hidden===false",
    "eval window.sharedLink=document.querySelector('#share-script-link input').value;true",
    `expect new RegExp('^${origin.replaceAll(".", "\\\\.")}/\\\\?join=[A-Za-z0-9_-]+#[A-Za-z0-9_-]{43}$').test(window.sharedLink)`,
    `expect fetch('${probeUrl}/link',{method:'POST',body:window.sharedLink}).then(reply=>reply.status===204)`,
    "click [data-share=\"close\"]", "wait document.getElementById('shared-pill')",
    "expect " + secrets, "expect " + membership, "expect " + exported,
    "click #shared-pill", "click [data-sharing-people] summary", "wait document.querySelector('[data-sharing=\"naming\"]:not([hidden]):not(:disabled)')",
    "click [data-sharing=\"naming\"]", "wait document.querySelector('[data-sharing=\"naming\"]').getAttribute('aria-checked')==='true'",
    `expect fetch('${probeUrl}/naming/'+new URL(window.sharedLink).searchParams.get('join')).then(reply=>reply.text()).then(value=>value==='1')`,
    "quit"
  ].join("\n"));
  const host = await exec(process.execPath, [driver, "--script", suite, "--port", "0", "--cdp-port", String(await freePort()),
    "--root", kit.directory, "--shot-dir", kit.directory, "--log-console"], { timeout: 90_000, signal: t.signal }).catch(error => error);
  assert.ok(!host.code && !host.killed, [host.stdout, host.stderr, relay.output(), relay.errors()].join("\n"));
  assert.match(host.stdout, /RESULT: \d+\/\d+ checks passed/);
  {
    using db = new DatabaseSync(join(kit.directory, "relay.sqlite"), { readOnly: true });
    const statuses = db.prepare("SELECT status FROM scripts WHERE owner_account_id = ? ORDER BY status").all(accountId).map(row => row.status);
    assert.deepEqual(statuses, ["active", "deleted", "deleted", "deleted"]);
  }
  assert.ok(link);
  await writeFile(join(kit.directory, "guest-link.html"), `<!doctype html><a id="invite" href="${link}">Open invitation</a>`);
  const guestSuite = join(kit.directory, "browser-share-guest.txt");
  await writeFile(guestSuite, [
    "open /guest-link.html", "click #invite",
    "wait document.querySelector('#join-script-password-label')?.hidden===false",
    "expect location.hash===''",
    "eval document.querySelector('#join-script-password').value=" + JSON.stringify(password) + ";true",
    "click #join-script-modal [type=submit]",
    "wait document.querySelector('#join-script-summary')?.hidden===false",
    "eval document.querySelector('#join-script-name').value='Guest';true", "click #join-script-modal [type=submit]",
    "wait /· Connected( · \\d+ here now)?$/.test(document.getElementById('shared-pill')?.getAttribute('aria-label'))",
    "eval const write=navigator.clipboard.write.bind(navigator.clipboard);navigator.clipboard.write=async items=>{await write(items);window.copiedLink=await (await items[0].getType('text/plain')).text()};true",
    "click #shared-pill", "wait document.querySelector('[data-sharing=\"copy\"]:not([hidden]):not(:disabled)')",
    "expect ['reset','password','stop','naming'].every(name=>document.querySelector('[data-sharing=\"'+name+'\"]').hidden)",
    "click [data-sharing=\"copy\"]",
    "wait document.getElementById('shared-popover').textContent.includes('Link copied.')",
    `expect fetch('${probeUrl}/copied',{method:'POST',body:window.copiedLink}).then(reply=>reply.status===204)`,
    "quit"
  ].join("\n"));
  const guest = await exec(process.execPath, [driver, "--script", guestSuite, "--port", "0", "--cdp-port", String(await freePort()),
    "--root", kit.directory, "--shot-dir", kit.directory, "--log-console"], { timeout: 45_000, signal: t.signal }).catch(error => error);
  assert.ok(!guest.code && !guest.killed, [guest.stdout, guest.stderr].join("\n"));
  assert.match(guest.stdout, /RESULT: \d+\/\d+ checks passed/);
  const logs = [host.stdout, host.stderr, guest.stdout, guest.stderr, relay.output(), relay.errors()].join("\n");
  for (const secret of [code, password, link.split("#")[1]]) assert.equal(logs.includes(secret), false, "captured logs must exclude credentials");
  t.diagnostic([host, guest].map(result => result.stdout.match(/RESULT: \d+\/\d+ checks passed/)[0]).join("; "));
});

test("a browser owner on another origin shares and manages sharing through the relay", { timeout: 90_000 }, async t => {
  const kit = serverHarness(t, 85_000);
  const relayOrigin = "http://127.0.0.1:" + await freePort();
  const appPort = await freePort();
  const appOrigin = `http://localhost:${appPort}`;
  const deployment = randomUUID();
  await writeFile(join(kit.directory, "index.html"), build(true));
  const relay = kit.launch({ SPLITPAGE_PORT: new URL(relayOrigin).port, SPLITPAGE_ALLOWED_ORIGINS: appOrigin, SPLITPAGE_DEPLOYMENT_ID: deployment });
  const { accountId, code } = await createAccount(kit, relay, "Cross-origin owner");
  const enrolled = await relay.owner("accounts/enrol", { method: "POST", headers: { Origin: appOrigin }, body: JSON.stringify({ code }) }, null);
  assert.equal(enrolled.status, 201);
  const account = await enrolled.json();
  kit.redact(account.token);
  assert.equal((await relay.owner(`accounts/${accountId}/hosting`, { method: "PATCH", body: JSON.stringify({ canHost: true, maxScripts: 2 }) })).status, 204);
  const signIn = browserExpression(({ key, record, scope }) => new Promise((resolve, reject) => {
    const open = indexedDB.open("splitpage-relay-accounts", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("credentials");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const transaction = open.result.transaction("credentials", "readwrite");
      transaction.objectStore("credentials").put(record, key);
      transaction.oncomplete = () => {
        open.result.close();
        localStorage.setItem("splitpage-relay-account-scope", JSON.stringify(scope));
        window.confirm = () => true;
        document.dispatchEvent(new Event("visibilitychange"));
        resolve(true);
      };
    };
  }), { key: `${relayOrigin}/${deployment}`, record: account, scope: { address: relayOrigin, deployment } });
  const shareItem = "document.querySelector('#file-menu [data-file-action=\"share-script\"]')";
  const sharing = name => `document.querySelector('[data-sharing="${name}"]:not([hidden]):not(:disabled)')`;
  const popoverStatus = "document.querySelector('.sharing-details > p[role=status]')?.textContent";
  const suite = join(kit.directory, "cross-origin-owner.txt");
  await writeFile(suite, [
    "open /index.html", "wait document.querySelectorAll('#rows .row').length > 0",
    "eval " + signIn,
    `wait performance.getEntriesByType('resource').some(entry=>entry.name==='${relayOrigin}/api/accounts/${accountId}/hosting')`,
    "eval document.getElementById('btn-file').click();true",
    `wait ${shareItem}!==null && !${shareItem}.closest('.menu-group').hidden`,
    "click #file-menu [data-file-action=\"share-script\"]",
    "wait document.querySelector('[data-share=\"start\"]')&&!document.querySelector('[data-share=\"start\"]').hidden",
    "click [data-share=\"start\"]", "wait document.getElementById('share-script-link')?.hidden===false",
    "eval window.sharedLink=document.querySelector('#share-script-link input').value;true",
    `expect window.sharedLink.startsWith('${relayOrigin}/?join=')`,
    "click [data-share=\"close\"]", "wait document.getElementById('shared-pill')?.getAttribute('aria-label')?.endsWith('Connected')",
    "click #shared-pill", "wait " + sharing("password"), "click [data-sharing=\"password\"]",
    "wait document.querySelector('#link-password-modal input')",
    "eval document.querySelector('#link-password-modal input').value='Owner password';true",
    "click #link-password-modal [type=submit]", "wait !document.getElementById('link-password-modal')",
    "click #shared-pill", "wait document.querySelector('[data-sharing=\"password\"]')?.textContent==='Change password…'",
    "click [data-sharing-people] summary", "wait " + sharing("naming"), "click [data-sharing=\"naming\"]",
    "wait document.querySelector('[data-sharing=\"naming\"]').getAttribute('aria-checked')==='true'",
    "wait " + sharing("reset"), "click [data-sharing=\"reset\"]", `wait ${popoverStatus}==='Guest link reset.'`,
    "wait " + sharing("stop"), "click [data-sharing=\"stop\"]",
    `wait performance.getEntriesByType('resource').some(entry=>entry.name==='${relayOrigin}/api/scripts/'+new URL(window.sharedLink).searchParams.get('join'))`,
    "quit"
  ].join("\n"));
  const result = await exec(process.execPath, [driver, "--script", suite, "--port", String(appPort), "--cdp-port", String(await freePort()),
    "--root", kit.directory, "--shot-dir", kit.directory, "--log-console"], { timeout: 70_000, signal: t.signal }).catch(error => error);
  const logs = [result.stdout, result.stderr, relay.output(), relay.errors()].join("\n");
  assert.ok(!result.code && !result.killed, logs);
  assert.match(result.stdout, /RESULT: \d+\/\d+ checks passed/);
  assert.doesNotMatch(result.stdout, /CORS/, "no request was blocked by the browser");
  for (const secret of [code, account.token]) assert.equal(logs.includes(secret), false, "captured logs must exclude credentials");
  using db = new DatabaseSync(join(kit.directory, "relay.sqlite"), { readOnly: true });
  const rows = db.prepare("SELECT status, editors_can_name AS naming FROM scripts WHERE owner_account_id = ?").all(accountId);
  assert.deepEqual(rows.map(row => ({ ...row })), [{ status: "deleted", naming: 1 }]);
  t.diagnostic(result.stdout.match(/RESULT: \d+\/\d+ checks passed/)[0]);
});
