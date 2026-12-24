import type { NotSavedCopies } from "../../application/recovery/not-saved-copies.ts";
import { owned } from "../../features/routing/owned.ts";

export const notSavedCopies = owned<NotSavedCopies>();
