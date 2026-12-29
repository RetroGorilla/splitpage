const GROUPS = Object.freeze([
  { id: "scene", label: "By beat" },
  { id: "location", label: "By location" },
  { id: "prop", label: "By prop" }
] as const);

type SheetGroup = typeof GROUPS[number]["id"];

export interface SheetGrouping {
  readonly current: () => SheetGroup;
  readonly choose: (id: string | null) => boolean;
  readonly buttonsHtml: () => string;
}

export function createSheetGrouping(): SheetGrouping {
  let group: SheetGroup = "scene";
  return {
    current: () => group,
    choose: id => {
      const next = GROUPS.find(g => g.id === id);
      if (!next || next.id === group) return false;
      group = next.id;
      return true;
    },
    buttonsHtml: () => '<div class="broll-seg" role="group" aria-label="Group shots">' +
      GROUPS.map(g => '<button type="button" class="broll-sheet-group" data-group-by="' + g.id + '" aria-pressed="' +
        (g.id === group) + '">' + g.label + '</button>').join("") +
      '</div>'
  };
}
