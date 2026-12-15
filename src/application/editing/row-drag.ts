export interface RowDrag {
  readonly dragging: () => string | null;
  readonly draggingIds: () => readonly string[];
  readonly start: (rowId: string, rowIds?: readonly string[]) => void;
  readonly end: () => void;
  readonly onEnd: (listener: () => void) => () => void;
}

export function createRowDrag(): RowDrag {
  let rowId: string | null = null;
  let rowIds: readonly string[] = [];
  const ended: (() => void)[] = [];
  return {
    dragging: () => rowId,
    draggingIds: () => rowIds,
    start(id: string, ids?: readonly string[]): void {
      rowId = id;
      rowIds = ids && ids.length ? ids.slice() : [id];
    },
    end(): void {
      rowId = null;
      rowIds = [];
      for (const listener of ended.slice()) listener();
    },
    onEnd(listener: () => void): () => void {
      ended.push(listener);
      return () => {
        const at = ended.indexOf(listener);
        if (at !== -1) ended.splice(at, 1);
      };
    }
  };
}
