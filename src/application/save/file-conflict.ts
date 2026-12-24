export type FileConflictKind = "project" | "import" | "picked";

export interface FileConflict {
  readonly fileName: string;
  readonly current: { readonly lastModified: number; readonly name?: string } | null;
  readonly kind: FileConflictKind;
}

export interface FileConflicts {
  readonly current: () => FileConflict | null;
  readonly show: (conflict: FileConflict) => void;
  readonly close: () => void;
  readonly onChange: (listener: () => void) => () => void;
  readonly stop: () => void;
}

export const FILE_CHANGED = "The file changed on disk since it was opened";

export function previousNotSaved(fileName: string): string {
  return "The previous script was not saved to " + fileName + ", because that file changed on disk.";
}

export function previousStillSaving(fileName: string): string {
  return "The previous script was not saved to " + fileName + ", because another tab is still saving a file with that name.";
}

export const COPY_NEVER_BEGUN = "The copy you asked for was not saved, because another script or version was opened while it waited for the last save.";

export function replacedBeforeSaved(fileName: string): string {
  return "Nothing was saved to " + fileName + ", because another script or version was opened before the file was written.";
}

export function createFileConflicts(): FileConflicts {
  const listeners = new Set<() => void>();
  let open: FileConflict | null = null;

  function announce(): void {
    Array.from(listeners).forEach(function (listener) { listener(); });
  }

  return Object.freeze({
    current: function () { return open; },
    show: function (conflict: FileConflict) {
      open = Object.freeze({ fileName: conflict.fileName, current: conflict.current, kind: conflict.kind });
      announce();
    },
    close: function () {
      open = null;
      announce();
    },
    onChange: function (listener: () => void) {
      listeners.add(listener);
      return function () { listeners.delete(listener); };
    },
    stop: function () {
      listeners.clear();
      open = null;
    }
  });
}
