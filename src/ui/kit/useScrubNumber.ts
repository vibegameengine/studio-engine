import { useCallback, useEffect, useRef } from 'react';

export interface UseScrubNumberOptions {
  value: number;
  min?: number;
  max?: number;
  step?: number;
  pixelsPerStep?: number;
  onChange: (next: number) => void;
}

function clampValue(value: number, min?: number, max?: number): number {
  let result = value;
  if (typeof min === 'number') result = Math.max(min, result);
  if (typeof max === 'number') result = Math.min(max, result);
  return result;
}

function roundToStep(value: number, step: number): number {
  const decimals = Math.max(0, Math.ceil(-Math.log10(step)));
  const snapped = Math.round(value / step) * step;
  return Number(snapped.toFixed(Math.min(6, decimals)));
}

export function useScrubNumber({
  value,
  min,
  max,
  step = 0.01,
  pixelsPerStep = 4,
  onChange,
}: UseScrubNumberOptions) {
  const dragRef = useRef<{ startX: number; startValue: number } | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    const handlePointerMove = (event: PointerEvent) => {
      if (!dragRef.current) return;
      const dx = event.clientX - dragRef.current.startX;
      const factor = event.shiftKey ? 0.2 : 1;
      const steps = Math.round(dx / Math.max(1, pixelsPerStep));
      const raw = dragRef.current.startValue + steps * step * factor;
      onChangeRef.current(roundToStep(clampValue(raw, min, max), step));
    };

    const handlePointerUp = () => {
      if (!dragRef.current) return;
      dragRef.current = null;
      document.body.style.cursor = '';
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
    };
  }, [max, min, pixelsPerStep, step]);

  return useCallback(
    (event: React.PointerEvent<HTMLElement>) => {
      if (event.button !== 0) return;
      event.preventDefault();
      dragRef.current = { startX: event.clientX, startValue: value };
      document.body.style.cursor = 'ew-resize';
    },
    [value],
  );
}
