import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

/** A small filled switch between two or three views or modes. */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: ReadonlyArray<readonly [value: T, label: string]>;
  onChange: (next: T) => void;
  label: string;
}) {
  return (
    <ToggleGroup
      type="single"
      size="sm"
      spacing={0.5}
      value={value}
      onValueChange={(v) => v && onChange(v as T)}
      aria-label={label}
      className="h-7 shrink-0 bg-muted p-0.5"
    >
      {options.map(([v, text]) => (
        <ToggleGroupItem
          key={v}
          value={v}
          className="h-6 px-2.5 text-xs text-muted-foreground hover:bg-transparent hover:text-foreground data-[state=on]:bg-foreground/10 data-[state=on]:text-foreground"
        >
          {text}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}
