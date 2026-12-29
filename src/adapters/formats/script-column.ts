export function scriptColumn(header: readonly string[], label: "visual" | "audio",
  alias: (cell: string, index: number) => boolean): number {
  const exact = header.findIndex(cell => cell.trim().toLowerCase() === label);
  return exact === -1 ? header.findIndex(alias) : exact;
}
