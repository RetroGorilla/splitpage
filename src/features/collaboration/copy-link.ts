import type { SharedPopoverPorts } from "./ports.ts";

export async function copySharedLink(ports: SharedPopoverPorts, disposed: () => boolean): Promise<string | null> {
  const role = ports.membership()?.role;
  const editor = role === "guest";
  let stopped: "missing" | "withdrawn" | undefined;
  async function readLink(): Promise<string> {
    if (!editor && ports.collaboration.snapshot().relay.connected) await ports.manage("check-link");
    const link = editor ? await ports.inviteLink() : ports.membership()?.link;
    const { active, refusal } = ports.collaboration.snapshot();
    if (disposed() || !active || refusal || ports.membership()?.role !== role) stopped = "withdrawn";
    else if (!link) stopped = "missing";
    if (stopped || !link) throw new Error("There is no link to copy.");
    return link;
  }
  try { await ports.copy(readLink()); }
  catch (error) {
    if (!stopped) throw error;
    return editor && stopped === "missing"
      ? "The link isn’t available yet. Ask the owner to open the Shared menu, then try again." : null;
  }
  return "Link copied.";
}