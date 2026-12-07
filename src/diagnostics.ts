import { extractClassCandidates, type ClassCandidate } from "./extractor.js";
import type { CandidateValidator } from "./tailwind-context.js";

export interface ValidationIssue extends ClassCandidate {
  code: "unknown-tailwind-class";
  message: string;
}

export function validateText(text: string, validator: CandidateValidator): ValidationIssue[] {
  return extractClassCandidates(text)
    .filter((candidate) => !validator.isValid(candidate.value))
    .map((candidate) => ({
      ...candidate,
      code: "unknown-tailwind-class",
      message: `Unknown Tailwind CSS class "${candidate.value}".`
    }));
}
