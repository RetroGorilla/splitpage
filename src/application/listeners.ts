export function addListener<T>(list: T[], listener: T): () => void {
  list.push(listener);
  return () => {
    const at = list.indexOf(listener);
    if (at !== -1) list.splice(at, 1);
  };
}
