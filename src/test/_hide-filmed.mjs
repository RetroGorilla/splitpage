import { SHOT_HIDE_GRACE_MS } from "../application/shot-hiding.ts";

export function filmedClock(timers) {
  timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  return async () => {
    await new Promise(resolve => window.requestAnimationFrame(resolve));
    timers.tick(SHOT_HIDE_GRACE_MS);
    await new Promise(resolve => window.requestAnimationFrame(resolve));
    timers.tick(200);
  };
}
