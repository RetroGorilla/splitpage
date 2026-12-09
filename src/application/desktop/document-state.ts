export interface DesktopDocumentState {
  readonly title: string;
  readonly dirty: boolean;
  readonly pristine: boolean;
  readonly docId: string | null;
  readonly fileId?: string | null;
  readonly openRequestId?: number;
}

export interface DesktopDocumentFacts {
  readonly running: () => boolean;
  readonly document: () => { readonly title?: string; readonly docId?: string | null } | null;
  readonly restoring: () => boolean;
  readonly unsaved: () => boolean;
  readonly pristine: () => boolean;
  readonly fileId: () => string | null;
}

export interface DesktopDocumentStatePorts {
  readonly facts: DesktopDocumentFacts;
  readonly publish: (state: DesktopDocumentState) => void;
}

export interface DesktopDocumentListeners {
  readonly session: () => void;
  readonly location: () => void;
  readonly save: (change: string) => void;
}

export interface DesktopDocumentStateOwner {
  readonly notify: () => void;
  readonly settled: () => void;
  readonly awaitHanded: (intent: string | undefined, requestId?: number) => void;
  readonly listeners: () => DesktopDocumentListeners;
  readonly dispose: () => void;
}

export function createDesktopDocumentState(ports: DesktopDocumentStatePorts): DesktopDocumentStateOwner {
  const facts = ports.facts;
  let awaitingHandedDocument = false;
  let reportedWhileWaiting = false;
  let openRequestId: number | undefined;
  let lastDesktopDocumentState = "";

  function current(): DesktopDocumentState | null {
    if (!facts.running()) return null;
    const doc = facts.document();
    if (!doc) return null;
    const restoring = facts.restoring();
    const dirty = facts.unsaved() || restoring;
    if (awaitingHandedDocument && !dirty && !reportedWhileWaiting) return null;
    return {
      title: doc.title || "Untitled Script",
      dirty,
      pristine: facts.pristine() && !restoring,
      docId: doc.docId || null,
      ...(awaitingHandedDocument ? {} : { fileId: facts.fileId() }),
      ...(openRequestId === undefined ? {} : { openRequestId })
    };
  }

  function notify(): void {
    const state = current();
    if (!state) return;
    reportedWhileWaiting = awaitingHandedDocument;
    lastDesktopDocumentState = JSON.stringify(state);
    ports.publish(state);
  }

  function changed(): void {
    const state = current();
    if (state && JSON.stringify(state) !== lastDesktopDocumentState) notify();
  }

  return {
    notify,
    settled: () => {
      if (!awaitingHandedDocument) return;
      awaitingHandedDocument = false;
      notify();
    },
    awaitHanded: (intent, requestId) => {
      awaitingHandedDocument = intent === "open-file";
      openRequestId = requestId;
    },
    listeners: () => ({
      session: changed,
      location: changed,
      save: (change) => {
        if (change === "change") notify();
        else changed();
      }
    }),
    dispose: () => {
      awaitingHandedDocument = false;
      reportedWhileWaiting = false;
      openRequestId = undefined;
      lastDesktopDocumentState = "";
    }
  };
}
