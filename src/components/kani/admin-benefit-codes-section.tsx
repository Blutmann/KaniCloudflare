import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  AlertTriangle,
  ArrowUpDown,
  Ban,
  Calendar,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  Edit2,
  FileSpreadsheet,
  FileText,
  Gift,
  HelpCircle,
  History,
  Info,
  Loader2,
  Pause,
  Plus,
  Power,
  RefreshCw,
  Search,
  Sparkles,
  Tag,
  Trash2,
  UserCheck,
  Users,
  XCircle,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
  KaniModalClose,
} from '@/components/ui/dialog';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { AdminFilterCell, AdminFilterPanel } from '@/components/kani/v2/admin-filter-panel';
import { ExcelExportButton } from '@/components/kani/v2/excel-export-button';
import { supabase } from '@/integrations/supabase/client';
import { useAdminStaff } from '@/lib/kani-admin-context';
import { mayManageDiscounts } from '@/lib/kani-permissions';
import {
  BENEFIT_TYPE_DEFINITIONS,
  BENEFIT_USAGE_MODE_DEFINITIONS,
  BENEFIT_VALIDITY_TYPE_DEFINITIONS,
  DEFAULT_LIMITED_USE_MAX_USES,
  calculateValidityDates,
  computeBenefitCodeStatus,
  formatBenefitCodeValidityLabel,
  formatBuenosAiresDate,
  formatBuenosAiresDateTime,
  generateContextualBenefitCodeSuggestions,
  getBuenosAiresTodayDateString,
  type BenefitBatchCount,
  type BenefitCodeItem,
  type BenefitCodeStatus,
  type BenefitCodeType,
  type BenefitDurationUnit,
  type BenefitUsageMode,
  type BenefitValidityType,
} from '@/lib/kani-benefit-codes';
import {
  adminCreateBenefitCodeFn,
  adminCreateBenefitCodesBatchFn,
  adminDeleteBenefitCodeFn,
  adminDisableBenefitCodeFn,
  staffListBenefitCodesReadOnlyFn,
  adminListBenefitCodesFn,
  adminToggleBenefitCodeStatusFn,
  adminUpdateBenefitCodeValidityFn,
} from '@/lib/kani-benefit-codes.functions';
import { downloadBenefitCodesXlsx } from '@/lib/kani-benefit-codes-xlsx';
import { money, formatServiceName } from '@/lib/kani-model';
import '@/components/kani/v2/discount-card.css';

export type BenefitCodeSortOption = 'RECENT' | 'OLDEST' | 'CODE_ASC' | 'CODE_DESC' | 'MOST_USED';

function getBenefitHeadline(type: BenefitCodeType): string {
  switch (type) {
    case 'PERCENT_10':
      return '10% de descuento';
    case 'PERCENT_50':
      return '50% de descuento';
    case 'FREE_SERVICE':
      return 'Servicio gratuito';
    case 'NO_DEPOSIT':
      return 'Reserva sin seña';
    default:
      return BENEFIT_TYPE_DEFINITIONS[type]?.label ?? type;
  }
}

function getStatusDisplay(status: BenefitCodeStatus): {
  badgeLabel: string;
  badgeClass: string;
  fullDescription: string;
} {
  switch (status) {
    case 'ACTIVE':
      return {
        badgeLabel: 'Habilitado',
        badgeClass: 'is-active',
        fullDescription: 'Activo y disponible para reservas',
      };
    case 'SCHEDULED':
      return {
        badgeLabel: 'Programado',
        badgeClass: 'is-scheduled',
        fullDescription: 'Programado para habilitarse en su fecha de inicio',
      };
    case 'DISABLED':
      return {
        badgeLabel: 'Deshabilitado',
        badgeClass: 'is-inactive',
        fullDescription: 'Inactivo · Desactivado manualmente por un administrador',
      };
    case 'EXPIRED':
      return {
        badgeLabel: 'Vencido',
        badgeClass: 'is-expired',
        fullDescription: 'Vencido · Fuera de su período de vigencia',
      };
    case 'CONSUMED':
      return {
        badgeLabel: 'Consumido',
        badgeClass: 'is-consumed',
        fullDescription: 'Consumido · Código de un solo uso ya utilizado',
      };
    case 'DELETED':
      return {
        badgeLabel: 'Eliminado',
        badgeClass: 'is-deleted',
        fullDescription: 'Eliminado · Retirado de uso (conservado para auditoría)',
      };
    default:
      return {
        badgeLabel: 'Inactivo',
        badgeClass: 'is-inactive',
        fullDescription: 'En proceso de checkout',
      };
  }
}

function getCompactValidityText(item: BenefitCodeItem): string {
  return formatBenefitCodeValidityLabel(item);
}

const COMPACT_BENEFIT_OPTIONS: ReadonlyArray<{
  type: BenefitCodeType;
  title: string;
  subtitle: string;
}> = [
  { type: 'PERCENT_10', title: '10% OFF', subtitle: 'Descuento 10%' },
  { type: 'PERCENT_50', title: '50% OFF', subtitle: 'Descuento 50%' },
  { type: 'NO_DEPOSIT', title: 'Sin seña', subtitle: 'Reserva sin seña' },
  { type: 'FREE_SERVICE', title: 'Gratis', subtitle: '100% bonificado' },
];

function formatShortDayMonth(dateStr: string | null): string | null {
  if (!dateStr) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!match) return null;
  return `${match[3]}/${match[2]}`;
}

function formatCompactValidityPill(
  startDateString: string | null,
  endDateString: string | null
): string | null {
  const start = formatShortDayMonth(startDateString);
  const end = formatShortDayMonth(endDateString);
  if (!end) return null;
  if (!start || start === end) return `${end} · 23:59 hs`;
  return `${start} – ${end} · 23:59 hs`;
}

function getRestrictBookingDateHelperText(checked: boolean): string {
  return checked
    ? 'Solo turnos dentro de esta vigencia.'
    : 'Aplica a turnos de cualquier fecha futura.';
}

export function BenefitCodesAdminSection({ hideHeading = false }: { hideHeading?: boolean } = {}) {
  let staffCtx: ReturnType<typeof useAdminStaff> | null = null;
  try {
    staffCtx = useAdminStaff();
  } catch {
    staffCtx = null;
  }
  const canManageCodes = staffCtx?.profile ? mayManageDiscounts(staffCtx.profile) : true;
  const [items, setItems] = useState<BenefitCodeItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<'ALL' | BenefitCodeStatus>('ALL');
  const [sortBy, setSortBy] = useState<BenefitCodeSortOption>('RECENT');
  const [searchTerm, setSearchTerm] = useState('');
  const [expandedCodeIds, setExpandedCodeIds] = useState<Set<string>>(new Set());
  const [openSubSectionMap, setOpenSubSectionMap] = useState<
    Record<string, 'conditions' | 'admin' | 'history' | null>
  >({});

  const toggleSubSection = (codeId: string, section: 'conditions' | 'admin' | 'history') => {
    setOpenSubSectionMap((prev) => ({
      ...prev,
      [codeId]: prev[codeId] === section ? null : section,
    }));
  };

  // Create Modal State
  const [createOpen, setCreateOpen] = useState(false);
  const [selectedType, setSelectedType] = useState<BenefitCodeType>('PERCENT_10');
  const [selectedUsageMode, setSelectedUsageMode] = useState<BenefitUsageMode>('SINGLE_USE');
  const [selectedBatchCount, setSelectedBatchCount] = useState<BenefitBatchCount>(1);
  const [selectedValidityType, setSelectedValidityType] = useState<BenefitValidityType>('NO_EXPIRATION');
  const [createStartDate, setCreateStartDate] = useState(getBuenosAiresTodayDateString());
  const [createEndDate, setCreateEndDate] = useState('');
  const [createDurationValue, setCreateDurationValue] = useState<number>(7);
  const [createDurationUnit, setCreateDurationUnit] = useState<BenefitDurationUnit>('DAYS');
  const [createRestrictToBookingDate, setCreateRestrictToBookingDate] = useState(true);
  const [internalNote, setInternalNote] = useState('');
  const [customCode, setCustomCode] = useState('');
  const [suggestionSeed, setSuggestionSeed] = useState(0);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState('');
  const [createdItem, setCreatedItem] = useState<BenefitCodeItem | null>(null);
  const [createdBatchItems, setCreatedBatchItems] = useState<BenefitCodeItem[]>([]);
  const [copiedAllBatch, setCopiedAllBatch] = useState(false);

  // Edit Validity Modal State (Reusable codes)
  const [codeToEditValidity, setCodeToEditValidity] = useState<BenefitCodeItem | null>(null);
  const [editValidityType, setEditValidityType] = useState<BenefitValidityType>('NO_EXPIRATION');
  const [editStartDate, setEditStartDate] = useState(getBuenosAiresTodayDateString());
  const [editEndDate, setEditEndDate] = useState('');
  const [editDurationValue, setEditDurationValue] = useState<number>(7);
  const [editDurationUnit, setEditDurationUnit] = useState<BenefitDurationUnit>('DAYS');
  const [editRestrictToBookingDate, setEditRestrictToBookingDate] = useState(true);
  const [editingValidity, setEditingValidity] = useState(false);
  const [editValidityError, setEditValidityError] = useState('');

  // Direct Switch Status Toggle State
  const [togglingCodeIds, setTogglingCodeIds] = useState<Set<string>>(new Set());
  const togglingInFlightRef = useRef<Set<string>>(new Set());

  // Delete Modal State (Soft delete)
  const [codeToDelete, setCodeToDelete] = useState<BenefitCodeItem | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');

  // Copy indicator & single-instance bottom toast
  const [copiedCode, setCopiedCode] = useState<string | null>(null);
  const [showSummary, setShowSummary] = useState(false);
  const [exportingExcel, setExportingExcel] = useState(false);
  const [toastState, setToastState] = useState<{
    text: string;
    variant: 'success' | 'error';
  } | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = (text: string, variant: 'success' | 'error' = 'success') => {
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
    }
    setToastState({ text, variant });
    toastTimerRef.current = setTimeout(() => {
      setToastState(null);
      toastTimerRef.current = null;
    }, 2600);
  };

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  const loadCodes = async (options?: { silent?: boolean }) => {
    const isSilent = options?.silent === true;
    if (!isSilent) {
      setLoading(true);
      setError(null);
    }
    try {
      let token: string | undefined;
      try {
        const { data } = await supabase.auth.getSession();
        token = data.session?.access_token;
      } catch {
        // Fallback seguro si se ejecuta en SSR o entorno sin storage
      }
      const res = canManageCodes
        ? await adminListBenefitCodesFn({
            data: { token, includeDeleted: true },
          })
        : await staffListBenefitCodesReadOnlyFn({
            data: { token },
          });
      // Asegurar estados calculados homogéneos
      const processed = (res || []).map((it) => ({
        ...it,
        status: computeBenefitCodeStatus(it),
      }));
      if (isSilent) {
        setItems((prev) => {
          const prevById = new Map(prev.map((p) => [p.id, p]));
          return processed.map((it) =>
            togglingInFlightRef.current.has(it.id) ? (prevById.get(it.id) ?? it) : it
          );
        });
      } else {
        setItems(processed);
      }
    } catch (e) {
      if (!isSilent) {
        const msg = e instanceof Error ? e.message : 'Error al consultar códigos de beneficio.';
        setError(msg);
        setItems([]);
      }
    } finally {
      if (!isSilent) {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    void loadCodes();
  }, []);

  const handleCopy = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedCode(code);
      setTimeout(() => setCopiedCode((prev) => (prev === code ? null : prev)), 2500);
      showToast('Código copiado correctamente', 'success');
    } catch {
      showToast('No se pudo copiar el código', 'error');
    }
  };

  const toggleAccordion = (id: string) => {
    setExpandedCodeIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  // Preview dinámico para la creación
  const createValidityPreview = useMemo(() => {
    return calculateValidityDates({
      validityType: selectedValidityType,
      startDate: createStartDate,
      endDate: createEndDate,
      durationValue: createDurationValue,
      durationUnit: createDurationUnit,
    });
  }, [selectedValidityType, createStartDate, createEndDate, createDurationValue, createDurationUnit]);

  // Preview dinámico para la edición de vigencia
  const editValidityPreview = useMemo(() => {
    return calculateValidityDates({
      validityType: editValidityType,
      startDate: editStartDate,
      endDate: editEndDate,
      durationValue: editDurationValue,
      durationUnit: editDurationUnit,
    });
  }, [editValidityType, editStartDate, editEndDate, editDurationValue, editDurationUnit]);

  const existingCodesList = useMemo(() => items.map((it) => it.code), [items]);

  const codeSuggestions = useMemo(() => {
    void suggestionSeed;
    return generateContextualBenefitCodeSuggestions({
      type: selectedType,
      usageMode: selectedUsageMode,
      existingCodes: existingCodesList,
      count: 2,
    });
  }, [selectedType, selectedUsageMode, existingCodesList, suggestionSeed]);

  const currentSuggestion =
    codeSuggestions[suggestionSeed % Math.max(1, codeSuggestions.length)] || 'KANI-VIP-2026';

  const cycleBatchCount = () => {
    setSelectedBatchCount((prev) => (prev === 1 ? 5 : prev === 5 ? 10 : 1));
  };

  const handleCopyAllBatch = async (codes: string[]) => {
    try {
      await navigator.clipboard.writeText(codes.join('\n'));
      setCopiedAllBatch(true);
      setTimeout(() => setCopiedAllBatch(false), 2500);
      showToast(`${codes.length} códigos copiados correctamente`, 'success');
    } catch {
      showToast('No se pudieron copiar los códigos', 'error');
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreating(true);
    setCreateError('');

    if (!createValidityPreview.isValid) {
      setCreateError(createValidityPreview.error || 'La configuración de vigencia es inválida.');
      setCreating(false);
      return;
    }

    try {
      let token: string | undefined;
      try {
        const { data } = await supabase.auth.getSession();
        token = data.session?.access_token;
      } catch {
        // Fallback
      }

      if (selectedBatchCount > 1) {
        const batchCreated = await adminCreateBenefitCodesBatchFn({
          data: {
            type: selectedType,
            usageMode: selectedUsageMode,
            batchCount: selectedBatchCount,
            maxUses: selectedUsageMode === 'LIMITED_USE' ? DEFAULT_LIMITED_USE_MAX_USES : undefined,
            prefix: customCode.trim() || undefined,
            validityType: selectedValidityType,
            startDate: createStartDate,
            endDate: selectedValidityType === 'DATE_RANGE' ? createEndDate : undefined,
            durationValue: selectedValidityType === 'CUSTOM_DURATION' ? createDurationValue : undefined,
            durationUnit: selectedValidityType === 'CUSTOM_DURATION' ? createDurationUnit : undefined,
            restrictToBookingDate: selectedValidityType === 'NO_EXPIRATION' ? false : createRestrictToBookingDate,
            internalNote: internalNote.trim() || undefined,
            token,
          },
        });
        setCreatedBatchItems(batchCreated || []);
        setCreatedItem(null);
        setCopiedAllBatch(false);
        setInternalNote('');
        setCustomCode('');
        await loadCodes();
      } else {
        const newItem = await adminCreateBenefitCodeFn({
          data: {
            type: selectedType,
            usageMode: selectedUsageMode,
            maxUses: selectedUsageMode === 'LIMITED_USE' ? DEFAULT_LIMITED_USE_MAX_USES : undefined,
            validityType: selectedValidityType,
            startDate: createStartDate,
            endDate: selectedValidityType === 'DATE_RANGE' ? createEndDate : undefined,
            durationValue: selectedValidityType === 'CUSTOM_DURATION' ? createDurationValue : undefined,
            durationUnit: selectedValidityType === 'CUSTOM_DURATION' ? createDurationUnit : undefined,
            restrictToBookingDate: selectedValidityType === 'NO_EXPIRATION' ? false : createRestrictToBookingDate,
            internalNote: internalNote.trim() || undefined,
            code: customCode.trim() || undefined,
            token,
          },
        });
        setCreatedItem(newItem);
        setCreatedBatchItems([]);
        setInternalNote('');
        setCustomCode('');
        setCreateOpen(false);
        await loadCodes();
      }
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : 'No se pudo generar el código.');
    } finally {
      setCreating(false);
    }
  };

  const handleEditValidityOpen = (item: BenefitCodeItem) => {
    setCodeToEditValidity(item);
    const nextValidityType = item.validityType || 'NO_EXPIRATION';
    setEditValidityType(nextValidityType);
    const today = getBuenosAiresTodayDateString();
    setEditStartDate(item.validFrom ? getBuenosAiresTodayDateString(new Date(item.validFrom)) : today);
    setEditEndDate(item.validUntil ? getBuenosAiresTodayDateString(new Date(item.validUntil)) : '');
    setEditDurationValue(item.validityDurationValue || 7);
    setEditDurationUnit(item.validityDurationUnit || 'DAYS');
    const hasFiniteValidity = Boolean(nextValidityType !== 'NO_EXPIRATION' && item.validUntil);
    setEditRestrictToBookingDate(hasFiniteValidity ? Boolean(item.restrictToBookingDate) : true);
    setEditValidityError('');
  };

  const handleEditValiditySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!codeToEditValidity) return;
    setEditingValidity(true);
    setEditValidityError('');

    if (!editValidityPreview.isValid) {
      setEditValidityError(editValidityPreview.error || 'La configuración de vigencia es inválida.');
      setEditingValidity(false);
      return;
    }

    try {
      let token: string | undefined;
      try {
        const { data } = await supabase.auth.getSession();
        token = data.session?.access_token;
      } catch {
        // Fallback
      }
      await adminUpdateBenefitCodeValidityFn({
        data: {
          codeId: codeToEditValidity.id,
          validityType: editValidityType,
          startDate: editStartDate,
          endDate: editValidityType === 'DATE_RANGE' ? editEndDate : undefined,
          durationValue: editValidityType === 'CUSTOM_DURATION' ? editDurationValue : undefined,
          durationUnit: editValidityType === 'CUSTOM_DURATION' ? editDurationUnit : undefined,
          restrictToBookingDate: editValidityType === 'NO_EXPIRATION' ? false : editRestrictToBookingDate,
          token,
        },
      });
      setCodeToEditValidity(null);
      await loadCodes();
    } catch (err) {
      setEditValidityError(err instanceof Error ? err.message : 'Error al actualizar vigencia.');
    } finally {
      setEditingValidity(false);
    }
  };

  const handleSwitchToggle = async (item: BenefitCodeItem, targetActive: boolean) => {
    if (togglingInFlightRef.current.has(item.id)) return;

    if (targetActive && item.validUntil && new Date(item.validUntil).getTime() < Date.now()) {
      showToast('Código vencido. Actualizá su vigencia desde Editar para activarlo.', 'error');
      return;
    }

    togglingInFlightRef.current.add(item.id);
    setTogglingCodeIds((prev) => {
      const next = new Set(prev);
      next.add(item.id);
      return next;
    });
    const previousItem = item;

    // Optimistic sync of switch + badge for the affected item only
    setItems((prev) =>
      prev.map((it) => {
        if (it.id !== item.id) return it;
        const updated: BenefitCodeItem = {
          ...it,
          status: targetActive ? 'ACTIVE' : 'DISABLED',
          disabledAt: targetActive ? null : new Date().toISOString(),
        };
        return { ...updated, status: computeBenefitCodeStatus(updated) };
      })
    );

    try {
      let token: string | undefined;
      try {
        const { data } = await supabase.auth.getSession();
        token = data.session?.access_token;
      } catch {
        // Fallback
      }
      if (!targetActive) {
        await adminDisableBenefitCodeFn({
          data: {
            codeId: item.id,
            token,
          },
        });
      } else {
        await adminToggleBenefitCodeStatusFn({
          data: {
            codeId: item.id,
            active: true,
            token,
          },
        });
      }
      togglingInFlightRef.current.delete(item.id);
      await loadCodes({ silent: true });
    } catch (err) {
      togglingInFlightRef.current.delete(item.id);
      setItems((prev) => prev.map((it) => (it.id === item.id ? previousItem : it)));
      const msg = err instanceof Error ? err.message : 'No se pudo actualizar el estado del código.';
      showToast(msg, 'error');
    } finally {
      togglingInFlightRef.current.delete(item.id);
      setTogglingCodeIds((prev) => {
        if (!prev.has(item.id)) return prev;
        const next = new Set(prev);
        next.delete(item.id);
        return next;
      });
    }
  };

  const openDeleteConfirm = (item: BenefitCodeItem) => {
    setCodeToDelete(item);
    setDeleteError('');
  };

  const handleDeleteConfirm = async () => {
    if (!codeToDelete) return;
    setDeleting(true);
    setDeleteError('');
    try {
      let token: string | undefined;
      try {
        const { data } = await supabase.auth.getSession();
        token = data.session?.access_token;
      } catch {
        // Fallback
      }
      await adminDeleteBenefitCodeFn({
        data: {
          codeId: codeToDelete.id,
          token,
        },
      });
      setCodeToDelete(null);
      await loadCodes();
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : 'Error al eliminar el código.');
    } finally {
      setDeleting(false);
    }
  };

  const statusCounts = useMemo(() => {
    return {
      ALL: items.length,
      ACTIVE: items.filter((i) => i.status === 'ACTIVE').length,
      SCHEDULED: items.filter((i) => i.status === 'SCHEDULED').length,
      DISABLED: items.filter((i) => i.status === 'DISABLED').length,
      EXPIRED: items.filter((i) => i.status === 'EXPIRED').length,
      CONSUMED: items.filter((i) => i.status === 'CONSUMED').length,
      DELETED: items.filter((i) => i.status === 'DELETED').length,
    };
  }, [items]);

  const totalUses = useMemo(
    () => items.reduce((acc, item) => acc + (item.timesUsed ?? item.usages?.length ?? 0), 0),
    [items]
  );

  const filteredAndSortedItems = useMemo(() => {
    // 1. Filtrar por estado y término de búsqueda
    const filtered = items.filter((item) => {
      if (statusFilter !== 'ALL' && item.status !== statusFilter) return false;
      if (!searchTerm.trim()) return true;
      const term = searchTerm.toLowerCase();
      const noteMatch = item.internalNote ? item.internalNote.toLowerCase().includes(term) : false;
      const codeMatch = item.code.toLowerCase().includes(term);
      const clientDirectMatch =
        (item.clientName && item.clientName.toLowerCase().includes(term)) ||
        (item.clientEmail && item.clientEmail.toLowerCase().includes(term)) ||
        (item.clientPhone && item.clientPhone.includes(term));
      const usagesMatch = item.usages?.some((u) =>
        (u.clientName && u.clientName.toLowerCase().includes(term)) ||
        (u.clientEmail && u.clientEmail.toLowerCase().includes(term)) ||
        (u.clientPhone && u.clientPhone.includes(term)) ||
        (u.requestNumber && String(u.requestNumber).includes(term))
      );

      return codeMatch || noteMatch || clientDirectMatch || usagesMatch;
    });

    // 2. Ordenamiento
    return [...filtered].sort((a, b) => {
      switch (sortBy) {
        case 'OLDEST':
          return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
        case 'CODE_ASC':
          return a.code.localeCompare(b.code, undefined, { sensitivity: 'base' });
        case 'CODE_DESC':
          return b.code.localeCompare(a.code, undefined, { sensitivity: 'base' });
        case 'MOST_USED':
          return (b.timesUsed || b.usages?.length || 0) - (a.timesUsed || a.usages?.length || 0);
        case 'RECENT':
        default:
          return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
      }
    });
  }, [items, statusFilter, searchTerm, sortBy]);

  const handleExportExcel = async () => {
    if (exportingExcel || filteredAndSortedItems.length === 0) return;
    setExportingExcel(true);
    try {
      const statusLabel = statusFilter === 'ALL' ? 'Todos' : getStatusDisplay(statusFilter).badgeLabel;
      const filterParts = [`Estado: ${statusLabel}`];
      if (searchTerm.trim()) filterParts.push(`Búsqueda: "${searchTerm.trim()}"`);
      filterParts.push(
        filteredAndSortedItems.length === 1
          ? '1 registro'
          : `${filteredAndSortedItems.length} registros`
      );
      await downloadBenefitCodesXlsx(filteredAndSortedItems, {
        filterSummary: filterParts.join(' · '),
      });
      showToast(
        filteredAndSortedItems.length === 1
          ? '1 código exportado a Excel'
          : `${filteredAndSortedItems.length} códigos exportados a Excel`,
        'success'
      );
    } catch {
      showToast('No se pudo exportar el archivo Excel', 'error');
    } finally {
      setExportingExcel(false);
    }
  };

  const openCreateDialog = () => {
    setCreateOpen(true);
    setCreatedItem(null);
    setCreatedBatchItems([]);
    setCopiedAllBatch(false);
    setCreateError('');
    setSelectedUsageMode('SINGLE_USE');
    setSelectedBatchCount(1);
    setSelectedValidityType('NO_EXPIRATION');
    setCreateStartDate(getBuenosAiresTodayDateString());
    setCreateEndDate('');
    setCreateDurationValue(7);
    setCreateDurationUnit('DAYS');
    setCreateRestrictToBookingDate(true);
    setInternalNote('');
    setCustomCode('');
    setSuggestionSeed((s) => s + 1);
  };

  return (
    <section
      className={`maintenance-section benefit-codes-section w-full p-5 sm:p-6 rounded-[var(--radius-card)] border border-border bg-card ${hideHeading ? 'flex flex-col gap-2.5' : 'space-y-5'}`}
      aria-labelledby={hideHeading ? undefined : 'discounts-title'}
      aria-label={hideHeading ? 'Códigos de descuento y beneficio' : undefined}
    >
      {/* Cabecera opcional (se oculta en /admin-liquid/descuentos por V12.43) */}
      {!hideHeading && (
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-3 border-b border-border">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Tag size={20} className="text-gold shrink-0" />
              <h2 id="discounts-title" className="text-lg font-semibold tracking-tight text-foreground">
                Descuentos y Beneficios
              </h2>
            </div>
            <p className="text-xs sm:text-sm text-muted-foreground">
              Gestión integral de códigos de beneficio para reservas: un solo uso y reutilizables, vigencias configurables y auditoría.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0 kani-dtoolbar-header-actions">
            <Button
              variant="outline"
              size="sm"
              onClick={() => void loadCodes()}
              disabled={loading}
              className="v2-secondary kani-dtoolbar-refresh-btn min-h-[38px] text-xs"
              aria-label="Actualizar códigos"
            >
              <RefreshCw size={14} className={loading ? 'animate-spin shrink-0' : 'shrink-0'} />
              <span className="hidden sm:inline">Actualizar</span>
            </Button>
            {canManageCodes && (
              <Button
                size="sm"
                onClick={openCreateDialog}
                className="action-brand kani-dtoolbar-generate-btn v2-client-add-btn--desktop min-h-[38px] text-xs font-semibold"
              >
                <Plus size={16} className="shrink-0" />
                <span>Generar código</span>
              </Button>
            )}
          </div>
        </div>
      )}

      {/* Manejo de estado de error */}
      {error ? (
        <div className="p-6 rounded-lg border border-destructive/30 bg-destructive/10 text-center space-y-3">
          <div className="flex items-center justify-center gap-2 text-destructive font-medium text-sm">
            <AlertCircle size={20} className="shrink-0" />
            <span>Error al consultar los códigos de beneficio</span>
          </div>
          <p className="text-xs text-muted-foreground max-w-md mx-auto leading-relaxed">
            {error.includes('UNAUTHORIZED_ADMIN_ONLY') || error.includes('AUTH_REQUIRED')
              ? 'No se pudieron consultar los códigos porque la sesión no cuenta con permisos de administrador activos o el token es inválido.'
              : error}
          </p>
          <Button
            variant="outline"
            size="sm"
            onClick={() => void loadCodes()}
            disabled={loading}
            className="mt-2 text-xs v2-secondary"
          >
            <RefreshCw size={14} className={loading ? 'animate-spin mr-1.5' : 'mr-1.5'} />
            Reintentar
          </Button>
        </div>
      ) : (
        <>
          {/* Tarjeta unificada Resumen + Filtros idéntica a Miembros */}
          <section className="v2-panel v2-memberships-unified-card" aria-label="Resumen y filtros de códigos">
            <div className="v2-memberships-summary-card">
              <button
                type="button"
                className="v2-memberships-summary-toggle"
                aria-expanded={showSummary}
                aria-controls="v2-codes-summary-breakdown"
                onClick={() => setShowSummary((prev) => !prev)}
              >
                <span className="v2-memberships-summary-eyebrow">Resumen</span>
                <span className="v2-memberships-summary-meta">
                  <strong className="v2-memberships-summary-highlight">
                    {statusCounts.ACTIVE} {statusCounts.ACTIVE === 1 ? 'activo' : 'activos'} · {totalUses}{' '}
                    {totalUses === 1 ? 'uso' : 'usos'}
                  </strong>
                  <span className="v2-memberships-summary-chevron" aria-hidden="true">
                    {showSummary ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
                  </span>
                </span>
              </button>
              <div
                id="v2-codes-summary-breakdown"
                className={`v2-memberships-summary-breakdown ${showSummary ? 'is-open' : ''}`}
              >
                <div className="v2-memberships-summary-metric">
                  <span>Activos</span>
                  <strong>{statusCounts.ACTIVE}</strong>
                </div>
                <div className="v2-memberships-summary-metric">
                  <span>Desactivados</span>
                  <strong>{statusCounts.DISABLED}</strong>
                </div>
                <div className="v2-memberships-summary-metric">
                  <span>Eliminados</span>
                  <strong>{statusCounts.DELETED}</strong>
                </div>
                <div className="v2-memberships-summary-metric">
                  <span>Usos totales</span>
                  <strong>{totalUses}</strong>
                </div>
              </div>
            </div>

            <div className="v2-memberships-card-divider" aria-hidden="true" />

            <AdminFilterPanel
              ariaLabel="Filtros de códigos de beneficio"
              className="v2-codes-filter-panel v2-memberships-filter-panel--embedded"
              mobileExpanded={false}
            mobileQuickBar={
              <>
                <div className="v2-quickbar-chips" role="group" aria-label="Estados rápidos de códigos">
                  <button
                    type="button"
                    className={`v2-quickbar-chip${statusFilter === 'ALL' ? ' is-active' : ''}`}
                    aria-pressed={statusFilter === 'ALL'}
                    onClick={() => setStatusFilter('ALL')}
                  >
                    Todos
                  </button>
                  <button
                    type="button"
                    className={`v2-quickbar-chip${statusFilter === 'ACTIVE' ? ' is-active' : ''}`}
                    aria-pressed={statusFilter === 'ACTIVE'}
                    onClick={() => setStatusFilter('ACTIVE')}
                  >
                    Activos
                  </button>
                  <button
                    type="button"
                    className={`v2-quickbar-chip${statusFilter === 'DISABLED' ? ' is-active' : ''}`}
                    aria-pressed={statusFilter === 'DISABLED'}
                    onClick={() => setStatusFilter('DISABLED')}
                  >
                    Desactivados
                  </button>
                </div>
                <button
                  type="button"
                  className="v2-filter-toggle-btn v2-memberships-sort-btn"
                  aria-label={`Ordenar por ${sortBy === 'OLDEST' ? 'nuevos' : 'viejos'}`}
                  onClick={() => setSortBy((prev) => (prev === 'OLDEST' ? 'RECENT' : 'OLDEST'))}
                >
                  <ArrowUpDown size={13} aria-hidden="true" />
                  <span>{sortBy === 'OLDEST' ? 'Viejos' : 'Nuevos'}</span>
                </button>
              </>
            }
          >
            <AdminFilterCell
              label="Buscar código o cliente"
              htmlFor="benefit-search"
              className="v2-codes-search-cell v2-codes-desktop-only"
            >
              <div className="relative">
                <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
                <Input
                  id="benefit-search"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder="Buscar por código, cliente o nota…"
                  className="pl-8 text-xs h-10 w-full bg-background"
                />
              </div>
            </AdminFilterCell>

            <AdminFilterCell label="Estado" htmlFor="benefit-status-filter" className="v2-codes-desktop-only">
              <select
                id="benefit-status-filter"
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as 'ALL' | BenefitCodeStatus)}
                className="h-10 w-full px-3 text-xs bg-background border border-input rounded-md text-foreground focus:outline-none focus:ring-1 focus:ring-gold"
              >
                <option value="ALL">Todos ({statusCounts.ALL})</option>
                <option value="ACTIVE">Activos ({statusCounts.ACTIVE})</option>
                <option value="SCHEDULED">Programados ({statusCounts.SCHEDULED})</option>
                <option value="DISABLED">Desactivados ({statusCounts.DISABLED})</option>
                <option value="EXPIRED">Vencidos ({statusCounts.EXPIRED})</option>
                <option value="CONSUMED">Consumidos ({statusCounts.CONSUMED})</option>
                <option value="DELETED">Eliminados ({statusCounts.DELETED})</option>
              </select>
            </AdminFilterCell>

            <AdminFilterCell label="Ordenar por" htmlFor="benefit-sort-order" className="v2-codes-desktop-only">
              <select
                id="benefit-sort-order"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as BenefitCodeSortOption)}
                className="h-10 w-full px-3 text-xs bg-background border border-input rounded-md text-foreground focus:outline-none focus:ring-1 focus:ring-gold"
              >
                <option value="RECENT">Más recientes</option>
                <option value="MOST_USED">Más utilizados</option>
                <option value="CODE_ASC">Nombre A-Z</option>
                <option value="OLDEST">Más antiguos</option>
                <option value="CODE_DESC">Nombre Z-A</option>
              </select>
            </AdminFilterCell>
          </AdminFilterPanel>
          </section>

          {/* Barra compacta de resultados y acciones principales (estilo Membresías) */}
          <div className={hideHeading ? 'kani-dtoolbar' : 'flex items-center justify-between gap-2'}>
            <div className="flex items-center justify-between gap-2 flex-1 sm:flex-initial min-w-0">
              <span className="kani-dtoolbar-count">
                {filteredAndSortedItems.length === 1
                  ? '1 descuento encontrado'
                  : `${filteredAndSortedItems.length} descuentos encontrados`}
              </span>
              <ExcelExportButton
                onClick={() => void handleExportExcel()}
                exporting={exportingExcel}
                disabled={loading || filteredAndSortedItems.length === 0}
                label="Exportar códigos a Excel"
                testId="export-benefit-codes-excel-btn"
              />
            </div>
            {hideHeading && (
              <div className="kani-dtoolbar-actions">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void loadCodes()}
                  disabled={loading}
                  className="v2-secondary kani-dtoolbar-refresh-btn min-h-[38px] text-xs"
                  aria-label="Actualizar códigos"
                >
                  <RefreshCw size={14} className={loading ? 'animate-spin shrink-0' : 'shrink-0'} />
                  <span>Actualizar</span>
                </Button>
                {canManageCodes && (
                  <Button
                    size="sm"
                    onClick={openCreateDialog}
                    className="action-brand kani-dtoolbar-generate-btn v2-client-add-btn--desktop min-h-[38px] text-xs font-semibold"
                  >
                    <Plus size={16} className="shrink-0" />
                    <span>Generar código</span>
                  </Button>
                )}
              </div>
            )}
          </div>

          {/* Lista de Códigos / Estado de Carga / Estado Vacío */}
          {loading ? (
            <div className="py-12 flex flex-col items-center justify-center gap-2 text-muted-foreground">
              <RefreshCw size={24} className="animate-spin text-gold" />
              <span className="text-xs">Cargando códigos de beneficios…</span>
            </div>
          ) : filteredAndSortedItems.length === 0 ? (
            <div className="py-10 text-center border border-dashed border-border rounded-lg p-5 bg-muted/20">
              <Gift size={28} className="mx-auto text-muted-foreground/60 mb-2" />
              <p className="text-sm font-medium text-foreground">Sin códigos</p>
              <p className="text-xs text-muted-foreground mt-1">
                {searchTerm || statusFilter !== 'ALL'
                  ? 'No hay códigos para este filtro.'
                  : 'Generá el primer código de beneficio.'}
              </p>
            </div>
          ) : (
            <>
              <span className="sr-only" role="status" aria-live="polite">
                {copiedCode ? `Código copiado: ${copiedCode}` : ''}
              </span>
              <div className={`kani-dgrid${filteredAndSortedItems.length === 1 ? ' is-single' : ''}`}>
              {filteredAndSortedItems.map((item) => {
                const def = BENEFIT_TYPE_DEFINITIONS[item.type];
                const usageMode = item.usageMode || 'SINGLE_USE';
                const usageDef = BENEFIT_USAGE_MODE_DEFINITIONS[usageMode];
                const isReusable = usageMode === 'REUSABLE';
                const isLimitedUse = usageMode === 'LIMITED_USE';
                const maxUsesLimit = isLimitedUse
                  ? (typeof item.maxUses === 'number' && item.maxUses > 0 ? item.maxUses : DEFAULT_LIMITED_USE_MAX_USES)
                  : null;
                const status = item.status;
                const statusDisplay = getStatusDisplay(status);
                const isCopied = copiedCode === item.code;
                const isExpanded = expandedCodeIds.has(item.id);
                const usagesList = item.usages || [];
                const usageCount = item.timesUsed ?? usagesList.length;
                const limitedProgressPct =
                  maxUsesLimit !== null ? Math.min(100, Math.round((usageCount / maxUsesLimit) * 100)) : 0;
                const hasLegacyUsage =
                  !isReusable &&
                  !isLimitedUse &&
                  (usageCount > 0 ||
                    status === 'CONSUMED' ||
                    !!item.clientName ||
                    !!item.consumedAt ||
                    !!item.appointmentRequestNumber);
                const extraAuditItem = item as BenefitCodeItem & {
                  changeReason?: string | null;
                  reason?: string | null;
                  lastEditedReason?: string | null;
                };
                const changeReason =
                  extraAuditItem.changeReason?.trim() ||
                  extraAuditItem.reason?.trim() ||
                  extraAuditItem.lastEditedReason?.trim() ||
                  null;
                const deactivationOrDeletionInfo =
                  status === 'DELETED' || item.deletedAt || item.deletedByDisplayName
                    ? `Eliminado${item.deletedByDisplayName ? ` por ${item.deletedByDisplayName}` : ''}${
                        item.deletedAt ? ` el ${formatBuenosAiresDateTime(item.deletedAt)}` : ''
                      }`
                    : status === 'DISABLED'
                    ? `Desactivado manualmente${
                        item.lastEditedByDisplayName ? ` por ${item.lastEditedByDisplayName}` : ''
                      }${item.lastEditedAt ? ` el ${formatBuenosAiresDateTime(item.lastEditedAt)}` : ''}`
                    : null;

                return (
                  <article
                    key={item.id}
                    className="kani-dcard"
                    data-testid={`discount-card-${item.id}`}
                    data-status={status}
                  >
                    {/* Bloque superior: Código + beneficio · usos a la izquierda, Editar (compacto) + Copiar a la derecha */}
                    <div className="kani-dcard-top">
                      <div className="kani-dcard-top-info">
                        <div className="kani-dcard-code-row">
                          <h3
                            className={`kani-dcard-code select-all${
                              status === 'DELETED' ? ' is-deleted' : ''
                            }`}
                          >
                            {item.code}
                          </h3>
                          {status === 'ACTIVE' || status === 'DISABLED' ? (
                            <span className="sr-only">{statusDisplay.badgeLabel}</span>
                          ) : (
                            <span className={`kani-dcard-badge ${statusDisplay.badgeClass}`}>
                              {statusDisplay.badgeLabel}
                            </span>
                          )}
                        </div>
                        <p className="kani-dcard-subtitle">
                          {getBenefitHeadline(item.type)} ·{' '}
                          {isLimitedUse && maxUsesLimit !== null
                            ? `${usageCount}/${maxUsesLimit} usos`
                            : usageCount === 1
                              ? '1 uso'
                              : `${usageCount} usos`}
                        </p>
                        <p className="kani-dcard-validity">{getCompactValidityText(item)}</p>
                        {isLimitedUse && maxUsesLimit !== null && (
                          <div
                            className="kani-dcard-quota-bar"
                            role="progressbar"
                            aria-label={`Cupo utilizado: ${usageCount} de ${maxUsesLimit} usos`}
                            aria-valuenow={usageCount}
                            aria-valuemin={0}
                            aria-valuemax={maxUsesLimit}
                          >
                            <div
                              className={`kani-dcard-quota-fill${usageCount >= maxUsesLimit ? ' is-full' : ''}`}
                              style={{ width: `${limitedProgressPct}%` }}
                            />
                          </div>
                        )}
                      </div>
                      <div className="kani-dcard-top-actions">
                        {canManageCodes && status !== 'DELETED' && (isReusable || (isLimitedUse && status !== 'CONSUMED')) && (
                          <button
                            type="button"
                            className="v2-secondary kani-dcard-btn-edit-compact"
                            aria-label="Editar vigencia"
                            title="Editar vigencia"
                            onClick={() => handleEditValidityOpen(item)}
                          >
                            <Edit2 size={15} strokeWidth={2} aria-hidden="true" />
                          </button>
                        )}
                        <button
                          type="button"
                          className={`v2-secondary kani-dcard-btn-copy${isCopied ? ' is-copied' : ''}`}
                          aria-label={isCopied ? `Código copiado: ${item.code}` : `Copiar código ${item.code}`}
                          title={
                            status === 'DELETED'
                              ? 'Código eliminado'
                              : isCopied
                              ? 'Código copiado'
                              : 'Copiar código'
                          }
                          disabled={status === 'DELETED'}
                          onClick={() => void handleCopy(item.code)}
                        >
                          {isCopied ? (
                            <Check size={16} aria-hidden="true" />
                          ) : (
                            <Copy size={16} aria-hidden="true" />
                          )}
                        </button>
                      </div>
                    </div>

                    <div className="kani-dcard-divider" aria-hidden="true" />

                    {/* Bloque inferior: Acciones principales 50/50 (Info | Activar/Desactivar) */}
                    {(() => {
                      const hasToggle =
                        canManageCodes &&
                        (status === 'ACTIVE' || status === 'SCHEDULED' || status === 'DISABLED');
                      const isSwitchOn = status === 'ACTIVE' || status === 'SCHEDULED';
                      const isSwitchBusy = togglingCodeIds.has(item.id);
                      const actionLabel = isSwitchOn ? 'Desactivar' : 'Activar';
                      return (
                        <div className="kani-dcard-bottom">
                          <div className={`kani-dcard-actions${hasToggle ? ' is-split' : ' is-single'}`}>
                            <button
                              type="button"
                              className="v2-secondary kani-dcard-btn-details"
                              aria-expanded={isExpanded}
                              aria-controls={`discount-details-${item.id}`}
                              onClick={() => toggleAccordion(item.id)}
                            >
                              <Info size={15} strokeWidth={2} aria-hidden="true" />
                              <span>Info</span>
                              {isExpanded ? (
                                <ChevronUp size={14} strokeWidth={2} aria-hidden="true" />
                              ) : (
                                <ChevronDown size={14} strokeWidth={2} aria-hidden="true" />
                              )}
                            </button>

                            {hasToggle && (
                              <button
                                type="button"
                                className={`v2-secondary kani-dcard-btn-toggle${
                                  isSwitchOn ? ' is-active' : ' is-inactive'
                                }${isSwitchBusy ? ' is-busy' : ''}`}
                                aria-pressed={isSwitchOn}
                                aria-label={isSwitchOn ? `Desactivar código ${item.code}` : `Activar código ${item.code}`}
                                disabled={isSwitchBusy}
                                onClick={() => void handleSwitchToggle(item, !isSwitchOn)}
                              >
                                {isSwitchBusy ? (
                                  <RefreshCw size={15} className="animate-spin" aria-hidden="true" />
                                ) : (
                                  <Power size={15} strokeWidth={2} aria-hidden="true" />
                                )}
                                <span>{actionLabel}</span>
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })()}

                    {/* Nivel 5: Sección expandible "Secciones" (v2.4: 3 accordions exclusivos contraídos inicialmente) */}
                    {isExpanded && (() => {
                      const openSub = openSubSectionMap[item.id] ?? null;
                      return (
                      <div
                        id={`discount-details-${item.id}`}
                        className="kani-dcard-details"
                        data-testid={`discount-details-${item.id}`}
                      >
                        {/* A. Condiciones (contraída inicialmente) */}
                        <section
                          className={`kani-dcard-subgroup${openSub === 'conditions' ? ' is-open' : ''}`}
                          aria-label="Condiciones"
                        >
                          <button
                            type="button"
                            className="kani-dcard-subgroup-summary"
                            aria-expanded={openSub === 'conditions'}
                            aria-controls={`discount-sub-conditions-${item.id}`}
                            onClick={() => toggleSubSection(item.id, 'conditions')}
                          >
                            <span className="kani-dcard-subgroup-leading">
                              <FileText size={15} className="kani-dcard-subgroup-icon" aria-hidden="true" />
                              <span>Condiciones</span>
                            </span>
                            <ChevronDown size={14} className="kani-dcard-subgroup-chevron" aria-hidden="true" />
                          </button>
                          {openSub === 'conditions' && (
                            <dl
                              id={`discount-sub-conditions-${item.id}`}
                              className="kani-dcard-kv-grid kani-dcard-subgroup-body"
                            >
                              <div className="kani-dcard-kv is-full">
                                <dt className="kani-dcard-kv-label">Estado</dt>
                                <dd className="kani-dcard-kv-value">
                                  {status === 'ACTIVE'
                                    ? item.isLockedInCheckout
                                      ? 'Activo (en checkout)'
                                      : 'Activo'
                                    : statusDisplay.fullDescription}
                                </dd>
                              </div>

                              <div className="kani-dcard-kv is-full">
                                <dt className="kani-dcard-kv-label">Alcance y vigencia</dt>
                                <dd className="kani-dcard-kv-value">
                                  {usageDef.label} · {def.description}{' '}
                                  {item.validityType === 'NO_EXPIRATION' || !item.validUntil
                                    ? 'Sin vencimiento.'
                                    : `${getCompactValidityText(item)} (23:59 hs).`}
                                </dd>
                              </div>

                              {item.internalNote ? (
                                <div className="kani-dcard-kv is-full">
                                  <dt className="kani-dcard-kv-label">Notas internas</dt>
                                  <dd className="kani-dcard-kv-value">{item.internalNote}</dd>
                                </div>
                              ) : null}
                            </dl>
                          )}
                        </section>

                        {/* B. Información administrativa (contraída inicialmente) */}
                        <section
                          className={`kani-dcard-subgroup${openSub === 'admin' ? ' is-open' : ''}`}
                          aria-label="Información administrativa"
                        >
                          <button
                            type="button"
                            className="kani-dcard-subgroup-summary"
                            aria-expanded={openSub === 'admin'}
                            aria-controls={`discount-sub-admin-${item.id}`}
                            onClick={() => toggleSubSection(item.id, 'admin')}
                          >
                            <span className="kani-dcard-subgroup-leading">
                              <Info size={15} className="kani-dcard-subgroup-icon" aria-hidden="true" />
                              <span>Información administrativa</span>
                            </span>
                            <ChevronDown size={14} className="kani-dcard-subgroup-chevron" aria-hidden="true" />
                          </button>
                          {openSub === 'admin' && (
                            <dl
                              id={`discount-sub-admin-${item.id}`}
                              className="kani-dcard-kv-grid kani-dcard-subgroup-body"
                            >
                              <div className="kani-dcard-kv">
                                <dt className="kani-dcard-kv-label">Creado el</dt>
                                <dd className="kani-dcard-kv-value">
                                  {item.createdAt ? formatBuenosAiresDateTime(item.createdAt) : 'Sin registro'}
                                </dd>
                              </div>

                              <div className="kani-dcard-kv">
                                <dt className="kani-dcard-kv-label">Creado por</dt>
                                <dd className="kani-dcard-kv-value">
                                  {item.createdByDisplayName || 'Sin registro'}
                                </dd>
                              </div>

                              {item.lastEditedAt ? (
                                <>
                                  <div className="kani-dcard-kv">
                                    <dt className="kani-dcard-kv-label">Última edición</dt>
                                    <dd className="kani-dcard-kv-value">
                                      {formatBuenosAiresDateTime(item.lastEditedAt)}
                                    </dd>
                                  </div>
                                  <div className="kani-dcard-kv">
                                    <dt className="kani-dcard-kv-label">Editado por</dt>
                                    <dd className="kani-dcard-kv-value">
                                      {item.lastEditedByDisplayName || 'Sin registro'}
                                    </dd>
                                  </div>
                                </>
                              ) : (
                                <div className="kani-dcard-kv is-full">
                                  <dt className="kani-dcard-kv-label">Modificaciones</dt>
                                  <dd className="kani-dcard-kv-value">Sin modificaciones</dd>
                                </div>
                              )}

                              {changeReason && (
                                <div className="kani-dcard-kv is-full">
                                  <dt className="kani-dcard-kv-label">Motivo</dt>
                                  <dd className="kani-dcard-kv-value">{changeReason}</dd>
                                </div>
                              )}

                              {deactivationOrDeletionInfo && (
                                <div className="kani-dcard-kv is-full">
                                  <dt className="kani-dcard-kv-label">
                                    {status === 'DELETED' || item.deletedAt
                                      ? 'Eliminación'
                                      : 'Desactivación'}
                                  </dt>
                                  <dd className="kani-dcard-kv-value">{deactivationOrDeletionInfo}</dd>
                                </div>
                              )}
                            </dl>
                          )}
                        </section>

                        {/* C. Historial de usos (contraída inicialmente) */}
                        <section
                          className={`kani-dcard-subgroup${openSub === 'history' ? ' is-open' : ''}`}
                          aria-label="Historial de usos"
                        >
                          <button
                            type="button"
                            className="kani-dcard-subgroup-summary"
                            aria-expanded={openSub === 'history'}
                            aria-controls={`discount-sub-history-${item.id}`}
                            onClick={() => toggleSubSection(item.id, 'history')}
                          >
                            <span className="kani-dcard-subgroup-leading">
                              <History size={15} className="kani-dcard-subgroup-icon" aria-hidden="true" />
                              <span>Historial de usos ({usageCount})</span>
                            </span>
                            <ChevronDown size={14} className="kani-dcard-subgroup-chevron" aria-hidden="true" />
                          </button>
                          {openSub === 'history' && (
                            <div
                              id={`discount-sub-history-${item.id}`}
                              className="kani-dcard-subgroup-body kani-dcard-usages"
                            >
                            {usagesList.length > 0 ? (
                              usagesList.map((u) => (
                                <div key={u.id} className="kani-dcard-usage-row">
                                  <div className="kani-dcard-usage-top">
                                    <div>
                                      <strong>{u.clientName || 'Cliente'}</strong>
                                      {u.clientPhone ? ` · ${u.clientPhone}` : ''}
                                      {u.clientEmail ? ` (${u.clientEmail})` : ''}
                                    </div>
                                    <div className="kani-dcard-usage-meta">
                                      {u.requestNumber ? `Turno #${u.requestNumber} · ` : ''}
                                      {u.bookingDate} {u.bookingTime}
                                    </div>
                                  </div>

                                  {(u.serviceName || u.barberName || u.isAppointmentCancelled) && (
                                    <div className="kani-dcard-usage-top">
                                      <span className="kani-dcard-usage-meta">
                                        {u.serviceName ? formatServiceName(u.serviceName) : 'Servicio'}
                                        {u.barberName ? ` con ${u.barberName}` : ''}
                                      </span>
                                      {u.isAppointmentCancelled && (
                                        <span className="kani-dcard-usage-cancelled">
                                          Reserva cancelada
                                        </span>
                                      )}
                                    </div>
                                  )}

                                  {u.finalPriceArs !== null && u.finalPriceArs !== undefined && (
                                    <div className="kani-dcard-usage-amounts">
                                      <span>
                                        Original: <strong>{money(u.originalPriceArs ?? 0)}</strong>
                                      </span>
                                      {item.type !== 'NO_DEPOSIT' && (
                                        <span>
                                          Descuento: <strong>−{money(u.discountAmountArs ?? 0)}</strong>
                                        </span>
                                      )}
                                      <span>
                                        Total: <strong>{money(u.finalPriceArs)}</strong>
                                      </span>
                                      <span>
                                        Seña: <strong>{money(u.onlineDepositArs ?? 0)}</strong>
                                      </span>
                                      <span>
                                        Saldo: <strong>{money(u.inPersonBalanceArs ?? 0)}</strong>
                                      </span>
                                    </div>
                                  )}
                                </div>
                              ))
                            ) : hasLegacyUsage ? (
                              <div className="kani-dcard-usage-row">
                                <div className="kani-dcard-usage-top">
                                  <div>
                                    <strong>{item.clientName || 'Cliente'}</strong>
                                    {item.clientPhone ? ` · ${item.clientPhone}` : ''}
                                    {item.clientEmail ? ` (${item.clientEmail})` : ''}
                                  </div>
                                  {item.appointmentRequestNumber && (
                                    <div className="kani-dcard-usage-meta">
                                      Turno #{item.appointmentRequestNumber}
                                      {item.appointmentDate ? ` · ${item.appointmentDate}` : ''}
                                      {item.appointmentTime ? ` ${item.appointmentTime}` : ''}
                                    </div>
                                  )}
                                </div>
                                {item.finalPriceArs !== null && item.finalPriceArs !== undefined && (
                                  <div className="kani-dcard-usage-amounts">
                                    <span>
                                      Original: <strong>{money(item.originalPriceArs ?? 0)}</strong>
                                    </span>
                                    <span>
                                      Total: <strong>{money(item.finalPriceArs)}</strong>
                                    </span>
                                    <span>
                                      Seña: <strong>{money(item.onlineDepositArs ?? 0)}</strong>
                                    </span>
                                    <span>
                                      Saldo: <strong>{money(item.inPersonBalanceArs ?? 0)}</strong>
                                    </span>
                                  </div>
                                )}
                              </div>
                            ) : (
                              <p style={{ margin: 0, fontSize: '12px', color: 'var(--dc-muted)' }}>
                                Sin utilizaciones registradas.
                              </p>
                            )}
                            </div>
                          )}
                        </section>

                        {canManageCodes && status !== 'DELETED' && (
                          <div className="kani-dcard-details-danger">
                            <button
                              type="button"
                              className="kani-dcard-details-delete-btn is-destructive"
                              onClick={() => openDeleteConfirm(item)}
                              title="Eliminar código (conserva historial)"
                            >
                              <Trash2 size={14} aria-hidden="true" />
                              <span>Eliminar código</span>
                            </button>
                          </div>
                        )}
                      </div>
                      );
                    })()}
                  </article>
                );
              })}
            </div>
            </>
          )}
        </>
      )}

      {/* ==============================================================================
          MODAL 1: GENERAR CÓDIGO (DESKTOP 740PX COMPACTO + MOBILE 1-COL)
         ============================================================================== */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent
          overlayClassName="benefit-code-dialog-overlay"
          className="benefit-code-dialog-content kani-modal-shell kani-dcreate-dialog"
          transitionMode="container-transform"
          showCloseButton={false}
        >
          <div className="benefit-code-dialog-header kani-modal-header">
            <DialogTitle className="text-[1rem] sm:text-lg font-semibold leading-tight flex items-center gap-2">
              <Sparkles size={18} className="hidden sm:inline-block text-gold shrink-0" />
              <span>Generar código</span>
            </DialogTitle>
            <DialogDescription className="sr-only">
              Formulario de creación de código de beneficio y descuento
            </DialogDescription>
            <KaniModalClose label="Cerrar" />
          </div>

          {createdBatchItems.length > 0 ? (
            <div className="benefit-code-dialog-scroll-body kani-modal-body">
              <div className="p-4 rounded-lg bg-emerald-500/10 border border-emerald-500/30 space-y-3">
                <div className="text-center space-y-1">
                  <p className="text-xs text-emerald-500 font-semibold uppercase tracking-wider">
                    ¡{createdBatchItems.length} códigos generados con éxito!
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {BENEFIT_USAGE_MODE_DEFINITIONS[selectedUsageMode].label} ·{' '}
                    {BENEFIT_TYPE_DEFINITIONS[selectedType].shortLabel} · {createValidityPreview.summary}
                  </p>
                </div>
                <ul
                  className="max-h-56 overflow-y-auto space-y-1.5 pr-0.5"
                  aria-label="Lista de códigos generados"
                >
                  {createdBatchItems.map((batchItem) => {
                    const isRowCopied = copiedCode === batchItem.code;
                    return (
                      <li
                        key={batchItem.id || batchItem.code}
                        className="flex items-center justify-between gap-2 bg-background px-3 py-2 rounded border border-emerald-500/30"
                      >
                        <span className="font-mono text-xs sm:text-sm font-semibold tracking-wider text-foreground select-all truncate">
                          {batchItem.code}
                        </span>
                        <button
                          type="button"
                          onClick={() => void handleCopy(batchItem.code)}
                          className="shrink-0 inline-flex items-center justify-center w-8 h-8 rounded-md border border-border text-muted-foreground hover:text-foreground transition-colors"
                          aria-label={`Copiar código ${batchItem.code}`}
                        >
                          {isRowCopied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
                        </button>
                      </li>
                    );
                  })}
                </ul>
                <div className="pt-1 flex justify-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => void handleCopyAllBatch(createdBatchItems.map((i) => i.code))}
                    className="action-brand text-xs min-h-[38px]"
                  >
                    {copiedAllBatch ? <Check size={14} className="mr-1" /> : <Copy size={14} className="mr-1" />}
                    <span>{copiedAllBatch ? '¡Copiados!' : 'Copiar todos'}</span>
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setCreatedBatchItems([]);
                      setCreateOpen(false);
                    }}
                    className="v2-secondary text-xs min-h-[38px]"
                  >
                    Cerrar
                  </Button>
                </div>
              </div>
            </div>
          ) : createdItem ? (
            <div className="benefit-code-dialog-scroll-body kani-modal-body">
              <div className="p-4 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-center space-y-3">
                <p className="text-xs text-emerald-500 font-semibold uppercase tracking-wider">¡Código generado con éxito!</p>
                <p className="font-mono text-2xl font-bold tracking-wider text-foreground select-all bg-background py-2 px-3 rounded border border-emerald-500/40">
                  {createdItem.code}
                </p>
                <div className="text-xs text-muted-foreground space-y-1">
                  <p>
                    Cantidad de usos: <strong className="text-foreground">{BENEFIT_USAGE_MODE_DEFINITIONS[createdItem.usageMode || selectedUsageMode].label}</strong>
                  </p>
                  <p>
                    Beneficio: <strong className="text-foreground">{BENEFIT_TYPE_DEFINITIONS[createdItem.type].label}</strong>
                  </p>
                  <p>
                    Vigencia: <strong className="text-foreground">{createValidityPreview.summary}</strong>
                  </p>
                </div>
                <div className="pt-2 flex justify-center gap-2">
                  <Button
                    size="sm"
                    onClick={() => void handleCopy(createdItem.code)}
                    className="action-brand text-xs min-h-[38px]"
                  >
                    {copiedCode === createdItem.code ? <Check size={14} className="mr-1" /> : <Copy size={14} className="mr-1" />}
                    <span>{copiedCode === createdItem.code ? '¡Copiado!' : 'Copiar código'}</span>
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setCreatedItem(null);
                      setCreateOpen(false);
                    }}
                    className="v2-secondary text-xs min-h-[38px]"
                  >
                    Cerrar
                  </Button>
                </div>
              </div>
            </div>
          ) : (
            <form onSubmit={handleCreate} className="benefit-code-dialog-form flex flex-col flex-1 min-h-0">
              <div className="benefit-code-dialog-scroll-body kani-modal-body kani-dcreate-body">
                {/* 1. Cantidad de usos (3 pills en una fila) */}
                <div className="space-y-1">
                  <label className="text-xs font-semibold text-foreground block">
                    Cantidad de usos:
                  </label>
                  <div className="grid grid-cols-3 gap-1.5 sm:gap-2">
                    {(['SINGLE_USE', 'LIMITED_USE', 'REUSABLE'] as const).map((mode) => {
                      const def = BENEFIT_USAGE_MODE_DEFINITIONS[mode];
                      const isSelected = selectedUsageMode === mode;
                      return (
                        <label
                          key={mode}
                          className={`flex flex-col items-center justify-center text-center px-2 py-1.5 rounded-lg border cursor-pointer transition-colors min-h-[38px] min-w-0 ${
                            isSelected
                              ? 'bg-gold/10 border-gold shadow-xs'
                              : 'bg-background border-border hover:bg-muted/40'
                          }`}
                        >
                          <input
                            type="radio"
                            name="usage_mode"
                            value={mode}
                            checked={isSelected}
                            onChange={() => setSelectedUsageMode(mode)}
                            className="sr-only"
                          />
                          <span className="text-xs font-semibold text-foreground leading-tight whitespace-nowrap truncate max-w-full">
                            {def.label}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </div>

                {/* 2. Tipo de beneficio (2x2 compacto en mobile y desktop) */}
                <div className="space-y-1">
                  <label className="text-xs font-semibold text-foreground block">
                    Beneficio:
                  </label>
                  <div
                    className="kani-dcreate-benefit-grid grid grid-cols-2 gap-1.5 sm:gap-2"
                    data-testid="create-benefit-grid"
                  >
                    {COMPACT_BENEFIT_OPTIONS.map((opt) => {
                      const isSelected = selectedType === opt.type;
                      return (
                        <label
                          key={opt.type}
                          className={`kani-dcreate-benefit-option flex items-center gap-2 px-2.5 py-2 rounded-lg border cursor-pointer transition-colors min-h-[44px] min-w-0 ${
                            isSelected
                              ? 'bg-gold/10 border-gold shadow-xs'
                              : 'bg-background border-border hover:bg-muted/40'
                          }`}
                        >
                          <input
                            type="radio"
                            name="benefit_type"
                            value={opt.type}
                            checked={isSelected}
                            onChange={() => setSelectedType(opt.type)}
                            className="accent-gold text-gold shrink-0"
                          />
                          <span className="flex-1 min-w-0 leading-tight">
                            <span className="text-xs font-semibold text-foreground block truncate">
                              {opt.title}
                            </span>
                            <span className="text-[11px] text-muted-foreground block truncate">
                              {opt.subtitle}
                            </span>
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </div>

                {/* 3. Vigencia (9 cols) + Cantidad 1X/5X/10X (3 cols) */}
                <div className="space-y-1.5 pt-1.5 border-t border-border/50">
                  <div
                    className="kani-dcreate-validity-row grid grid-cols-12 items-end gap-2"
                    data-testid="create-validity-row"
                  >
                    <div className="col-span-9 min-w-0 space-y-1">
                      <div className="flex items-center justify-between gap-1.5 min-w-0">
                        <label htmlFor="create-validity-type" className="text-xs font-semibold text-foreground shrink-0">
                          Vigencia:
                        </label>
                        {selectedValidityType !== 'NO_EXPIRATION' ? (
                          (() => {
                            const pill = formatCompactValidityPill(
                              createValidityPreview.startDateString,
                              createValidityPreview.endDateString
                            );
                            return pill ? (
                              <span
                                data-testid="create-validity-pill"
                                className="kani-dcreate-validity-pill inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-gold/10 border border-gold/30 text-[10.5px] font-medium text-foreground whitespace-nowrap truncate"
                              >
                                <Calendar size={11} className="text-gold shrink-0" aria-hidden="true" />
                                <span className="truncate">{pill}</span>
                              </span>
                            ) : null;
                          })()
                        ) : (
                          <span className="hidden sm:inline text-[11px] font-medium text-muted-foreground text-right whitespace-nowrap">
                            Buenos Aires (UTC-3)
                          </span>
                        )}
                      </div>
                      <select
                        id="create-validity-type"
                        value={selectedValidityType}
                        onChange={(e) => {
                          const next = e.target.value as BenefitValidityType;
                          if (selectedValidityType === 'NO_EXPIRATION' && next !== 'NO_EXPIRATION') {
                            setCreateRestrictToBookingDate(true);
                          }
                          setSelectedValidityType(next);
                        }}
                        className="h-9 sm:h-10 w-full px-2.5 sm:px-3 text-xs bg-background border border-input rounded-md text-foreground focus:outline-none focus:ring-1 focus:ring-gold"
                      >
                        <option value="NO_EXPIRATION">Sin vencimiento</option>
                        <option value="ONE_WEEK">Durante una semana (7 días)</option>
                        <option value="ONE_MONTH">Durante un mes (mes calendario)</option>
                        <option value="CUSTOM_DURATION">Duración personalizada (X días, semanas o meses)</option>
                        <option value="DATE_RANGE">Desde una fecha hasta otra</option>
                      </select>
                    </div>

                    <div className="col-span-3 min-w-0 space-y-1">
                      <span className="text-xs font-semibold text-foreground block text-center">
                        Cantidad
                      </span>
                      <button
                        type="button"
                        onClick={cycleBatchCount}
                        data-testid="batch-count-cycle-btn"
                        aria-label={`Cantidad de códigos a generar: ${selectedBatchCount}X`}
                        title="Tocar para alternar 1X → 5X → 10X"
                        className={`h-9 sm:h-10 w-full rounded-md border text-xs font-bold tracking-wide transition-colors flex items-center justify-center ${
                          selectedBatchCount > 1
                            ? 'bg-gold/15 border-gold text-foreground shadow-xs'
                            : 'bg-background border-input text-foreground hover:bg-muted/40'
                        }`}
                      >
                        {selectedBatchCount}X
                      </button>
                    </div>
                  </div>

                  {/* Campos progresivos según vigencia + Check condicional restrictToBookingDate */}
                  {selectedValidityType !== 'NO_EXPIRATION' && (
                    <div className="kani-dcreate-validity-panel p-2 sm:p-2.5 rounded-lg bg-muted/30 border border-border space-y-2 mt-1">
                      <div className={selectedValidityType === 'DATE_RANGE' ? 'grid grid-cols-1 sm:grid-cols-2 gap-2' : 'space-y-2'}>
                        {/* Fecha de inicio */}
                        <div>
                          <label htmlFor="create-start-date" className="text-[11px] font-medium text-foreground block mb-0.5">
                            Fecha de inicio:
                          </label>
                          <Input
                            id="create-start-date"
                            type="date"
                            value={createStartDate}
                            onChange={(e) => setCreateStartDate(e.target.value)}
                            className="text-xs bg-background h-9"
                          />
                        </div>

                        {/* Rango de fechas */}
                        {selectedValidityType === 'DATE_RANGE' && (
                          <div>
                            <label htmlFor="create-end-date" className="text-[11px] font-medium text-foreground block mb-0.5">
                              Fecha de vencimiento (inclusive):
                            </label>
                            <Input
                              id="create-end-date"
                              type="date"
                              min={createStartDate}
                              value={createEndDate}
                              onChange={(e) => setCreateEndDate(e.target.value)}
                              className="text-xs bg-background h-9"
                              required
                            />
                          </div>
                        )}
                      </div>

                      {/* Duración personalizada */}
                      {selectedValidityType === 'CUSTOM_DURATION' && (
                        <div className="grid grid-cols-2 gap-2">
                          <div>
                            <label htmlFor="create-duration-value" className="text-[11px] font-medium text-foreground block mb-0.5">
                              Cantidad:
                            </label>
                            <Input
                              id="create-duration-value"
                              type="number"
                              min={1}
                              max={365}
                              value={createDurationValue}
                              onChange={(e) => setCreateDurationValue(Math.max(1, parseInt(e.target.value, 10) || 1))}
                              className="text-xs bg-background h-9"
                            />
                          </div>
                          <div>
                            <label htmlFor="create-duration-unit" className="text-[11px] font-medium text-foreground block mb-0.5">
                              Unidad:
                            </label>
                            <select
                              id="create-duration-unit"
                              value={createDurationUnit}
                              onChange={(e) => setCreateDurationUnit(e.target.value as BenefitDurationUnit)}
                              className="h-9 w-full px-2 text-xs bg-background border border-input rounded-md text-foreground focus:outline-none focus:ring-1 focus:ring-gold"
                            >
                              <option value="DAYS">Días</option>
                              <option value="WEEKS">Semanas</option>
                              <option value="MONTHS">Meses</option>
                            </select>
                          </div>
                        </div>
                      )}

                      {/* Check condicional: Limitar también a fecha del turno */}
                      <label
                        htmlFor="create-restrict-booking-date"
                        className="kani-dcreate-scope-toggle flex items-center gap-2.5 px-2.5 py-1.5 rounded-md border border-border/70 bg-background/70 hover:bg-muted/40 cursor-pointer min-h-[44px] transition-colors"
                      >
                        <input
                          id="create-restrict-booking-date"
                          type="checkbox"
                          checked={createRestrictToBookingDate}
                          onChange={(e) => setCreateRestrictToBookingDate(e.target.checked)}
                          aria-describedby="create-restrict-booking-date-help"
                          className="kani-dcreate-scope-checkbox h-4 w-4 shrink-0 rounded accent-gold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold focus-visible:ring-offset-1"
                        />
                        <span className="flex-1 min-w-0 leading-tight">
                          <span className="text-xs font-semibold text-foreground block">
                            Limitar también a fecha del turno
                          </span>
                          <span
                            id="create-restrict-booking-date-help"
                            className="kani-dcreate-scope-help text-[11px] text-muted-foreground block"
                          >
                            {getRestrictBookingDateHelperText(createRestrictToBookingDate)}
                          </span>
                        </span>
                      </label>
                    </div>
                  )}
                </div>

                {/* 4. Código personalizado + Nota interna (2 cols 50%/50% desktop, 1 col mobile) */}
                <div
                  className="kani-dcreate-code-note-grid grid grid-cols-1 sm:grid-cols-2 gap-2 sm:gap-3"
                  data-testid="create-code-note-grid"
                >
                  <div className="space-y-1 min-w-0">
                    <label htmlFor="create-custom-code" className="text-xs font-semibold text-foreground block">
                      {selectedBatchCount > 1
                        ? `Prefijo del lote ×${selectedBatchCount} (opcional)`
                        : 'Código personalizado (opcional)'}
                    </label>
                    <div className="kani-dcode-input-group flex items-stretch overflow-hidden rounded-md border border-input bg-background p-0 focus-within:ring-1 focus-within:ring-gold">
                      <Input
                        id="create-custom-code"
                        value={customCode}
                        onChange={(e) => setCustomCode(e.target.value.toUpperCase())}
                        placeholder={selectedBatchCount > 1 ? 'KANI-VIP' : currentSuggestion}
                        className="flex-1 min-w-0 border-0 shadow-none rounded-none focus-visible:ring-0 focus-visible:ring-offset-0 text-xs font-mono uppercase bg-transparent"
                        maxLength={selectedBatchCount > 1 ? 24 : 32}
                      />
                      {selectedBatchCount === 1 && (
                        <button
                          type="button"
                          onClick={() => setSuggestionSeed((s) => s + 1)}
                          data-testid="rotate-suggestion-btn"
                          aria-label="Rotar sugerencia de código"
                          title="Otra sugerencia"
                          className="kani-dcode-rotate-btn w-10 shrink-0 self-stretch h-auto p-0 border-0 bg-transparent inline-flex items-center justify-center text-muted-foreground hover:text-gold transition-colors"
                        >
                          <RefreshCw size={15} aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="space-y-1 min-w-0">
                    <label htmlFor="create-internal-note" className="text-xs font-semibold text-foreground block">
                      Nota interna (opcional)
                    </label>
                    <Input
                      id="create-internal-note"
                      value={internalNote}
                      onChange={(e) => setInternalNote(e.target.value)}
                      placeholder="Ej. Promo Instagram / Cliente VIP"
                      className="text-xs bg-background h-10"
                      maxLength={140}
                    />
                  </div>
                </div>

                {createError && (
                  <div
                    role="alert"
                    aria-live="polite"
                    className="p-2 rounded bg-destructive/10 text-destructive text-xs flex items-center gap-2"
                  >
                    <AlertCircle size={14} className="shrink-0" />
                    <span>{createError}</span>
                  </div>
                )}
              </div>

              <DialogFooter className="benefit-code-dialog-footer kani-modal-footer">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setCreateOpen(false)}
                  disabled={creating}
                  className="v2-secondary min-h-[44px] text-xs"
                >
                  Cancelar
                </Button>
                <Button
                  type="submit"
                  disabled={creating}
                  className="action-positive min-h-[44px] text-xs font-semibold"
                >
                  {creating ? <RefreshCw size={14} className="animate-spin mr-1.5" /> : <Sparkles size={14} className="mr-1.5" />}
                  <span>
                    {creating
                      ? 'Generando…'
                      : selectedBatchCount > 1
                        ? `Crear ${selectedBatchCount} códigos`
                        : 'Crear código'}
                  </span>
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>

      {/* ==============================================================================
          MODAL 2: EDITAR VIGENCIA (CÓDIGOS REUTILIZABLES)
         ============================================================================== */}
      <Dialog open={!!codeToEditValidity} onOpenChange={(open) => !editingValidity && !open && setCodeToEditValidity(null)}>
        <DialogContent
          overlayClassName="benefit-code-dialog-overlay"
          className="benefit-code-dialog-content kani-modal-shell kani-dvalidity-dialog sm:max-w-md"
          transitionMode="container-transform"
          showCloseButton={false}
          aria-describedby={undefined}
        >
          <div className="benefit-code-dialog-header kani-modal-header">
            <DialogTitle className="text-base font-semibold text-foreground">
              Editar vigencia
            </DialogTitle>
            <KaniModalClose label="Cerrar" />
          </div>

          <form onSubmit={handleEditValiditySubmit} className="benefit-code-dialog-form flex flex-col flex-1 min-h-0">
            <div className="benefit-code-dialog-scroll-body kani-modal-body">
              <div className="kani-dvalidity-field">
                <span className="text-xs font-medium text-foreground block">
                  Código de descuento
                </span>
                <div className="kani-dvalidity-code-box select-all" aria-label="Código de descuento">
                  {codeToEditValidity?.code}
                </div>
              </div>

              <div className="kani-dvalidity-field">
                <div className="flex items-center justify-between gap-1.5 min-w-0">
                  <label htmlFor="edit-validity-type" className="text-xs font-medium text-foreground shrink-0">
                    Vigencia
                  </label>
                  {editValidityType !== 'NO_EXPIRATION' && (() => {
                    const pill = formatCompactValidityPill(
                      editValidityPreview.startDateString,
                      editValidityPreview.endDateString
                    );
                    return pill ? (
                      <span
                        data-testid="edit-validity-pill"
                        className="kani-dcreate-validity-pill inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-gold/10 border border-gold/30 text-[10.5px] font-medium text-foreground whitespace-nowrap truncate"
                      >
                        <Calendar size={11} className="text-gold shrink-0" aria-hidden="true" />
                        <span className="truncate">{pill}</span>
                      </span>
                    ) : null;
                  })()}
                </div>
                <select
                  id="edit-validity-type"
                  value={editValidityType}
                  onChange={(e) => {
                    const next = e.target.value as BenefitValidityType;
                    if (editValidityType === 'NO_EXPIRATION' && next !== 'NO_EXPIRATION') {
                      setEditRestrictToBookingDate(true);
                    }
                    setEditValidityType(next);
                  }}
                  className="h-9 sm:h-10 w-full px-3 text-sm bg-background border border-input rounded-md text-foreground focus:outline-none focus:ring-1 focus:ring-gold"
                >
                  <option value="NO_EXPIRATION">Sin vencimiento</option>
                  <option value="ONE_WEEK">Durante una semana (7 días)</option>
                  <option value="ONE_MONTH">Durante un mes (mes calendario)</option>
                  <option value="CUSTOM_DURATION">Duración personalizada (X días, semanas o meses)</option>
                  <option value="DATE_RANGE">Desde una fecha hasta otra</option>
                </select>
                <p className="kani-dvalidity-note">
                  Los cambios no afectan las reservas confirmadas.
                </p>
              </div>

              {editValidityType !== 'NO_EXPIRATION' && (
                <div className="kani-dcreate-validity-panel p-2 sm:p-2.5 rounded-lg bg-muted/30 border border-border space-y-2">
                  <div>
                    <label htmlFor="edit-start-date" className="text-[11px] font-medium text-foreground block mb-0.5">
                      Fecha de inicio:
                    </label>
                    <Input
                      id="edit-start-date"
                      type="date"
                      value={editStartDate}
                      onChange={(e) => setEditStartDate(e.target.value)}
                      className="text-xs bg-background h-9"
                    />
                  </div>

                  {editValidityType === 'CUSTOM_DURATION' && (
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label htmlFor="edit-duration-value" className="text-[11px] font-medium text-foreground block mb-0.5">
                          Cantidad:
                        </label>
                        <Input
                          id="edit-duration-value"
                          type="number"
                          min={1}
                          max={365}
                          value={editDurationValue}
                          onChange={(e) => setEditDurationValue(Math.max(1, parseInt(e.target.value, 10) || 1))}
                          className="text-xs bg-background h-9"
                        />
                      </div>
                      <div>
                        <label htmlFor="edit-duration-unit" className="text-[11px] font-medium text-foreground block mb-0.5">
                          Unidad:
                        </label>
                        <select
                          id="edit-duration-unit"
                          value={editDurationUnit}
                          onChange={(e) => setEditDurationUnit(e.target.value as BenefitDurationUnit)}
                          className="h-9 w-full px-2 text-xs bg-background border border-input rounded-md text-foreground focus:outline-none focus:ring-1 focus:ring-gold"
                        >
                          <option value="DAYS">Días</option>
                          <option value="WEEKS">Semanas</option>
                          <option value="MONTHS">Meses</option>
                        </select>
                      </div>
                    </div>
                  )}

                  {editValidityType === 'DATE_RANGE' && (
                    <div>
                      <label htmlFor="edit-end-date" className="text-[11px] font-medium text-foreground block mb-0.5">
                        Fecha de vencimiento:
                      </label>
                      <Input
                        id="edit-end-date"
                        type="date"
                        min={editStartDate}
                        value={editEndDate}
                        onChange={(e) => setEditEndDate(e.target.value)}
                        className="text-xs bg-background h-9"
                        required
                      />
                    </div>
                  )}

                  {/* Check condicional: Limitar también a fecha del turno */}
                  <label
                    htmlFor="edit-restrict-booking-date"
                    className="kani-dcreate-scope-toggle flex items-center gap-2.5 px-2.5 py-1.5 rounded-md border border-border/70 bg-background/70 hover:bg-muted/40 cursor-pointer min-h-[44px] transition-colors"
                  >
                    <input
                      id="edit-restrict-booking-date"
                      type="checkbox"
                      checked={editRestrictToBookingDate}
                      onChange={(e) => setEditRestrictToBookingDate(e.target.checked)}
                      aria-describedby="edit-restrict-booking-date-help"
                      className="kani-dcreate-scope-checkbox h-4 w-4 shrink-0 rounded accent-gold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold focus-visible:ring-offset-1"
                    />
                    <span className="flex-1 min-w-0 leading-tight">
                      <span className="text-xs font-semibold text-foreground block">
                        Limitar también a fecha del turno
                      </span>
                      <span
                        id="edit-restrict-booking-date-help"
                        className="kani-dcreate-scope-help text-[11px] text-muted-foreground block"
                      >
                        {getRestrictBookingDateHelperText(editRestrictToBookingDate)}
                      </span>
                    </span>
                  </label>
                </div>
              )}

              {editValidityError && (
                <div
                  role="alert"
                  aria-live="polite"
                  className="p-2.5 rounded bg-destructive/10 text-destructive text-xs flex items-center gap-2"
                >
                  <AlertCircle size={14} className="shrink-0" />
                  <span>{editValidityError}</span>
                </div>
              )}
            </div>

            <DialogFooter className="benefit-code-dialog-footer kani-modal-footer kani-dvalidity-footer">
              <Button
                type="button"
                variant="outline"
                onClick={() => setCodeToEditValidity(null)}
                disabled={editingValidity}
                className="v2-secondary min-h-[44px]"
              >
                Cancelar
              </Button>
              <Button
                type="submit"
                disabled={editingValidity}
                className="action-positive min-h-[44px]"
              >
                {editingValidity ? <RefreshCw size={14} className="animate-spin mr-1.5" /> : null}
                <span>{editingValidity ? 'Guardando…' : 'Guardar'}</span>
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Modal de activación/desactivación reemplazado por Switch ON/OFF directo (v2.7) */}

      {/* ==============================================================================
          MODAL 4: ELIMINAR (SOFT DELETE)
         ============================================================================== */}
      <Dialog
        open={!!codeToDelete}
        onOpenChange={(open) => !deleting && !open && setCodeToDelete(null)}
      >
        <DialogContent
          overlayClassName="benefit-code-dialog-overlay"
          className="benefit-code-dialog-content sm:max-w-md"
          transitionMode="container-transform"
        >
          <div className="benefit-code-dialog-header">
            <DialogTitle className="text-base font-semibold text-foreground flex items-center gap-2">
              <Trash2 size={18} className="text-destructive shrink-0" />
              <span>¿Eliminar código {codeToDelete?.code}?</span>
            </DialogTitle>
            <DialogDescription className="text-xs sm:text-sm text-muted-foreground leading-relaxed mt-1.5">
              Esta acción retirará el código de uso y del listado habitual. Su historial y reservas vinculadas se conservarán de forma permanente. Por seguridad contable, el texto identificador no podrá volver a reutilizarse.
            </DialogDescription>
          </div>

          <div className="benefit-code-dialog-scroll-body">
            {deleteError && (
              <div className="p-2.5 rounded bg-destructive/10 text-destructive text-xs flex items-center gap-2">
                <AlertCircle size={14} className="shrink-0" />
                <span>{deleteError}</span>
              </div>
            )}
          </div>

          <div className="benefit-code-dialog-footer">
            <DialogFooter className="flex flex-col-reverse sm:flex-row gap-2">
              <Button
                variant="outline"
                onClick={() => setCodeToDelete(null)}
                disabled={deleting}
                className="v2-secondary min-h-[40px] text-xs"
              >
                Cancelar
              </Button>
              <Button
                onClick={handleDeleteConfirm}
                disabled={deleting}
                className="v2-destructive action-brand min-h-[40px] text-xs font-semibold"
              >
                {deleting ? <RefreshCw size={14} className="animate-spin mr-1.5" /> : <Trash2 size={14} className="mr-1.5" />}
                <span>{deleting ? 'Eliminando…' : 'Confirmar eliminación'}</span>
              </Button>
            </DialogFooter>
          </div>
        </DialogContent>
      </Dialog>
      {toastState &&
        (typeof document !== 'undefined'
          ? createPortal(
              <div
                className={`kani-dtoast is-${toastState.variant}`}
                role={toastState.variant === 'error' ? 'alert' : 'status'}
                aria-live={toastState.variant === 'error' ? 'assertive' : 'polite'}
              >
                {toastState.variant === 'error' ? (
                  <AlertCircle size={16} strokeWidth={2} className="kani-dtoast-icon" aria-hidden="true" />
                ) : (
                  <Check size={16} strokeWidth={2.2} className="kani-dtoast-icon" aria-hidden="true" />
                )}
                <span className="kani-dtoast-text">{toastState.text}</span>
              </div>,
              document.body
            )
          : null)}
      {!error && canManageCodes && (
        <div
          className="v2-client-sticky-bar v2-mobile-sticky-cta"
          role="region"
          aria-label="Acciones de códigos"
        >
          <button
            type="button"
            onClick={openCreateDialog}
            className="v2-primary v2-client-add-btn v2-client-add-btn--mobile"
          >
            <Plus size={17} aria-hidden="true" />
            <span>Generar código</span>
          </button>
        </div>
      )}
    </section>
  );
}
