import { readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { __unstable__loadDesignSystem } from "tailwindcss";
import type { ClassEngine } from "./class-sheet.js";
import { annotateCss, type ThemeLookup } from "./css-annotate.js";
import { createStylesheetLoader, loadModule, type BundledStylesheets } from "./tailwind-loader.js";
import {
  arbitraryValue,
  declarationsFromCss,
  declarationsSignature,
  displayValue,
  joinCandidate,
  parseDeclarations,
  splitCandidate,
  stripPropertyRules,
  type Declaration
} from "./css-declarations.js";

export interface CandidateValidator {
  isValid(candidate: string): boolean;
}

export interface CandidateCssResolver extends CandidateValidator {
  /** Generated CSS for each candidate, or null when it produces none. */
  toCss(candidates: string[]): (string | null)[];
}

/** Classes that replace the edited one; empty means remove it. */
export type RewriteResult = { classes: string[] } | { error: string };

type TailwindDesignSystem = Awaited<ReturnType<typeof __unstable__loadDesignSystem>>;

const rootFontSize = 16;

// Marker classes affect descendant variants but intentionally emit no CSS,
// so candidatesToCss cannot recognize them.
const markerClass = /^(?:group|peer)(?:\/[A-Za-z0-9_-]+)?$/;

export function isMarkerClass(candidate: string): boolean {
  return markerClass.test(candidate);
}

export class TailwindContext implements CandidateCssResolver, ClassEngine {
  private signatureIndex?: Map<string, string[]>;
  private classList?: string[];
  private variantList?: string[];
  private readonly lookup: ThemeLookup;

  private constructor(
    private readonly designSystem: TailwindDesignSystem,
    /** Files it was loaded from: the stylesheet, the stylesheets it imports, plugins and configs. */
    readonly dependencies: ReadonlySet<string>
  ) {
    this.lookup = (name) =>
      name.startsWith("--") ? designSystem.theme.get([name as `--${string}`]) : null;
  }

  /**
   * Loads the design system of a stylesheet. Each file it is loaded from is
   * added to `dependencies` as soon as it has been read.
   */
  static async create(
    stylesheet: string,
    bundled?: BundledStylesheets,
    dependencies = new Set<string>()
  ): Promise<TailwindContext> {
    dependencies.add(stylesheet);
    const record = <T extends { path: string }>(loaded: T): T => {
      dependencies.add(loaded.path);
      return loaded;
    };
    const loadStylesheet = createStylesheetLoader(bundled);
    const css = await readFile(stylesheet, "utf8");
    const designSystem = await __unstable__loadDesignSystem(css, {
      base: dirname(stylesheet),
      loadStylesheet: async (id, base) => record(await loadStylesheet(id, base)),
      loadModule: async (id, base) => record(await loadModule(id, base))
    });
    return new TailwindContext(designSystem, dependencies);
  }

  isValid(candidate: string): boolean {
    if (isMarkerClass(candidate)) return true;
    return this.designSystem.candidatesToCss([candidate])[0] !== null;
  }

  /** Every class Tailwind can list (without variants), for completion. */
  classNames(): string[] {
    this.classList ??= this.designSystem.getClassList().map(([name]) => name);
    return this.classList;
  }

  /** Variant names such as `hover`, `md`, `group-hover`, for completion. */
  variantNames(): string[] {
    this.variantList ??= [
      ...new Set(
        this.designSystem.getVariants().flatMap((variant) => [
          ...(variant.isArbitrary ? [] : [variant.name]),
          ...variant.values.map((value: string) => `${variant.name}${variant.hasDash ? "-" : ""}${value}`)
        ])
      )
    ];
    return this.variantList;
  }

  isMarker(candidate: string): boolean {
    return isMarkerClass(candidate);
  }

  signatureOfClasses(classes: string[]): string {
    return this.signature(this.declarationsOf(classes));
  }

  signatureOfDeclarations(declarations: Declaration[]): string {
    return this.signature(declarations);
  }

  toCss(candidates: string[]): (string | null)[] {
    return this.designSystem
      .candidatesToCss(candidates)
      .map((css) => (css === null ? null : annotateCss(stripPropertyRules(css), this.lookup, rootFontSize)));
  }

  /** The class's declarations with theme values resolved, for editing. */
  editableDeclarations(candidate: string): Declaration[] {
    return this.declarationsOf([candidate]).map(({ property, value }) => ({
      property,
      value: displayValue(value, this.lookup)
    }));
  }

  /**
   * Finds the Tailwind class that generates the given declarations, keeping
   * the variants and important marker of the original class.
   */
  rewriteClass(original: string, declarationsText: string): RewriteResult {
    const parsed = parseDeclarations(declarationsText);
    if ("error" in parsed) return parsed;
    const wanted = parsed.declarations;
    if (wanted.length === 0) return { classes: [] };

    const signature = this.signature(wanted);
    if (signature === this.signature(this.declarationsOf([original]))) {
      return { classes: [original] };
    }

    const parts = splitCandidate(original);
    const root = this.rootOf(parts.base);
    const exact = this.bestMatch(signature, root);
    if (exact) return { classes: [joinCandidate({ ...parts, base: exact })] };

    // No single class generates all declarations: build one class per
    // declaration, then let Tailwind collapse and canonicalize them.
    const separate = wanted.map((declaration) =>
      joinCandidate({ ...parts, base: this.classForDeclaration(declaration, root) })
    );
    if (this.designSystem.candidatesToCss(separate).some((css) => css === null)) {
      return { error: "Tailwind cannot generate a class for these declarations" };
    }

    const canonical = this.designSystem.canonicalizeCandidates(separate, {
      rem: rootFontSize,
      collapse: true
    });
    const verified = this.signature(this.declarationsOf(canonical)) === signature;
    return { classes: verified ? canonical : separate };
  }

  private classForDeclaration(declaration: Declaration, root: string | undefined): string {
    const signature = this.signature([declaration]);
    const exact = this.bestMatch(signature, root);
    if (exact) return exact;
    if (root) {
      const candidate = `${root}-[${arbitraryValue(declaration.value)}]`;
      if (this.signature(this.declarationsOf([candidate])) === signature) return candidate;
    }
    return `[${declaration.property}:${arbitraryValue(declaration.value)}]`;
  }

  /** Prefers a class of the same utility (p-4 → p-6, not px/py), then the shortest. */
  private bestMatch(signature: string, root: string | undefined): string | undefined {
    const matches = this.index().get(signature);
    if (!matches?.length) return undefined;
    return [...matches].sort(
      (a, b) =>
        Number(this.rootOf(b) === root) - Number(this.rootOf(a) === root) ||
        a.length - b.length ||
        a.localeCompare(b)
    )[0];
  }

  private declarationsOf(candidates: string[]): Declaration[] {
    return this.designSystem
      .candidatesToCss(candidates)
      .flatMap((css) => (css === null ? [] : declarationsFromCss(css)));
  }

  private signature(declarations: Declaration[]): string {
    return declarationsSignature(declarations, this.lookup, rootFontSize);
  }

  private rootOf(base: string): string | undefined {
    const parsed = this.designSystem.parseCandidate(base);
    const candidate = parsed.find((entry) => entry.kind === "functional") ?? parsed[0];
    return candidate && "root" in candidate ? candidate.root : undefined;
  }

  /** Signature of every class Tailwind can list → class names. Built once. */
  private index(): Map<string, string[]> {
    if (this.signatureIndex) return this.signatureIndex;
    const classes = this.classNames();
    const styles = this.designSystem.candidatesToCss(classes);
    const index = new Map<string, string[]>();
    classes.forEach((name, position) => {
      const css = styles[position];
      if (!css) return;
      const declarations = declarationsFromCss(css);
      if (declarations.length === 0) return;
      const key = this.signature(declarations);
      const entry = index.get(key);
      if (entry) entry.push(name);
      else index.set(key, [name]);
    });
    this.signatureIndex = index;
    return index;
  }

  /** Builds the class index ahead of time so the first edit is instant. */
  warmUp(): void {
    this.index();
  }
}
