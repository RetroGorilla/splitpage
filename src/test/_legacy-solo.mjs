import "./_dom.mjs";
import { after } from "node:test";
import { setSoloFormat4Enabled } from "../bootstrap/wiring/solo-format4.ts";

setSoloFormat4Enabled(false);
after(() => setSoloFormat4Enabled(null));
