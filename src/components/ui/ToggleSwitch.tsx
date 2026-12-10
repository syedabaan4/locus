interface ToggleSwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  disabled?: boolean;
}

export function ToggleSwitch({
  checked,
  onChange,
  label,
  disabled = false,
}: ToggleSwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      style={{
        transition:
          "background-color 170ms ease, border-color 170ms ease, transform 150ms var(--ease-out)",
      }}
      className={`btn-press relative inline-flex h-6 w-[42px] shrink-0 items-center rounded-full border p-[2px] cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
        checked
          ? "bg-[var(--color-status-focus)] border-[#6ee7b7]/50"
          : "bg-white/[0.1] border-[var(--color-border-control)] hover:bg-white/[0.14]"
      }`}
    >
      <span
        aria-hidden="true"
        style={{
          transform: checked ? "translateX(18px)" : "translateX(0px)",
          transition: "transform 180ms var(--ease-out)",
        }}
        className="pointer-events-none block h-[18px] w-[18px] rounded-full bg-white shadow-[0_1px_3px_rgba(0,0,0,0.45)]"
      />
    </button>
  );
}
