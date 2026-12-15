import { useState, useCallback, useEffect } from 'react';
import { Client, GstRegType, GstFilingFreq } from '../../../../types';
import { socketService } from '../../../../services/socket.ts';

export type ReturnChallanStatus = 'Pending' | 'Challan' | 'Challan Paid' | 'Filed';

export interface FilingStatus {
  remark?: string;
  r1: boolean;
  r3b: boolean | ReturnChallanStatus;
  cmp08?: boolean | ReturnChallanStatus;
}

export const getStatusLabel = (val: boolean | string | undefined): ReturnChallanStatus => {
  if (val === true || val === 'Filed') return 'Filed';
  if (val === 'Challan Paid') return 'Challan Paid';
  if (val === 'Challan') return 'Challan';
  return 'Pending';
};

export const nextReturnChallanStatus = (current: ReturnChallanStatus): ReturnChallanStatus => {
  if (current === 'Pending') return 'Challan';
  if (current === 'Challan') return 'Challan Paid';
  if (current === 'Challan Paid') return 'Filed';
  return 'Pending';
};

export const RETURN_CHALLAN_STATUS_META: Record<ReturnChallanStatus, {
  label: string;
  shortLabel: string;
  pillClass: string;
  dotClass: string;
}> = {
  Pending: {
    label: 'Pending',
    shortLabel: 'Pend',
    pillClass: 'bg-amber-50 text-amber-700 border-amber-200/80 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800/80 hover:bg-amber-100/80',
    dotClass: 'bg-amber-500',
  },
  Challan: {
    label: 'Pending Challan',
    shortLabel: 'P.Chal',
    pillClass: 'bg-purple-50 text-purple-700 border-purple-200/80 dark:bg-purple-950/40 dark:text-purple-300 dark:border-purple-800/80 hover:bg-purple-100/80',
    dotClass: 'bg-purple-500',
  },
  'Challan Paid': {
    label: 'Challan Paid',
    shortLabel: 'Paid',
    pillClass: 'bg-cyan-50 text-cyan-700 border-cyan-200/80 dark:bg-cyan-950/40 dark:text-cyan-300 dark:border-cyan-800/80 hover:bg-cyan-100/80',
    dotClass: 'bg-cyan-500',
  },
  Filed: {
    label: 'Filed',
    shortLabel: 'Filed',
    pillClass: 'bg-emerald-50 text-emerald-700 border-emerald-200/80 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800/80 hover:bg-emerald-100/80',
    dotClass: 'bg-emerald-500',
  },
};

export const RETURN_CHALLAN_FILTER_OPTIONS: Array<{ value: 'All' | ReturnChallanStatus; label: string }> = [
  { value: 'All', label: 'All' },
  { value: 'Filed', label: 'Filed' },
  { value: 'Challan Paid', label: 'Challan Paid' },
  { value: 'Challan', label: 'Pending Challan' },
  { value: 'Pending', label: 'Pending' },
];

const STORAGE_KEY_DEFAULT = 'clientify_monthly_filing_v3';
const STORAGE_KEY_DATES_DEFAULT = 'clientify_monthly_due_dates_v1';

export const FULL_YEAR_VAL = 'Full Year (Summary)';

export const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June', 
  'July', 'August', 'September', 'October', 'November', 'December'
];

export const FY_MONTHS = [
  'April', 'May', 'June', 'July', 'August', 'September', 
  'October', 'November', 'December', 'January', 'February', 'March'
];

export const FY_QUARTERS = [
  'April-June (Q1)',
  'July-September (Q2)',
  'October-December (Q3)',
  'January-March (Q4)'
];

const getDynamicYears = () => {
  const startYear = 2017; // GST launched in India July 2017 (FY 2017-18)
  const now = new Date();
  const currentYear = now.getFullYear();
  const currentMonth = now.getMonth();
  const latestStartYear = currentMonth >= 3 ? currentYear + 1 : currentYear;
  const list = [];
  for (let y = startYear; y <= latestStartYear; y++) {
    list.push(`${y}-${(y + 1).toString().slice(-2)}`);
  }
  return list.reverse();
};

export const YEARS = getDynamicYears();
export const QUARTERS = [...FY_QUARTERS];

export const parseDateString = (dateStr?: string): Date | null => {
  if (!dateStr || typeof dateStr !== 'string' || !dateStr.trim()) return null;
  const str = dateStr.trim();
  
  // Format DD/MM/YYYY or DD-MM-YYYY or DD.MM.YYYY
  const ddmmyyyyMatch = str.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
  if (ddmmyyyyMatch) {
    const day = parseInt(ddmmyyyyMatch[1], 10);
    const month = parseInt(ddmmyyyyMatch[2], 10) - 1;
    const year = parseInt(ddmmyyyyMatch[3], 10);
    const d = new Date(year, month, day);
    return isNaN(d.getTime()) ? null : d;
  }

  // Format YYYY-MM-DD or YYYY/MM/DD
  const yyyymmddMatch = str.match(/^(\d{4})[/.-](\d{1,2})[/.-](\d{1,2})/);
  if (yyyymmddMatch) {
    const year = parseInt(yyyymmddMatch[1], 10);
    const month = parseInt(yyyymmddMatch[2], 10) - 1;
    const day = parseInt(yyyymmddMatch[3], 10);
    const d = new Date(year, month, day);
    return isNaN(d.getTime()) ? null : d;
  }

  // Format YYYY-MM or YYYY/MM (e.g. "2019-05")
  const yyyymmMatch = str.match(/^(\d{4})[/.-](\d{1,2})$/);
  if (yyyymmMatch) {
    const year = parseInt(yyyymmMatch[1], 10);
    const month = parseInt(yyyymmMatch[2], 10) - 1;
    const d = new Date(year, month, 1);
    return isNaN(d.getTime()) ? null : d;
  }

  // Format MM/YYYY or MM-YYYY (e.g. "05/2019")
  const mmyyyyMatch = str.match(/^(\d{1,2})[/.-](\d{4})$/);
  if (mmyyyyMatch) {
    const month = parseInt(mmyyyyMatch[1], 10) - 1;
    const year = parseInt(mmyyyyMatch[2], 10);
    const d = new Date(year, month, 1);
    return isNaN(d.getTime()) ? null : d;
  }

  const d = new Date(str);
  return isNaN(d.getTime()) ? null : d;
};

/**
 * HELPER: Convert FY + Month Name to a comparable Date object (1st of month)
 */
export const periodToDate = (fy: string, monthName: string) => {
  if (!fy) return new Date();
  const [startYearStr] = fy.split('-');
  let year = parseInt(startYearStr, 10);
  if (isNaN(year)) year = new Date().getFullYear();

  const mn = (monthName || '').trim().toLowerCase();

  // If a quarter string is passed (e.g. "April-June (Q1)", "Q1", etc.)
  if (mn.includes('q1') || (mn.includes('apr') && mn.includes('jun'))) {
    return new Date(year, 5, 1); // June (end of Q1)
  }
  if (mn.includes('q2') || (mn.includes('jul') && mn.includes('sep'))) {
    return new Date(year, 8, 1); // September (end of Q2)
  }
  if (mn.includes('q3') || (mn.includes('oct') && mn.includes('dec'))) {
    return new Date(year, 11, 1); // December (end of Q3)
  }
  if (mn.includes('q4') || (mn.includes('jan') && mn.includes('mar'))) {
    return new Date(year + 1, 2, 1); // March (end of Q4)
  }

  const monthIdx = MONTHS.findIndex(m => m.toLowerCase() === mn);
  if (monthIdx >= 0) {
    if (monthIdx >= 0 && monthIdx <= 2) {
      year += 1;
    }
    return new Date(year, monthIdx, 1);
  }

  return new Date(year, 3, 1); // fallback April
};

/**
 * CORE LOGIC: Determines if a client should be shown in a specific filing period
 */
export const isClientVisibleInPeriod = (client: Client, selectedYear: string, selectedMonth: string): boolean => {
  if (!client || !client.gstProfile) return false;
  
  // 1. Client Status Check: Only show active clients in return pages (hide Inactive / Litigation / Suspended)
  if (client.status !== 'Active' && client.status !== 'Active Filing') {
    return false;
  }

  const periodDate = periodToDate(selectedYear, selectedMonth);
  
  // 2. Check Registration Date - Only show from registration month onwards
  const regDateStr = client.gstProfile.regDate || (client as any).regDate;
  if (regDateStr && typeof regDateStr === 'string' && regDateStr.trim() !== "") {
    const parsedReg = parseDateString(regDateStr);
    if (parsedReg) {
      const regMonthStart = new Date(parsedReg.getFullYear(), parsedReg.getMonth(), 1);
      if (periodDate < regMonthStart) return false;
    }
  }

  // 3. Check Cancellation / Suspension Date - Hide from that cancellation month onwards
  const cancelDateStr = client.gstProfile.cancelDate || (client as any).cancelDate;
  const status = client.gstProfile.gstStatus;
  if (cancelDateStr && typeof cancelDateStr === 'string' && cancelDateStr.trim() !== "") {
    const parsedCancel = parseDateString(cancelDateStr);
    if (parsedCancel) {
      const cancelMonthStart = new Date(parsedCancel.getFullYear(), parsedCancel.getMonth(), 1);
      // When registration is cancelled, hide from that cancellation month onwards
      if (periodDate >= cancelMonthStart) return false;
    }
  } else if (status === 'Closed' || status === 'Cancelled') {
    return false;
  }

  return true;
};

/**
 * CORE LOGIC: For Annual Returns
 */
export const isClientVisibleInFY = (client: Client, fy: string): boolean => {
  if (!client || !client.gstProfile) return false;

  // 1. Client Status Check: Only show active clients in annual return pages (hide Inactive / Litigation / Suspended)
  if (client.status !== 'Active' && client.status !== 'Active Filing') {
    return false;
  }

  if (!fy) return true;

  const [startYearStr] = fy.split('-');
  const startYear = parseInt(startYearStr, 10);
  if (isNaN(startYear)) return true;

  const fyStart = new Date(startYear, 3, 1); // April 1st
  const fyEnd = new Date(startYear + 1, 2, 31, 23, 59, 59); // March 31st

  // 2. Check Registration Date
  const regDateStr = client.gstProfile.regDate || (client as any).regDate;
  if (regDateStr && typeof regDateStr === 'string' && regDateStr.trim() !== "") {
    const parsedReg = parseDateString(regDateStr);
    if (parsedReg) {
      if (parsedReg > fyEnd) return false;
    }
  }

  // 3. Check Cancellation / Suspension Date
  const cancelDateStr = client.gstProfile.cancelDate || (client as any).cancelDate;
  const status = client.gstProfile.gstStatus;
  if (cancelDateStr && typeof cancelDateStr === 'string' && cancelDateStr.trim() !== "") {
    const parsedCancel = parseDateString(cancelDateStr);
    if (parsedCancel) {
      const cancelMonthStart = new Date(parsedCancel.getFullYear(), parsedCancel.getMonth(), 1);
      if (cancelMonthStart <= fyStart) return false;
    }
  } else if (status === 'Closed' || status === 'Cancelled') {
    return false;
  }

  return true;
};

export interface PeriodSchemeInfo {
  regType: GstRegType;
  filingFreq: GstFilingFreq;
}

/**
 * CORE LOGIC: Determine the effective scheme and filing frequency for a client in a specific period
 */
export const getClientSchemeForPeriod = (
  client: Client,
  selectedYear: string,
  selectedMonth: string
): PeriodSchemeInfo => {
  const defaultScheme: PeriodSchemeInfo = {
    regType: client.gstProfile?.regType || 'Regular',
    filingFreq: client.gstProfile?.filingFreq || 'Monthly'
  };

  const history = client.gstProfile?.filingHistory || client.filingHistory;
  if (!history || !Array.isArray(history) || history.length === 0) {
    return defaultScheme;
  }

  const periodDate = periodToDate(selectedYear, selectedMonth);

  const sorted = [...history]
    .filter(h => h.startDate && h.startDate.trim() !== '')
    .sort((a, b) => {
      const da = parseDateString(a.startDate)?.getTime() || 0;
      const db = parseDateString(b.startDate)?.getTime() || 0;
      return da - db;
    });

  if (sorted.length === 0) return defaultScheme;

  for (const entry of sorted) {
    const start = parseDateString(entry.startDate);
    if (!start) continue;

    const startMonth = new Date(start.getFullYear(), start.getMonth(), 1);
    let endMonth: Date | null = null;
    if (entry.endDate && entry.endDate.trim() !== '') {
      const end = parseDateString(entry.endDate);
      if (end) {
        endMonth = new Date(end.getFullYear(), end.getMonth(), 1);
      }
    }

    if (periodDate >= startMonth && (!endMonth || periodDate <= endMonth)) {
      return {
        regType: entry.regType,
        filingFreq: entry.filingFreq
      };
    }
  }

  // If periodDate is earlier than the earliest history entry, return earliest entry's scheme
  const earliest = sorted[0];
  const earliestStart = parseDateString(earliest.startDate);
  if (earliestStart) {
    const earliestMonth = new Date(earliestStart.getFullYear(), earliestStart.getMonth(), 1);
    if (periodDate < earliestMonth) {
      return {
        regType: earliest.regType,
        filingFreq: earliest.filingFreq
      };
    }
  }

  // If periodDate is after the latest history entry, return latest entry's scheme
  const latest = sorted[sorted.length - 1];
  if (latest) {
    return {
      regType: latest.regType,
      filingFreq: latest.filingFreq
    };
  }

  return defaultScheme;
};

/**
 * Checks if a client was in a target scheme/frequency for ANY visible month in the FY
 */
export const hasClientSchemeInFY = (
  client: Client,
  fy: string,
  targetRegType: GstRegType,
  targetFilingFreq?: GstFilingFreq
): boolean => {
  if (!client || !client.gstProfile) return false;
  return FY_MONTHS.some(m => {
    if (!isClientVisibleInPeriod(client, fy, m)) return false;
    const scheme = getClientSchemeForPeriod(client, fy, m);
    if (scheme.regType !== targetRegType) return false;
    if (targetFilingFreq && scheme.filingFreq !== targetFilingFreq) return false;
    return true;
  });
};

export const getDefaultPeriod = () => {
  const now = new Date();
  const m = now.getMonth();
  const calYear = now.getFullYear();
  const getFY = (month: number, year: number) => {
    if (month >= 3) return `${year}-${(year + 1).toString().slice(-2)}`;
    return `${year - 1}-${year.toString().slice(-2)}`;
  };
  let prevMonthIdx = m - 1;
  let mYear = calYear;
  if (prevMonthIdx < 0) { prevMonthIdx = 11; mYear = calYear - 1; }
  
  let qIdx;
  let prevQMonth;
  let prevQYear = calYear;
  if (m >= 0 && m <= 2) {
    qIdx = 2; // Oct-Dec (Q3)
    prevQMonth = 9;
    prevQYear = calYear - 1;
  } else if (m >= 3 && m <= 5) {
    qIdx = 3; // Jan-Mar (Q4)
    prevQMonth = 0;
  } else if (m >= 6 && m <= 8) {
    qIdx = 0; // Apr-Jun (Q1)
    prevQMonth = 3;
  } else {
    qIdx = 1; // Jul-Sep (Q2)
    prevQMonth = 6;
  }

  const monthFY = getFY(prevMonthIdx, mYear);
  const quarterFY = getFY(prevQMonth, prevQYear);
  return { 
    month: MONTHS[prevMonthIdx], 
    quarter: FY_QUARTERS[qIdx],
    year: monthFY,
    quarterYear: quarterFY
  };
};

import { api } from '../../../../services/api';

export const useMonthlyFilingLogic = (
  selectedYear: string, 
  selectedMonth: string, 
  customKey?: string,
  initialData?: Record<string, Record<string, FilingStatus>>,
  initialDates?: Record<string, string>
) => {
  const storageKey = customKey || STORAGE_KEY_DEFAULT;
  const storageKeyDates = customKey ? `${customKey}_dates` : STORAGE_KEY_DATES_DEFAULT;

  const [allData, setAllData] = useState<Record<string, Record<string, FilingStatus>>>(initialData || {});
  const [dueDates, setDueDates] = useState<Record<string, string>>(initialDates || {});
  const [isDataLoaded, setIsDataLoaded] = useState(!!initialData);

  useEffect(() => {
    if (initialData) setAllData(initialData);
    if (initialDates) setDueDates(initialDates);
    if (initialData || initialDates) setIsDataLoaded(true);
  }, [initialData, initialDates]);

  useEffect(() => {
    if (initialData) return;
    const load = async () => {
      try {
        const [data, dates] = await Promise.all([
          api.getAppData(storageKey),
          api.getAppData(storageKeyDates)
        ]);
        if (data) setAllData(data);
        if (dates) setDueDates(dates);
      } catch (err) {
        console.error('Failed to load filing data', err);
      } finally {
        setIsDataLoaded(true);
      }
    };
    load();
    const syncHandler = () => load();
    window.addEventListener('clientify_db_change', syncHandler);
    return () => window.removeEventListener('clientify_db_change', syncHandler);
  }, [storageKey, storageKeyDates, initialData]);

  const toggleStatus = useCallback((clientId: string, type: 'r1' | 'r3b' | 'cmp08', customPeriod?: string) => {
    const periodKey = customPeriod || `${selectedYear}_${selectedMonth}`;
    
    // Calculate new value outside of state setter to prevent multi-triggering in React StrictMode
    const periodData = allData[periodKey] || {};
    const clientData = periodData[clientId] || { r1: false, r3b: 'Pending', cmp08: 'Pending' };
    
    let newVal: boolean | string;
    if (type === 'r3b' || type === 'cmp08') {
      const currentLabel = getStatusLabel((clientData as any)[type]);
      newVal = nextReturnChallanStatus(currentLabel);
    } else {
      newVal = !(clientData as any)[type];
    }

    // Optimistically update local state
    setAllData(prev => {
      const pData = { ...(prev[periodKey] || {}) };
      const cData = { ...(pData[clientId] || { r1: false, r3b: 'Pending', cmp08: 'Pending' }) };
      (cData as any)[type] = newVal;
      pData[clientId] = cData;
      return { ...prev, [periodKey]: pData };
    });

    // Make API request without duplicate socket emit
    api.patchAppData(storageKey, { [`data.${periodKey}.${clientId}.${type}`]: newVal })
      .catch(err => {
        console.error('Failed to save filing data', err);
      });
  }, [selectedYear, selectedMonth, storageKey, allData]);

  const getStatus = useCallback((clientId: string, customPeriod?: string): any => {
    const periodKey = customPeriod || `${selectedYear}_${selectedMonth}`;
    return (allData[periodKey] || {})[clientId] || { r1: false, r3b: false, cmp08: false };
  }, [allData, selectedYear, selectedMonth]);

  const updateDueDate = (val: string) => {
    const key = `${selectedYear}_${selectedMonth}`;
    const next = { ...dueDates, [key]: val };
    setDueDates(next);
    api.patchAppData(storageKeyDates, { [`data.${key}`]: val })
      .catch(err => console.error('Failed to save due dates', err));
  };

  const updateRemark = useCallback((clientId: string, val: string, customPeriod?: string) => {
    const periodKey = customPeriod || `${selectedYear}_${selectedMonth}`;
    
    setAllData(prev => {
      const pData = { ...(prev[periodKey] || {}) };
      const cData = { ...(pData[clientId] || { r1: false, r3b: false, cmp08: false }), remark: val };
      pData[clientId] = cData;
      return { ...prev, [periodKey]: pData };
    });

    api.patchAppData(storageKey, { [`data.${periodKey}.${clientId}.remark`]: val })
      .catch(err => console.error('Failed to save remark', err));
  }, [selectedYear, selectedMonth, storageKey]);

  const getDueDate = () => dueDates[`${selectedYear}_${selectedMonth}`] || '';

  const applyBulkPeriodStatuses = useCallback(async (
    updates: Array<{ periodKey: string; clientId: string; patch: Partial<FilingStatus> }>
  ) => {
    if (!updates || updates.length === 0) return;

    setAllData(prev => {
      const next = { ...prev };
      for (const { periodKey, clientId, patch } of updates) {
        const pData = { ...(next[periodKey] || {}) };
        const existing = pData[clientId] || { r1: false, r3b: 'Pending', cmp08: 'Pending' };
        pData[clientId] = { ...existing, ...patch };
        next[periodKey] = pData;
      }
      return next;
    });

    const dbUpdates: Record<string, any> = {};
    for (const { periodKey, clientId, patch } of updates) {
      if (patch.r1 !== undefined) dbUpdates[`data.${periodKey}.${clientId}.r1`] = patch.r1;
      if (patch.r3b !== undefined) dbUpdates[`data.${periodKey}.${clientId}.r3b`] = patch.r3b;
      if (patch.cmp08 !== undefined) dbUpdates[`data.${periodKey}.${clientId}.cmp08`] = patch.cmp08;
    }
    if (Object.keys(dbUpdates).length > 0) {
      await api.patchAppData(storageKey, dbUpdates);
    }
  }, [storageKey]);

  return { getStatus, toggleStatus, applyBulkPeriodStatuses, updateRemark, updateDueDate, getDueDate, isDataLoaded };
};