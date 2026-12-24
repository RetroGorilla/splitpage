import type { BrollRecordsMount } from "../../features/broll/ports.ts";
import { owned } from "../../features/routing/owned.ts";

export const broll = owned<BrollRecordsMount>();
