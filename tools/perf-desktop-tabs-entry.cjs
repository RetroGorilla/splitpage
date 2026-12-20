const { app } = require("electron");
const { writeFileSync } = require("node:fs");
const { env } = require("node:process");
const desktop = env.SPLITPAGE_BENCH_DESKTOP;

app.setAppPath(desktop);
app.on("web-contents-created", (_, contents) => contents.setBackgroundThrottling(true));
app.on("browser-window-created", (_, window) => {
  const recordVisibility = () => writeFileSync(env.SPLITPAGE_BENCH_VISIBILITY, JSON.stringify({
    shown: window.isVisible(), minimized: window.isMinimized()
  }));
  for (const event of ["show", "hide", "minimize", "restore"]) window.on(event, recordVisibility);
  window.once("ready-to-show", () => {
    window.showInactive();
    recordVisibility();
  });
});

require("../desktop/main.ts");
