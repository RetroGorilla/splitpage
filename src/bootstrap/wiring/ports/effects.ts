import { beginBusy, endBusy, withBusyBar } from "../../../features/notices/busy.ts";
import type { BusyNotices, NoticePort } from "../../../application/effects/ports.ts";
import type { EffectPorts } from "../../../application/effects/ports.ts";
import { copyShareText, setMenuItemLabel, setMenuItemReason, showActionToast, showLateToast, showToast } from "../effects-owner.ts";

export const notices: EffectPorts<Element>["notices"] & { readonly busy: BusyNotices } = { show: showToast, showAction: showActionToast, busy: { begin: beginBusy, end: endBusy, withBar: withBusyBar } };

export const lateNotices: Pick<NoticePort, "show"> = { show: showLateToast };

export const menuItems: EffectPorts<Element>["menuItems"] = { setLabel: setMenuItemLabel, setReason: setMenuItemReason };

export const clipboard: EffectPorts<Element>["clipboard"] = { copyText: copyShareText };
