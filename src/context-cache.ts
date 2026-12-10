interface Entry<T> {
  context: Promise<T>;
  /** Files read so far: all of them once the context has loaded. */
  dependencies: Set<string>;
}

/**
 * Loaded contexts by stylesheet path. A context is kept until a file it was
 * loaded from changes, also while it is still loading; a stylesheet that
 * failed to load is tried again on the next request.
 */
export class ContextCache<T> {
  private readonly entries = new Map<string, Entry<T>>();
  /** A load failed since the last change: the next change may fix it. */
  private failed = false;

  /** @param load adds each file it reads to `dependencies` as soon as it has read it. */
  constructor(private readonly load: (stylesheet: string, dependencies: Set<string>) => Promise<T>) {}

  get(stylesheet: string): Promise<T> {
    const existing = this.entries.get(stylesheet);
    if (existing) return existing.context;
    const dependencies = new Set<string>();
    const entry: Entry<T> = { context: this.load(stylesheet, dependencies), dependencies };
    this.entries.set(stylesheet, entry);
    entry.context.catch(() => {
      if (this.entries.get(stylesheet) === entry) this.entries.delete(stylesheet);
      this.failed = true;
    });
    return entry.context;
  }

  /**
   * Forgets the contexts that read any of the changed files. A context still
   * loading is kept when it has not read them yet: it will read them as they
   * are now. Returns whether documents should be checked again: a context was
   * forgotten, or a load failed since the last change.
   */
  invalidate(changed: readonly string[]): boolean {
    let invalidated = this.failed;
    this.failed = false;
    for (const [stylesheet, { dependencies }] of this.entries) {
      if (!changed.some((file) => dependencies.has(file))) continue;
      this.entries.delete(stylesheet);
      invalidated = true;
    }
    return invalidated;
  }

  clear(): void {
    this.entries.clear();
    this.failed = false;
  }
}
