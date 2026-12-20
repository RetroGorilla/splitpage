function emptyClosed(event: Event): void {
  const box = event.currentTarget as HTMLElement;
  if (box.hidden) box.replaceChildren();
}

export function closeOnDemand(box: HTMLElement): void {
  box.hidden = true;
  // why: a focused control stays until focus leaves it, so Tab and the blur that follows still start from it.
  if (box.contains(box.ownerDocument.activeElement)) box.addEventListener("focusout", emptyClosed, { once: true });
  else box.replaceChildren();
}
