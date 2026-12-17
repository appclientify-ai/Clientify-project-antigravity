import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown } from 'lucide-react';

export interface LitigationDropdownOption {
  label: string;
  description?: string;
  icon?: string;
  tone?: 'default' | 'indigo' | 'emerald' | 'purple' | 'amber' | 'rose';
  onSelect: () => void;
}

export interface LitigationActionDropdownProps {
  label: string;
  subLabel?: string;
  variant?: 'danger' | 'indigo' | 'emerald' | 'purple' | 'amber';
  title?: string;
  options: LitigationDropdownOption[];
}

const TRIGGER_VARIANTS: Record<NonNullable<LitigationActionDropdownProps['variant']>, string> = {
  danger:
    'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-200/80 dark:border-rose-800/70 hover:bg-rose-100 dark:hover:bg-rose-900/50',
  indigo:
    'bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800 hover:bg-indigo-100 dark:hover:bg-indigo-900/50',
  emerald:
    'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800 hover:bg-emerald-100 dark:hover:bg-emerald-900/50',
  purple:
    'bg-purple-50 dark:bg-purple-950/40 text-purple-700 dark:text-purple-300 border-purple-200 dark:border-purple-800 hover:bg-purple-100 dark:hover:bg-purple-900/50',
  amber:
    'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800 hover:bg-amber-100 dark:hover:bg-amber-900/50',
};

const OPTION_TONES: Record<NonNullable<LitigationDropdownOption['tone']>, string> = {
  default: 'text-slate-700 dark:text-slate-200 hover:bg-slate-100/80 dark:hover:bg-slate-800/70',
  indigo: 'text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/50',
  emerald: 'text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/50',
  purple: 'text-purple-700 dark:text-purple-300 hover:bg-purple-50 dark:hover:bg-purple-950/50',
  amber: 'text-amber-700 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/50',
  rose: 'text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/50',
};

/**
 * Portal-anchored compact stage/action dropdown used in Demand & Sustain rows
 * so multiple follow-up actions stay organized cleanly without instant auto-close on click
 * and without clipping inside horizontally scrolled tables.
 */
export const LitigationActionDropdown: React.FC<LitigationActionDropdownProps> = ({
  label,
  subLabel,
  variant = 'danger',
  title,
  options,
}) => {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number }>({ top: 0, left: 0 });

  const updateMenuPosition = () => {
    const el = triggerRef.current;
    if (!el || typeof window === 'undefined') return;
    const rect = el.getBoundingClientRect();
    const menuWidth = 248;
    const estimatedHeight = Math.min(320, options.length * 50 + 16);
    const spaceBelow = window.innerHeight - rect.bottom;
    const top =
      spaceBelow >= estimatedHeight || spaceBelow >= rect.top
        ? Math.min(window.innerHeight - estimatedHeight - 8, rect.bottom + 6)
        : Math.max(8, rect.top - estimatedHeight - 6);
    const left = Math.max(8, Math.min(window.innerWidth - menuWidth - 8, rect.left + rect.width / 2 - menuWidth / 2));
    setCoords({ top, left });
  };

  useEffect(() => {
    if (!isOpen) return;
    updateMenuPosition();

    const handleOutside = (e: MouseEvent) => {
      const t = e.target as Node | null;
      if (triggerRef.current?.contains(t) || menuRef.current?.contains(t)) return;
      setIsOpen(false);
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsOpen(false);
    };
    const handleReposition = () => setIsOpen(false);

    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleKey);
    window.addEventListener('resize', handleReposition);
    window.addEventListener('scroll', handleReposition, true);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleKey);
      window.removeEventListener('resize', handleReposition);
      window.removeEventListener('scroll', handleReposition, true);
    };
  }, [isOpen, options.length]);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        title={title || 'Click to choose stage action'}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        onClick={e => {
          e.stopPropagation();
          if (!isOpen) updateMenuPosition();
          setIsOpen(prev => !prev);
        }}
        className={`inline-flex flex-col items-center px-2.5 py-1 rounded-lg border text-[11px] font-bold tracking-tight transition-all cursor-pointer active:scale-95 shadow-2xs ${TRIGGER_VARIANTS[variant]}`}
      >
        <span className="inline-flex items-center gap-1 whitespace-nowrap">
          <span>{label}</span>
          <ChevronDown
            size={12}
            strokeWidth={2.5}
            className={`transition-transform duration-150 ${isOpen ? 'rotate-180' : ''}`}
          />
        </span>
        {subLabel && (
          <span className="text-[9px] font-semibold opacity-85 max-w-[155px] truncate leading-tight">
            {subLabel}
          </span>
        )}
      </button>

      {isOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            style={{ top: coords.top, left: coords.left, width: 248 }}
            onClick={e => e.stopPropagation()}
            className="fixed z-[999990] rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-2xl p-1.5 space-y-0.5 animate-in fade-in zoom-in-95 duration-100"
          >
            {options.map((opt, idx) => (
              <button
                key={`${opt.label}-${idx}`}
                type="button"
                role="menuitem"
                onClick={() => {
                  setIsOpen(false);
                  opt.onSelect();
                }}
                className={`w-full flex items-start gap-2.5 px-2.5 py-2 rounded-lg text-left transition-colors cursor-pointer ${OPTION_TONES[opt.tone || 'default']}`}
              >
                {opt.icon && <span className="text-sm leading-none pt-0.5 shrink-0">{opt.icon}</span>}
                <span className="min-w-0 flex-1">
                  <span className="block text-xs font-bold leading-snug">{opt.label}</span>
                  {opt.description && (
                    <span className="block text-[10px] text-slate-400 dark:text-slate-500 font-medium leading-tight mt-0.5">
                      {opt.description}
                    </span>
                  )}
                </span>
              </button>
            ))}
          </div>,
          document.body
        )}
    </>
  );
};

export default LitigationActionDropdown;
