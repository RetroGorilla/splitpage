const MIXED = "aZ09_-";

function sized(length: number): string {
  return MIXED.repeat(length).slice(0, length);
}

export const PRESENT_TOKEN = sized(43);
export const SHORT_TOKEN = sized(22);
export const SCRIPT_TOKENS = [PRESENT_TOKEN, SHORT_TOKEN] as const;
export const NOT_SCRIPT_TOKENS: readonly string[] = [
  "", ...[1, 16, 21, 23, 32, 42, 44, 65].map(sized),
  ...SCRIPT_TOKENS.flatMap(token => ["+", "/", "=", ".", "~"].map(character => token.slice(0, -1) + character)),
  ...SCRIPT_TOKENS.flatMap(token => [token + "\n", "\n" + token.slice(1)])
];
