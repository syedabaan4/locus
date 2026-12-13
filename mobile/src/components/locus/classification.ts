import type { Classification } from "@/types";

export const CLASSIFICATIONS: Classification[] = ["focused", "neutral", "distracting"];

export const CLASSIFICATION_LABEL: Record<Classification, string> = {
  focused: "Focused",
  neutral: "Neutral",
  distracting: "Distracting",
};

export const CLASSIFICATION_DOT: Record<Classification, string> = {
  focused: "bg-focus",
  neutral: "bg-muted-foreground/60",
  distracting: "bg-distract",
};
