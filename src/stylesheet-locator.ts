/** Reads the workspace without depending on the VS Code API, for tests. */
export interface StylesheetSource {
  /** Paths of every candidate CSS file in the folder. */
  list(folder: string): Promise<string[]>;
  read(file: string): Promise<string>;
}

const tailwindImport = /@import\s+["']tailwindcss(?:\/[^"']*)?["']/;
const tailwindDirective = /@(?:theme|utility)\b/;

/**
 * Picks the main Tailwind stylesheet of a folder: the first file that imports
 * `tailwindcss`, otherwise the first that declares `@theme` or `@utility`.
 * Shallower paths are tried first so the result does not depend on the order
 * the file system lists them in.
 */
export async function pickStylesheet(
  files: readonly string[],
  read: (file: string) => Promise<string>
): Promise<string | undefined> {
  let fallback: string | undefined;
  for (const file of [...files].sort(byDepthThenName)) {
    let contents: string;
    try {
      contents = await read(file);
    } catch {
      continue; // Deleted or unreadable since it was listed.
    }
    if (tailwindImport.test(contents)) return file;
    if (!fallback && tailwindDirective.test(contents)) fallback = file;
  }
  return fallback;
}

/**
 * Remembers the stylesheet found in each folder, including that there is
 * none, until {@link refresh} (a CSS file changed) or {@link clear} (the
 * settings changed) is called.
 */
export class StylesheetLocator {
  private readonly found = new Map<string, Promise<string | undefined>>();

  constructor(private readonly source: StylesheetSource) {}

  locate(folder: string): Promise<string | undefined> {
    let result = this.found.get(folder);
    if (!result) {
      result = this.source.list(folder).then((files) => pickStylesheet(files, (file) => this.source.read(file)));
      this.found.set(folder, result);
      // A failed search is not cached: the next request tries again.
      result.catch(() => {
        if (this.found.get(folder) === result) this.found.delete(folder);
      });
    }
    return result;
  }

  /**
   * Searches a folder again after a CSS file in it changed, and returns
   * whether the stylesheet found differs. A folder not searched yet is left
   * to be searched when needed.
   */
  async refresh(folder: string): Promise<boolean> {
    const previous = this.found.get(folder);
    if (!previous) return false;
    this.found.delete(folder);
    const [before, after] = await Promise.all([
      previous.catch(() => undefined),
      this.locate(folder).catch(() => undefined)
    ]);
    return before !== after;
  }

  clear(): void {
    this.found.clear();
  }
}

function byDepthThenName(a: string, b: string): number {
  return depth(a) - depth(b) || (a < b ? -1 : a > b ? 1 : 0);
}

function depth(path: string): number {
  return path.split(/[\\/]/).length;
}
