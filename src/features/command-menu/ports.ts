import type { ActionRegistry } from "../../application/actions.ts";
import type { ExportRegistry } from "../../application/export/registry.ts";
import type { DocumentReader } from "../../application/session/document-reader.ts";
import type { HeldFocusSelection } from "../common/held-focus.ts";

export interface CommandMenuControls {
  readonly commandMenuOpen: () => boolean;
  readonly openCommandMenu: () => boolean;
  readonly closeCommandMenu: (restore?: boolean) => void;
}

export interface CommandMenuMount extends CommandMenuControls {
  readonly dispose: () => void;
}

export interface CommandMenuPorts {
  readonly actions: Pick<ActionRegistry, "invoke" | "list">;
  readonly exports: Pick<ExportRegistry, "exporters">;
  readonly document: Pick<DocumentReader, "onChange" | "onReplaced">;
  readonly selection: HeldFocusSelection;
  readonly screen: {
    readonly askingFromLauncher: <T>(read: () => T) => T;
    readonly launcherShown: () => boolean;
  };
  readonly exportActionName: (action: string) => string | undefined;
  readonly exportActionReason: (action: string) => string;
  readonly runExportAction: (action: string) => void;
  readonly fileMenuOpen: () => boolean;
  readonly refreshFileMenu: () => void;
}
