import { LEAVE_SCRIPT_COMMAND } from "./actions.ts";
import { mountCollaborationDialog } from "./dialog.ts";
import type { LeaveDialogPorts } from "./ports.ts";

export function mountLeaveDialog(ports: LeaveDialogPorts) {
  const dialog = mountCollaborationDialog("leave-script-modal", `
    <section class="modal-panel" role="dialog" aria-modal="true" aria-labelledby="leave-script-title">
      <div class="modal-header"><h2 id="leave-script-title">${LEAVE_SCRIPT_COMMAND.label}</h2></div>
      <p class="modal-hint">${ports.owner
        ? "The script will stay shared. This computer will give up its owner controls and remove its local shared copy. You can save a separate project first."
        : "Leaving disconnects this device and removes its shared copy. You can save a separate project first."}</p>
      <div aria-live="polite">
        <p class="modal-hint" id="leave-script-warning" hidden>Some of your work may only be on this device. Save a copy first to keep it.</p>
      </div>
      <p class="modal-hint" role="status"></p>
      <div class="modal-footer">
        <button type="button" class="btn" data-dialog-cancel>Cancel</button>
        <div class="modal-footer-actions">
          <button type="button" class="btn" data-save-copy>Save a copy first…</button>
          <button type="button" class="btn btn-danger" data-leave-script>Leave shared script</button>
        </div>
      </div>
    </section>`);
  const cancel = dialog.part("[data-dialog-cancel]") as HTMLButtonElement;
  const save = dialog.part("[data-save-copy]") as HTMLButtonElement;
  const leave = dialog.part("[data-leave-script]") as HTMLButtonElement;
  const status = dialog.part("[role=status]");
  const panel = dialog.part('[role="dialog"]');
  const warning = dialog.part("#leave-script-warning");
  const setBusy = (busy: boolean) => { cancel.disabled = save.disabled = leave.disabled = busy; };

  function syncWarning(serverSaved: boolean) {
    if (warning.hidden === serverSaved) return;
    warning.hidden = serverSaved;
    if (serverSaved) panel.removeAttribute("aria-describedby");
    else panel.setAttribute("aria-describedby", warning.id);
  }

  syncWarning(ports.collaboration.snapshot().relay.serverSaved);
  const unsubscribe = ports.collaboration.onChange(snapshot => syncWarning(snapshot.relay.serverSaved));
  dialog.signal.addEventListener("abort", unsubscribe, { once: true });

  async function finish(saveFirst: boolean) {
    setBusy(true);
    panel.focus();
    try {
      if (saveFirst) {
        status.textContent = "Saving your copy…";
        if (!await ports.saveCopy()) {
          status.textContent = "Could not save a copy. Try again or leave without saving one.";
          return;
        }
      }
      status.textContent = "Leaving shared script…";
      const outcome = await ports.leave();
      if (outcome === true) dialog.dispose();
      else status.textContent = outcome === "cancelled" ? "" : "Could not leave the shared script. Try again.";
    } catch {
      status.textContent = "Could not complete the request. Try again.";
    } finally {
      setBusy(false);
      if (!dialog.signal.aborted) (saveFirst ? save : leave).focus();
    }
  }

  cancel.onclick = dialog.dispose;
  save.onclick = () => { void finish(true); };
  leave.onclick = () => { void finish(false); };
  cancel.focus();
  return { signal: dialog.signal, dispose: dialog.dispose };
}
