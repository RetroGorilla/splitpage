export function installHighlightStubs(): () => void {
  const globals = [window, globalThis].flatMap((target) =>
    ["CSS", "Highlight"].map((name) => ({ target, name, descriptor: Object.getOwnPropertyDescriptor(target, name) })));
  const css = { highlights: new Map() };
  class Highlight extends Set {}
  for (const target of [window, globalThis]) {
    Object.defineProperty(target, "CSS", { configurable: true, writable: true, value: css });
    Object.defineProperty(target, "Highlight", { configurable: true, writable: true, value: Highlight });
  }
  return () => {
    for (const { target, name, descriptor } of globals) {
      if (descriptor) Object.defineProperty(target, name, descriptor);
      else Reflect.deleteProperty(target, name);
    }
  };
}
