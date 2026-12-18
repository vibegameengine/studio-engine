import { useScrubNumber } from './useScrubNumber';

export interface SliderControlProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  precision?: number;
  defaultValue?: number;
  disabled?: boolean;
  testId?: string;
  onChange: (value: number) => void;
}

function formatNumber(value: number, step: number, precision?: number): string {
  const digits = precision ?? Math.min(3, Math.max(0, Math.ceil(-Math.log10(Math.max(step, 1e-4)))));
  return Number.isFinite(value) ? value.toFixed(digits) : '0';
}

export function SliderControl({
  label,
  value,
  min,
  max,
  step = 0.01,
  unit,
  precision,
  defaultValue,
  disabled = false,
  testId,
  onChange,
}: SliderControlProps) {
  const onScrubPointerDown = useScrubNumber({ value, min, max, step, onChange });
  const display = `${formatNumber(value, step, precision)}${unit ?? ''}`;

  return (
    <div className={`flex flex-col gap-1 ${disabled ? 'opacity-45 pointer-events-none' : ''}`} data-testid={testId}>
      <div className="flex items-center justify-between gap-2 text-[11px]">
        <span
          className="text-[#aeb6c4] truncate select-none cursor-ew-resize"
          onPointerDown={onScrubPointerDown}
          onDoubleClick={() => {
            if (typeof defaultValue === 'number') onChange(defaultValue);
          }}
          title={typeof defaultValue === 'number' ? 'Drag to scrub · Double-click to reset' : 'Drag to scrub'}
        >
          {label}
        </span>
        <span
          className="font-mono text-[10px] text-[#e6e8ec] tabular-nums select-none cursor-ew-resize shrink-0"
          onPointerDown={onScrubPointerDown}
          onDoubleClick={() => {
            if (typeof defaultValue === 'number') onChange(defaultValue);
          }}
        >
          {display}
        </span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(Number(event.target.value))}
        className="studio-slider w-full"
      />
    </div>
  );
}
