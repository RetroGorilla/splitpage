export interface RecordKey {
  readonly owner: unknown;
  readonly name: string;
}

export interface ConfirmedRecord<B> {
  generation: number;
  baseline: B | null;
}

export interface ConfirmedRecords<B> {
  readonly find: (key: RecordKey) => ConfirmedRecord<B> | null;
  readonly ensure: (key: RecordKey) => ConfirmedRecord<B>;
  readonly releaseLeft: (current: RecordKey, saving: (key: RecordKey) => boolean) => void;
}

export function createConfirmedRecords<B>(neverConfirmed: number): ConfirmedRecords<B> {
  // why: an object owner is a handle or a home record, and nobody can ask about one that nothing else holds
  const byObject = new WeakMap<object, Map<string, ConfirmedRecord<B>>>();
  const byText = new Map<unknown, Map<string, ConfirmedRecord<B>>>();

  function objectOf(owner: unknown): object | null {
    return typeof owner === "object" && owner !== null ? owner : null;
  }

  function find(key: RecordKey): ConfirmedRecord<B> | null {
    const object = objectOf(key.owner);
    return (object ? byObject.get(object) : byText.get(key.owner))?.get(key.name) ?? null;
  }

  function ensure(key: RecordKey): ConfirmedRecord<B> {
    const object = objectOf(key.owner);
    let byName = object ? byObject.get(object) : byText.get(key.owner);
    if (!byName) {
      byName = new Map();
      if (object) byObject.set(object, byName);
      else byText.set(key.owner, byName);
    }
    let record = byName.get(key.name);
    if (!record) {
      record = { generation: neverConfirmed, baseline: null };
      byName.set(key.name, record);
    }
    return record;
  }

  // why: a desktop file's owner is new text at every open, so the script copy of a file that was left is let go here
  function releaseLeft(current: RecordKey, saving: (key: RecordKey) => boolean): void {
    for (const [owner, byName] of byText) {
      if (owner === current.owner) continue;
      for (const [name, record] of byName) if (!saving({ owner, name })) record.baseline = null;
    }
  }

  return Object.freeze({ find, ensure, releaseLeft });
}
