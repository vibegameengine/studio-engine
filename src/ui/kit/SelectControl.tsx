export interface SelectOption<T extends string | number = string> {
  label: string;
  value: T;
}

export interface SelectControlProps<T extends string | number = string> {
  label: string;
  value: T;
  options: readonly SelectOption<T>[];
  disabled?: boolean;
  testId?: string;
  onChange: (value: T) => void;
}

export function SelectControl<T extends string | number = string>({
  label,
  value,
  options,
  disabled = false,
  testId,
  onChange,
}: SelectControlProps<T>) {
  const stringValue = String(value);

  return (
    <label
      className={`flex items-center justify-between gap-2 text-[11px] ${
        disabled ? 'opacity-45 pointer-events-none' : ''
      }`}
      data-testid={testId}
    >
      <span className="text-[#aeb6c4] truncate shrink-0">{label}</span>
      <select
        value={stringValue}
        disabled={disabled}
        onChange={(event) => {
          const matched = options.find((opt) => String(opt.value) === event.target.value);
          if (matched) onChange(matched.value);
        }}
        className="max-w-[164px] rounded-md border border-white/12 bg-[#13161c] px-2 py-1 text-[11px] text-[#e6e8ec] outline-none focus:border-[#f58220] cursor-pointer"
      >
        {options.map((opt) => (
          <option key={String(opt.value)} value={String(opt.value)} className="bg-[#13161c] text-[#e6e8ec]">
            {opt.label}
          </option>
        ))}
      </select>
    </label>
  );
}
