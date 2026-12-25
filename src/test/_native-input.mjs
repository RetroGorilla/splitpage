import { leaveToStandby } from "../../tests/bootstrap/native-entry-switch-support.ts";

export function cleanSession() {
  leaveToStandby(() => window.__sharedTest.leave());
}

export function beforeInput(target, inputType, data = null, extra = {}) {
  const event = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType, data, ...extra });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

export function compose(target, type, data) {
  const event = new window.CompositionEvent("composition" + type, { bubbles: true, cancelable: true, data });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}
