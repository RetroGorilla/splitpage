import assert from "node:assert/strict";

export async function settleRows() {
  for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve));
}

export async function checkRowsReference(step, composingCell = null) {
  await settleRows();
  const differences = window.__renderTest.compareRows(composingCell);
  assert.deepEqual(differences, [], step);
}
