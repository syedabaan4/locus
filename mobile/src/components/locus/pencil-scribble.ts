import { createLucideIcon } from "lucide-react-native";

/** Lucide has no scribbling pencil, so this is drawn in its style. The desktop pill uses the plain pencil: at its 10 px the scribble is lost. */
export const PencilScribble = createLucideIcon("pencil-scribble", [
  ["path", { d: "M21.4 5.4a2.3 2.3 0 0 0-3.3-3.3L8.3 11.9a2 2 0 0 0-.5.8l-1 3.4a.4.4 0 0 0 .5.5l3.4-1a2 2 0 0 0 .8-.5Z", key: "pencil" }],
  ["path", { d: "M2.5 21.5c2.5-2.8 5.2-2.6 7-.8s4.6 2 6.6 0 3.9-1.7 5.4-.2", key: "scribble" }],
]);
