// Listeners of one object, by event name. A listener that throws is logged and
// does not stop the others.

export class EventHub<E extends { [K in keyof E]: (...args: never[]) => void }> {
  readonly #sets = new Map<keyof E, Set<unknown>>();

  /** Returns a function that removes the listener again. */
  on<K extends keyof E>(event: K, listener: E[K]): () => void {
    let set = this.#sets.get(event);
    if (set === undefined) this.#sets.set(event, (set = new Set()));
    set.add(listener);
    return () => void set.delete(listener);
  }

  /** Whether anyone listens: building a payload can cost more than it is worth. */
  has(event: keyof E): boolean {
    return (this.#sets.get(event)?.size ?? 0) > 0;
  }

  emit<K extends keyof E>(event: K, ...args: Parameters<E[K]>): void {
    for (const fn of [...(this.#sets.get(event) ?? [])] as Array<(...a: Parameters<E[K]>) => void>) {
      try {
        fn(...args);
      } catch (e) {
        console.error(`sociogram: ${String(event)} listener threw`, e);
      }
    }
  }

  clear(): void {
    this.#sets.clear();
  }
}
