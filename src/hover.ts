import type { ClassAttribute } from "./extractor.js";
import { isMarkerClass, type CandidateCssResolver } from "./tailwind-context.js";

/**
 * Builds one CSS listing for every distinct class in the attribute, in source
 * order: the same CSS a hover over each single class shows.
 */
export function renderAttributeCss(
  attribute: ClassAttribute,
  resolver: CandidateCssResolver
): string | undefined {
  const classes = [...new Set(attribute.candidates.map((candidate) => candidate.value))];
  if (classes.length === 0) return undefined;

  const styles = resolver.toCss(classes);
  return classes
    .map((value, index) => {
      const css = styles[index];
      if (css) return css;
      const reason = isMarkerClass(value)
        ? "marker class for group and peer variants, no CSS of its own"
        : "unknown Tailwind CSS class";
      return `/* ${value}: ${reason} */`;
    })
    .join("\n\n");
}
