import type { createViewLifetime } from "../common/view-lifetime.ts";

export function createAddDraft(switching: () => boolean) {
  let draft: { docId: string | null; form: HTMLFormElement | null } | null = null;
  const clear = (): void => { draft = null; };
  return {
    clear,
    form: () => draft?.form,
    adding: () => draft !== null,
    settle(docId: string | null): void {
      if (!draft || draft.docId === docId) return;
      if (switching()) draft.docId = docId;
      else clear();
    },
    attach(root: HTMLElement): void {
      if (!draft) return;
      const form = root.querySelector<HTMLFormElement>("[data-add-form]");
      if (draft.form && form) form.replaceWith(draft.form);
      else draft.form = form;
    },
    listen(life: ReturnType<typeof createViewLifetime>, root: HTMLElement, docId: string | null, render: () => void,
      add: (form: HTMLFormElement) => boolean, cancelled?: () => void): void {
      life.listen(root, "click", event => {
        const act = (event.target as Element).closest<HTMLElement>("[data-add]")?.dataset["add"];
        if (act === "start") {
          draft = { docId, form: null };
          render();
          root.ownerDocument.querySelector<HTMLElement>(".tag-sheet [data-add-first]")?.focus();
        } else if (act === "cancel") {
          clear();
          cancelled?.();
          render();
        }
      });
      life.listen(root, "submit", event => {
        const form = event.target as unknown as HTMLFormElement;
        if (!form.matches("[data-add-form]")) return;
        event.preventDefault();
        if (!add(form)) return;
        clear();
        render();
      });
    }
  };
}
