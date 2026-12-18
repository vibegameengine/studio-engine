export interface ToggleControlProps {
  label: string;
  checked: boolean;
  disabled?: boolean;
  testId?: string;
  onChange: (checked: boolean) => void;
}

export function ToggleControl({
  label,
  checked,
  disabled = false,
  testId,
  onChange,
}: ToggleControlProps) {
  return (
    <label
      className={`flex items-center justify-between gap-2 text-[11px] select-none ${
        disabled ? 'opacity-45 pointer-events-none' : 'cursor-pointer'
      }`}
      data-testid={testId}
    >
      <span className="text-[#aeb6c4] truncate">{label}</span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full border transition-colors cursor-pointer ${
          checked
            ? 'border-[#f58220] bg-[#f58220]'
            : 'border-white/15 bg-[#262a33]'
        }`}
      >
        <span
          className={`inline-block h-3 w-3 rounded-full bg-white shadow-sm transition-transform ${
            checked ? 'translate-x-3.5' : 'translate-x-0.5'
          }`}
        />
      </button>
    </label>
  );
}
