export interface SegmentedOption<T extends string> {
  id: T;
  label: string;
  disabled?: boolean;
  badge?: string;
}

export interface SegmentedControlProps<T extends string> {
  options: readonly SegmentedOption<T>[];
  value: T;
  size?: 'xs' | 'sm';
  onChange: (next: T) => void;
}

export function SegmentedControl<T extends string>({
  options,
  value,
  size = 'xs',
  onChange,
}: SegmentedControlProps<T>) {
  const pad = size === 'sm' ? 'px-2.5 py-1 text-xs' : 'px-2 py-1 text-[11px]';

  return (
    <div className="inline-flex items-center gap-0.5 rounded-md border border-white/12 bg-[#12151b] p-0.5">
      {options.map((option) => {
        const active = option.id === value;
        return (
          <button
            key={option.id}
            type="button"
            disabled={option.disabled}
            onClick={() => onChange(option.id)}
            className={`${pad} rounded font-medium transition-colors whitespace-nowrap cursor-pointer disabled:opacity-40 disabled:pointer-events-none ${
              active
                ? 'bg-[#f58220] text-[#14161b] font-semibold'
                : 'text-[#9aa3b2] hover:text-white hover:bg-white/6'
            }`}
          >
            <span>{option.label}</span>
            {option.badge && (
              <span className="ml-1 text-[9px] opacity-75">{option.badge}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}
