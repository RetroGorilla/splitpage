import { bootApp, closeApp } from "./_app-boot.mjs";
import test, { after, afterEach } from "node:test";
import assert from "node:assert/strict";

await bootApp();

const { openOnboarding } = await import("../features/onboarding/onboarding.ts");

after(closeApp);

const wizard = () => document.getElementById("onboarding-modal");
const tourOverlay = () => document.getElementById("tour-overlay");
const toasts = () => Array.from(document.querySelectorAll("#toast-host .toast"), (t) => t.textContent);

function pressTourButton() {
  const button = wizard().querySelector('[data-onboard-action="finish-tour"]');
  button.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }));
}

const wizardSetting = () => JSON.parse(localStorage.getItem("splitpage-onboarding"));

afterEach(() => {
  if (!tourOverlay().hidden) document.getElementById("tour-skip").click();
  wizard().hidden = true;
  localStorage.removeItem("splitpage-onboarding");
  for (const extra of document.querySelectorAll(".test-dialog")) extra.remove();
  for (const toast of document.querySelectorAll("#toast-host .toast")) toast.remove();
});

test("the wizard's tour button closes the wizard and starts the tour", () => {
  openOnboarding();
  assert.equal(wizard().hidden, false);
  pressTourButton();
  assert.equal(wizard().hidden, true);
  assert.equal(tourOverlay().hidden, false);
  assert.deepEqual(toasts(), []);
  assert.equal(wizardSetting().done, true);
  assert.equal(wizardSetting().skipped, false);
});

for (const open of [false, true]) {
  test("the phone comment step points to " + (open ? "Comments inside More" : "More with the menu closed"), t => {
    const sidekick = document.getElementById("btn-sidekick");
    const more = document.getElementById("phone-more");
    const comments = document.querySelector('#phone-views [data-for="btn-comments"]');
    const beat = document.querySelector('#phone-views [data-for="btn-sidekick"]');
    sidekick.checkVisibility = () => false;
    t.after(() => { delete sidekick.checkVisibility; });
    for (const button of [comments, beat]) t.mock.method(button, "getClientRects", () => open ? [new window.DOMRect()] : []);
    const target = t.mock.method(open ? comments : more, "scrollIntoView");
    openOnboarding();
    pressTourButton();
    document.getElementById("tour-next").click();
    document.getElementById("tour-next").click();
    assert.equal(document.getElementById("tour-title").textContent, "Leave a comment");
    assert.equal(document.getElementById("tour-step").textContent, "Step 3 of 5");
    assert.equal(target.mock.callCount(), 1);
  });
}

test("the wizard's tour button obeys the tour's availability rule", () => {
  openOnboarding();
  const other = document.createElement("div");
  other.className = "modal-backdrop test-dialog";
  document.body.append(other);
  pressTourButton();
  assert.equal(wizard().hidden, true);
  assert.equal(tourOverlay().hidden, true);
  assert.ok(toasts().includes("Close the open dialog first."), toasts().join("|"));
  assert.equal(wizardSetting().done, true);
  assert.equal(wizardSetting().skipped, false);
});
