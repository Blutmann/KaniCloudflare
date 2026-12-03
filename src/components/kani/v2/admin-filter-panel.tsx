import type { ReactNode } from "react";
import { CalendarDays } from "lucide-react";
import { cn } from "@/lib/utils";

export interface AdminFilterDateTriggerProps {
  id: string;
  value: string;
  displayText: string;
  min?: string;
  max?: string;
  disabled?: boolean;
  isRange?: boolean;
  onChange: (nextDate: string) => void;
}

export function AdminFilterDateTrigger({
  id,
  value,
  displayText,
  min,
  max,
  disabled,
  isRange = false,
  onChange,
}: AdminFilterDateTriggerProps) {
  return (
    <div
      className={cn(
        "v2-admin-date-trigger",
        isRange && "is-range",
        disabled && "is-disabled",
      )}
      data-date-mode={isRange ? "range" : "single"}
    >
      <span className="v2-admin-date-trigger-text" title={displayText}>
        {displayText}
      </span>
      <CalendarDays size={14} className="v2-admin-date-trigger-icon" aria-hidden="true" />
      <input
        id={id}
        type="date"
        className="v2-admin-date-trigger-native"
        min={min}
        max={max}
        value={value}
        disabled={disabled}
        onClick={(event) => {
          try {
            (event.currentTarget as HTMLInputElement & { showPicker?: () => void }).showPicker?.();
          } catch {
            // Fallback al selector nativo del navegador
          }
        }}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  );
}

export interface AdminFilterLabelProps {
  htmlFor?: string;
  children: ReactNode;
  className?: string;
}

export function AdminFilterLabel({
  htmlFor,
  children,
  className,
}: AdminFilterLabelProps) {
  return (
    <label htmlFor={htmlFor} className={cn("v2-admin-filter-label", className)}>
      {children}
    </label>
  );
}

export interface AdminFilterControlProps {
  children: ReactNode;
  className?: string;
}

export function AdminFilterControl({
  children,
  className,
}: AdminFilterControlProps) {
  return (
    <div className={cn("v2-admin-filter-control", className)}>
      {children}
    </div>
  );
}

export interface AdminFilterCellProps {
  label?: string;
  htmlFor?: string;
  children?: ReactNode;
  className?: string;
  empty?: boolean;
}

export function AdminFilterCell({
  label,
  htmlFor,
  children,
  className,
  empty,
}: AdminFilterCellProps) {
  if (empty || (!label && !children)) {
    return (
      <div
        className={cn("v2-admin-filter-cell v2-admin-filter-cell-empty", className)}
        aria-hidden="true"
      />
    );
  }

  return (
    <div className={cn("v2-admin-filter-cell", className)}>
      {label && (
        <AdminFilterLabel htmlFor={htmlFor}>
          {label}
        </AdminFilterLabel>
      )}
      <AdminFilterControl>
        {children}
      </AdminFilterControl>
    </div>
  );
}

export interface AdminFilterPanelProps {
  ariaLabel: string;
  children: ReactNode;
  className?: string;
  footer?: ReactNode;
  mobileQuickBar?: ReactNode;
  mobileQuickBarClassName?: string;
  mobileExpanded?: boolean;
}

export function AdminFilterPanel({
  ariaLabel,
  children,
  className,
  footer,
  mobileQuickBar,
  mobileQuickBarClassName,
  mobileExpanded = true,
}: AdminFilterPanelProps) {
  return (
    <section
      className={cn(
        "v2-admin-filter-panel v2-admin-filter-card",
        mobileQuickBar && !mobileExpanded && "is-mobile-collapsed",
        className,
      )}
      aria-label={ariaLabel}
    >
      {mobileQuickBar ? (
        <div className={cn("v2-admin-filter-quickbar", mobileQuickBarClassName)}>
          {mobileQuickBar}
        </div>
      ) : null}
      <div
        className={cn(
          "v2-admin-filter-collapsible",
          mobileQuickBar && !mobileExpanded && "is-collapsed",
        )}
      >
        <div className="v2-admin-filter-grid v2-filters-grid">
          {children}
        </div>
        {footer}
      </div>
    </section>
  );
}
