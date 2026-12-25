export interface WriterRoutePorts {
  readonly format: (button: Element) => void;
}

interface WriterRoutesMount {
  readonly window: Window;
  readonly bar: Element;
  readonly ports: WriterRoutePorts;
}

export interface WriterRoutes {
  readonly dispose: () => void;
}

export function mountWriterRoutes(mount: WriterRoutesMount): WriterRoutes {
  const ports = mount.ports;
  const realm = mount.window as Window & typeof globalThis;
  let open = true;

  function onBarClick(e: Event): void {
    const target = e.target;
    const fmt = target instanceof realm.Element ? target.closest(".wr-fmt") : null;
    if (fmt) ports.format(fmt);
  }

  mount.bar.addEventListener("click", onBarClick);

  return {
    dispose(): void {
      if (!open) return;
      open = false;
      mount.bar.removeEventListener("click", onBarClick);
    }
  };
}
