import { useState, type ReactNode } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';

export interface ControlSectionProps {
  title: string;
  badge?: string;
  defaultOpen?: boolean;
  open?: boolean;
  onOpenChange?: (next: boolean) => void;
  actions?: ReactNode;
  children: ReactNode;
}

export function ControlSection({
  title,
  badge,
  defaultOpen = true,
  open: controlledOpen,
  onOpenChange,
  actions,
  children,
}: ControlSectionProps) {
  const [internalOpen, setInternalOpen] = useState(defaultOpen);
  const isOpen = controlledOpen ?? internalOpen;

  const toggle = () => {
    const next = !isOpen;
    if (controlledOpen === undefined) setInternalOpen(next);
    onOpenChange?.(next);
  };

  return (
    <section className="rounded-lg border border-white/10 bg-[#1a1d24]/90 overflow-hidden">
      <div className="flex items-center justify-between gap-2 px-3 py-2 bg-white/[0.02]">
        <button
          type="button"
          onClick={toggle}
          className="flex flex-1 items-center gap-1.5 text-left text-[11px] font-semibold uppercase tracking-wider text-[#d4dae4] hover:text-white cursor-pointer"
        >
          {isOpen ? (
            <ChevronDown className="w-3.5 h-3.5 text-[#8a93a3] shrink-0" />
          ) : (
            <ChevronRight className="w-3.5 h-3.5 text-[#8a93a3] shrink-0" />
          )}
          <span className="truncate">{title}</span>
          {badge && (
            <span className="ml-1 rounded bg-white/8 px-1.5 py-0.5 text-[10px] font-mono font-normal normal-case text-[#9aa3b2]">
              {badge}
            </span>
          )}
        </button>
        {actions && <div className="flex items-center gap-1 shrink-0">{actions}</div>}
      </div>
      {isOpen && (
        <div className="flex flex-col gap-2.5 border-t border-white/8 px-3 py-2.5">
          {children}
        </div>
      )}
    </section>
  );
}
