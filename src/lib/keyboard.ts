/** True when keyboard focus is inside a text-entry control. */
export function isTypingTarget(el: Element | null = document.activeElement): boolean {
  if (!(el instanceof HTMLElement)) return false;
  return (
    el.tagName === "INPUT" ||
    el.tagName === "TEXTAREA" ||
    el.tagName === "SELECT" ||
    el.isContentEditable ||
    el.getAttribute("role") === "combobox"
  );
}
