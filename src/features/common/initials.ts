export function initials(name: string): string {
  const words = String(name || "").trim().split(/\s+/).filter(Boolean);
  if (!words.length) return "?";
  const first = Array.from(words[0] as string)[0] || "";
  const last = words.length > 1 ? (Array.from(words[words.length - 1] as string)[0] || "") : "";
  return (first + last).toUpperCase();
}
