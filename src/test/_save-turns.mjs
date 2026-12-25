import { mock } from "node:test";
import { historyOwner } from "../bootstrap/wiring/history.ts";
import { saveBusy } from "../bootstrap/wiring/save-owners.ts";

async function immediates(count) {
  for (let turn = 0; turn < count; turn++) await new Promise((resolve) => { setImmediate(resolve); });
}

export async function turns(count = 40) {
  for (let round = 0; round < 2; round++) {
    await immediates(count);
    await window.__historyTest.idle();
  }
}

export async function historyHolds(docId, text) {
  for (const entry of (await historyOwner().listDocHistory(docId)).entries) {
    const stored = await historyOwner().getHistorySnapshot({ docId, id: entry.id });
    if (stored?.stateJson.includes(text)) return true;
  }
  return false;
}

export async function autosaveTurns(count = 60) {
  await immediates(count);
}

export async function wait(ms) {
  for (let left = ms; left > 0; left -= 500) {
    mock.timers.tick(Math.min(500, left));
    await autosaveTurns(20);
    for (let turn = 0; turn < 50 && saveBusy(); turn++) await autosaveTurns(1);
  }
}
