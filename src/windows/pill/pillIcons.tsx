import type { CSSProperties, ReactNode } from "react";

/**
 * Solid icons to sit beside Lucide's filled play and pause. Lucide draws these as thin outlines,
 * which look weaker than their neighbours at 10 px and lose their shape when simply filled.
 */
function solid(name: string, children: ReactNode) {
  const Icon = ({ style }: { style?: CSSProperties }) => (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth={2.4}
      style={style}
    >
      {children}
    </svg>
  );
  Icon.displayName = name;
  return Icon;
}

export const PencilSolid = solid(
  "PencilSolid",
  <g fill="currentColor" strokeWidth={1.6}>
    <path d="M13.33 6.68 3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497L17.32 10.67z" />
    <path d="M15.87 4.14 17.188 2.825a2.82 2.82 0 0 1 3.986 3.987L19.86 8.13z" />
  </g>,
);

export const CupSolid = solid(
  "CupSolid",
  <>
    <path fill="currentColor" d="M3.5 9.5h13V17a4 4 0 0 1-4 4h-5a4 4 0 0 1-4-4z" />
    <path d="M17 10h1a3.3 3.3 0 0 1 0 6.6h-1M7.5 2.2v2.6M12.5 2.2v2.6" />
  </>,
);

export const SkipSolid = solid(
  "SkipSolid",
  <>
    <path fill="currentColor" d="M5 4.5v15l11-7.5z" />
    <path strokeWidth={3} d="M20.5 4.5v15" />
  </>,
);

export const CrossSolid = solid("CrossSolid", <path strokeWidth={2.5} d="m5.5 5.5 13 13M18.5 5.5l-13 13" />);
