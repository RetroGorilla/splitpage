export function fakeFade(target: Element, still: () => boolean = () => true) {
  let end: () => void = () => {};
  const finished = new Promise<void>(resolve => { end = resolve; });
  Object.defineProperty(target, "getAnimations", { configurable: true, value: () => still() ? [{ finished }] : [] });
  return {
    async end(): Promise<void> {
      end();
      await new Promise<void>(resolve => { setImmediate(resolve); });
    }
  };
}
