interface FocusGlyphProps {
  className?: string;
}

/** Minimalist solid monochrome focus/tomato timer glyph matching the reference HUD. */
export function FocusGlyph({ className = "w-3.5 h-3.5" }: FocusGlyphProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      className={className}
    >
      {/* Tiny curved stem & calyx */}
      <path d="M12.6 2.3a1 1 0 0 1 .9 1.1c-.1.7-.3 1.4-.6 2a6.4 6.4 0 0 1 2.4-.2 1 1 0 0 1 .1 1.9c-1.1.2-2.2.1-3.4-.2-1.2.3-2.3.4-3.4.2a1 1 0 0 1 .1-1.9 6.4 6.4 0 0 1 2.4.2 5.4 5.4 0 0 1 .5-2.3 1 1 0 0 1 1-.8Z" />
      {/* Plump rounded tomato/timer body */}
      <path d="M12 6.8c4.9 0 8.6 3.2 8.6 7.8 0 4.4-3.3 7.4-8.6 7.4S3.4 19 3.4 14.6c0-4.6 3.7-7.8 8.6-7.8Z" />
    </svg>
  );
}
