import type { ReactNode } from 'react';

export interface ActionButtonProps {
  label: string;
  icon?: ReactNode;
  variant?: 'primary' | 'secondary' | 'ghost';
  disabled?: boolean;
  fullWidth?: boolean;
  onClick: () => void;
}

export function ActionButton({
  label,
  icon,
  variant = 'secondary',
  disabled = false,
  fullWidth = false,
  onClick,
}: ActionButtonProps) {
  const variantCls =
    variant === 'primary'
      ? 'bg-[#f58220] text-[#14161b] hover:bg-[#ff9438] font-semibold border-transparent'
      : variant === 'ghost'
        ? 'bg-transparent text-[#b8c0cc] hover:bg-white/8 hover:text-white border-transparent'
        : 'bg-[#232732] text-[#e6e8ec] hover:bg-[#2c3140] border-white/10';

  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={`inline-flex items-center justify-center gap-1.5 rounded-md border px-2.5 py-1.5 text-[11px] transition-colors cursor-pointer disabled:opacity-40 disabled:pointer-events-none ${variantCls} ${
        fullWidth ? 'w-full' : ''
      }`}
    >
      {icon}
      <span>{label}</span>
    </button>
  );
}

export interface PresetStripProps {
  items: readonly { id: string; label: string; active?: boolean }[];
  onSelect: (id: string) => void;
}

export function PresetStrip({ items, onSelect }: PresetStripProps) {
  return (
    <div className="flex flex-wrap gap-1">
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          onClick={() => onSelect(item.id)}
          className={`rounded border px-2 py-1 text-[10px] font-medium transition-colors cursor-pointer ${
            item.active
              ? 'border-[#f58220] bg-[#f58220]/18 text-[#ffb066]'
              : 'border-white/10 bg-[#14171e] text-[#b4bccb] hover:border-white/25 hover:text-white'
          }`}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}

export interface TextControlProps {
  label: string;
  value: string;
  placeholder?: string;
  actionLabel?: string;
  onChange: (value: string) => void;
  onSubmit?: () => void;
}

export function TextControl({
  label,
  value,
  placeholder,
  actionLabel,
  onChange,
  onSubmit,
}: TextControlProps) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-[11px] text-[#aeb6c4]">{label}</span>
      <div className="flex items-center gap-1.5">
        <input
          type="text"
          value={value}
          placeholder={placeholder}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') onSubmit?.();
          }}
          className="flex-1 min-w-0 rounded-md border border-white/12 bg-[#13161c] px-2 py-1 text-[11px] text-[#e6e8ec] outline-none focus:border-[#f58220]"
        />
        {actionLabel && onSubmit && (
          <ActionButton label={actionLabel} variant="secondary" onClick={onSubmit} />
        )}
      </div>
    </div>
  );
}

export interface ReadoutRowProps {
  label: string;
  value: string;
}

export function ReadoutRow({ label, value }: ReadoutRowProps) {
  return (
    <div className="flex items-center justify-between gap-2 text-[11px]">
      <span className="text-[#8a93a3] truncate">{label}</span>
      <span className="font-mono text-[10px] text-[#d4dae4] tabular-nums">{value}</span>
    </div>
  );
}
