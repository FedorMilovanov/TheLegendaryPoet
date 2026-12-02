// A DOM branch can be hidden by chrome and modal ownership simultaneously.
// Capture its author state only on the first acquire; restore it only after
// the last owner releases. Keep each owner's unchanged set stable.
type Snapshot = { owners: number; inert: boolean; ariaHidden: string | null };
const snapshots = new WeakMap<HTMLElement, Snapshot>();

export function createIsolationScope() {
  const held = new Set<HTMLElement>();
  function acquire(element: HTMLElement) {
    if (!held.has(element)) {
      held.add(element);
      const existing = snapshots.get(element);
      if (existing) existing.owners++;
      else snapshots.set(element, { owners: 1, inert: element.inert, ariaHidden: element.getAttribute('aria-hidden') });
    }
    if (!element.inert) element.inert = true;
    if (element.getAttribute('aria-hidden') !== 'true') element.setAttribute('aria-hidden', 'true');
  }
  function release(element: HTMLElement) {
    if (!held.delete(element)) return;
    const snapshot = snapshots.get(element)!;
    if (--snapshot.owners > 0) return;
    snapshots.delete(element);
    if (element.inert !== snapshot.inert) element.inert = snapshot.inert;
    if (element.getAttribute('aria-hidden') === snapshot.ariaHidden) return;
    if (snapshot.ariaHidden === null) element.removeAttribute('aria-hidden');
    else element.setAttribute('aria-hidden', snapshot.ariaHidden);
  }
  return {
    sync(elements: Iterable<HTMLElement>) {
      const desired = new Set(elements);
      for (const element of desired) acquire(element);
      for (const element of held) if (!desired.has(element)) release(element);
    },
    clear() { for (const element of held) release(element); },
  };
}
