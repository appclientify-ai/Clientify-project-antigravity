import { socketService } from '../../../services/socket.ts';
import { useState, useCallback, useEffect, useRef } from 'react';
import { api } from '../../../services/api';
import { Client } from '../../../types';
import { computeGstr9EnrollmentPlan, makeGstr9FyConfigKey } from '../../../shared/gstPortalParser';

export interface GSTR9FilingStatus {
  remark?: string;
  gstr9: boolean;
  gstr9c: boolean;
  gstr9Date?: string;
  gstr9cDate?: string;
}

export interface GSTR9ConfigEntry {
  gstr9Applicable?: boolean;
  gstr9cApplicable: boolean;
  turnover?: number;
  turnoverSlab?: string;
  turnoverSource?: string;
  turnoverUpdatedAt?: string;
  excludedFromAutoAdd?: boolean;
}

const STORAGE_KEY_DATA = 'clientify_gstr9_filing_data_v2';
const STORAGE_KEY_WATCHLIST = 'clientify_gstr9_watchlist_v2';
const STORAGE_KEY_CONFIG = 'clientify_gstr9_config_v2';
const STORAGE_KEY_DATES = 'clientify_gstr9_due_dates_v2';

export const useGSTR9Logic = (
  selectedYear: string,
  initialWatchlist?: Record<string, string[]>,
  initialConfig?: Record<string, GSTR9ConfigEntry>,
  initialFilingData?: Record<string, Record<string, GSTR9FilingStatus>>,
  initialDueDates?: Record<string, string>
) => {
  const [watchlist, setWatchlist] = useState<Record<string, string[]>>(initialWatchlist || {});
  const [config, setConfig] = useState<Record<string, GSTR9ConfigEntry>>(() => {
    try {
      const localRaw = localStorage.getItem(STORAGE_KEY_CONFIG);
      const localParsed = localRaw ? JSON.parse(localRaw) : {};
      return { ...(localParsed || {}), ...(initialConfig || {}) };
    } catch {
      return initialConfig || {};
    }
  });
  const [filingData, setFilingData] = useState<Record<string, Record<string, GSTR9FilingStatus>>>(initialFilingData || {});
  const [dueDates, setDueDates] = useState<Record<string, string>>(initialDueDates || {});
  const [isDataLoaded, setIsDataLoaded] = useState(!!initialWatchlist || !!initialFilingData);
  const pendingConfigWritesRef = useRef<Record<string, GSTR9ConfigEntry>>({});

  const initialWatchlistStr = JSON.stringify(initialWatchlist);
  const initialConfigStr = JSON.stringify(initialConfig);
  const initialFilingDataStr = JSON.stringify(initialFilingData);
  const initialDueDatesStr = JSON.stringify(initialDueDates);

  useEffect(() => {
    if (initialWatchlist) setWatchlist(initialWatchlist);
    if (initialConfig) {
      setConfig(prev => {
        const merged = { ...prev, ...initialConfig, ...pendingConfigWritesRef.current };
        try {
          localStorage.setItem(STORAGE_KEY_CONFIG, JSON.stringify(merged));
        } catch {}
        return merged;
      });
    }
    if (initialFilingData) setFilingData(initialFilingData);
    if (initialDueDates) setDueDates(initialDueDates);
    if (initialWatchlist || initialFilingData) setIsDataLoaded(true);
  }, [initialWatchlistStr, initialConfigStr, initialFilingDataStr, initialDueDatesStr]);

  useEffect(() => {
    if (initialWatchlist || initialFilingData) return;
    const load = async () => {
      try {
        const [w, c, f, d] = await Promise.all([
          api.getAppData(STORAGE_KEY_WATCHLIST),
          api.getAppData(STORAGE_KEY_CONFIG),
          api.getAppData(STORAGE_KEY_DATA),
          api.getAppData(STORAGE_KEY_DATES)
        ]);
        if (w) setWatchlist(w);
        if (c) {
          setConfig(prev => {
            const merged = { ...prev, ...c, ...pendingConfigWritesRef.current };
            try {
              localStorage.setItem(STORAGE_KEY_CONFIG, JSON.stringify(merged));
            } catch {}
            return merged;
          });
        }
        if (f) setFilingData(f);
        if (d) setDueDates(d);
      } catch (err) {
        console.error(err);
      } finally {
        setIsDataLoaded(true);
      }
    };
    load();
    const syncHandler = () => load();
    window.addEventListener('clientify_db_change', syncHandler);
    return () => window.removeEventListener('clientify_db_change', syncHandler);
  }, [initialWatchlist, initialFilingData]);

  const persistConfigPatch = useCallback((entries: Record<string, GSTR9ConfigEntry>) => {
    pendingConfigWritesRef.current = { ...pendingConfigWritesRef.current, ...entries };
    setConfig(prev => {
      const next = { ...prev, ...entries };
      try {
        localStorage.setItem(STORAGE_KEY_CONFIG, JSON.stringify(next));
      } catch {}
      return next;
    });
    const patchPayload: Record<string, any> = {};
    Object.entries(entries).forEach(([k, v]) => {
      patchPayload[`data.${k}`] = v;
    });
    api.patchAppData(STORAGE_KEY_CONFIG, patchPayload).catch(console.error);
  }, []);

  const toggleStatus = useCallback((clientId: string, type: 'gstr9' | 'gstr9c') => {
    const yearData = filingData[selectedYear] || {};
    const clientData = { ...(yearData[clientId] || { gstr9: false, gstr9c: false }) };
    
    clientData[type] = !clientData[type];
    
    const dateKey = type === 'gstr9' ? 'gstr9Date' : 'gstr9cDate';
    if (clientData[type]) {
      clientData[dateKey] = new Date().toISOString().split('T')[0];
    } else {
      delete clientData[dateKey];
    }
    
    setFilingData(prev => {
      const yData = { ...(prev[selectedYear] || {}) };
      yData[clientId] = clientData;
      return { ...prev, [selectedYear]: yData };
    });

    api.patchAppData(STORAGE_KEY_DATA, { [`data.${selectedYear}.${clientId}`]: clientData })
      .catch(console.error);
  }, [filingData, selectedYear]);

  const getStatus = useCallback((clientId: string): GSTR9FilingStatus => {
    return (filingData[selectedYear] || {})[clientId] || { gstr9: false, gstr9c: false };
  }, [filingData, selectedYear]);

  const getConfigEntry = useCallback(
    (clientId: string): GSTR9ConfigEntry | undefined => {
      const fyKey = makeGstr9FyConfigKey(selectedYear, clientId);
      return config[fyKey] ?? config[clientId];
    },
    [config, selectedYear]
  );

  const addToWatchlist = useCallback(
    (clientId: string, is9CApplicableFlag: boolean, turnoverMeta?: Omit<GSTR9ConfigEntry, 'gstr9cApplicable'>) => {
      setWatchlist(prev => {
        const current = prev[selectedYear] || [];
        if (current.includes(clientId)) return prev;
        const nextList = [...current, clientId];
        const next = { ...prev, [selectedYear]: nextList };
        api.patchAppData(STORAGE_KEY_WATCHLIST, { [`data.${selectedYear}`]: nextList })
          .catch(console.error);
        return next;
      });
      const prevEntry = config[makeGstr9FyConfigKey(selectedYear, clientId)] || config[clientId] || { gstr9cApplicable: true };
      const entry: GSTR9ConfigEntry = {
        ...prevEntry,
        ...(turnoverMeta || {}),
        gstr9Applicable: turnoverMeta?.gstr9Applicable ?? true,
        gstr9cApplicable: is9CApplicableFlag,
        excludedFromAutoAdd: false,
      };
      persistConfigPatch({
        [makeGstr9FyConfigKey(selectedYear, clientId)]: entry,
        [clientId]: entry,
      });
    },
    [selectedYear, config, persistConfigPatch]
  );

  const update9CApplicability = useCallback(
    (clientId: string, isApplicable: boolean, turnoverMeta?: Omit<GSTR9ConfigEntry, 'gstr9cApplicable'>) => {
      const prevEntry = config[makeGstr9FyConfigKey(selectedYear, clientId)] || config[clientId] || { gstr9cApplicable: true };
      const entry: GSTR9ConfigEntry = {
        ...prevEntry,
        ...(turnoverMeta || {}),
        gstr9cApplicable: isApplicable,
      };
      persistConfigPatch({
        [makeGstr9FyConfigKey(selectedYear, clientId)]: entry,
        [clientId]: entry,
      });
    },
    [selectedYear, config, persistConfigPatch]
  );

  const updateTurnoverConfig = useCallback(
    (clientId: string, turnoverMeta: Omit<GSTR9ConfigEntry, 'gstr9cApplicable'>, autoSet9C?: boolean) => {
      const prevEntry = config[makeGstr9FyConfigKey(selectedYear, clientId)] || config[clientId] || { gstr9cApplicable: true };
      const nextApplicable =
        typeof autoSet9C === 'boolean'
          ? autoSet9C
          : typeof turnoverMeta.turnover === 'number'
            ? turnoverMeta.turnover > 50000000
            : prevEntry.gstr9cApplicable;
      const entry: GSTR9ConfigEntry = {
        ...prevEntry,
        ...turnoverMeta,
        gstr9cApplicable: nextApplicable,
      };
      persistConfigPatch({
        [makeGstr9FyConfigKey(selectedYear, clientId)]: entry,
        [clientId]: entry,
      });
    },
    [selectedYear, config, persistConfigPatch]
  );

  const removeFromWatchlist = (clientId: string) => {
    const affectedYears: string[] = [];
    setWatchlist(prev => {
      const next: Record<string, string[]> = {};
      Object.keys(prev).forEach(year => {
        if ((prev[year] || []).includes(clientId)) affectedYears.push(year);
        next[year] = prev[year].filter(id => id !== clientId);
      });
      api.patchAppData(STORAGE_KEY_WATCHLIST, { "data": next })
        .catch(console.error);
      return next;
    });
    const targets = affectedYears.length > 0 ? affectedYears : [selectedYear];
    const exclusionPatch: Record<string, GSTR9ConfigEntry> = {};
    targets.forEach(yr => {
      const fyKey = makeGstr9FyConfigKey(yr, clientId);
      const prevEntry = config[fyKey] || { gstr9cApplicable: true };
      exclusionPatch[fyKey] = {
        ...prevEntry,
        excludedFromAutoAdd: true,
      };
    });
    persistConfigPatch(exclusionPatch);
  };

  const autoEnrollAbove2CrForSelectedYear = useCallback(
    (clients: Client[]): number => {
      if (!isDataLoaded || !Array.isArray(clients) || clients.length === 0) return 0;
      const addedIds: string[] = [];
      let mergedWatchlistForYear = [...(watchlist[selectedYear] || [])];
      const mergedConfigPatch: Record<string, GSTR9ConfigEntry> = {};

      for (const client of clients) {
        const plan = computeGstr9EnrollmentPlan(
          client,
          { [selectedYear]: mergedWatchlistForYear },
          { ...config, ...mergedConfigPatch },
          { targetFys: [selectedYear], respectManualRemoval: true }
        );
        if (plan.watchlistPatch[selectedYear]) {
          mergedWatchlistForYear = plan.watchlistPatch[selectedYear];
          addedIds.push(client.id);
        }
        Object.assign(mergedConfigPatch, plan.configPatch);
      }

      if (addedIds.length > 0) {
        setWatchlist(prev => ({ ...prev, [selectedYear]: mergedWatchlistForYear }));
        api.patchAppData(STORAGE_KEY_WATCHLIST, { [`data.${selectedYear}`]: mergedWatchlistForYear })
          .catch(console.error);
      }
      if (Object.keys(mergedConfigPatch).length > 0) {
        persistConfigPatch(mergedConfigPatch);
      }
      return addedIds.length;
    },
    [isDataLoaded, watchlist, config, selectedYear, persistConfigPatch]
  );

  const is9CApplicable = useCallback(
    (clientId: string) => {
      const fyEntry = config[makeGstr9FyConfigKey(selectedYear, clientId)];
      if (fyEntry !== undefined) return fyEntry.gstr9cApplicable;
      return config[clientId]?.gstr9cApplicable ?? true;
    },
    [config, selectedYear]
  );

  const hasFilingInYear = useCallback((clientId: string, year: string) => {
    const data = filingData[year]?.[clientId];
    return data && (data.gstr9 || data.gstr9c);
  }, [filingData]);

  const updateRemark = useCallback((clientId: string, val: string) => {
    setFilingData(prev => {
      const yData = { ...(prev[selectedYear] || {}) };
      const cData = { ...(yData[clientId] || { gstr9: false, gstr9c: false }), remark: val };
      yData[clientId] = cData;
      return { ...prev, [selectedYear]: yData };
    });

    api.patchAppData(STORAGE_KEY_DATA, { [`data.${selectedYear}.${clientId}.remark`]: val })
      .catch(console.error);
  }, [selectedYear]);

  const updateDueDate = (val: string) => {
    const next = { ...dueDates, [selectedYear]: val };
    setDueDates(next);
    api.patchAppData(STORAGE_KEY_DATES, { [`data.${selectedYear}`]: val })
      .catch(console.error);
  };

  const getDueDate = () => dueDates[selectedYear] || '';

  const setAnnualStatuses = useCallback(async (
    clientId: string,
    patch: { gstr9?: boolean; gstr9Date?: string; gstr9c?: boolean; gstr9cDate?: string }
  ) => {
    const yearData = filingData[selectedYear] || {};
    const prevClient = yearData[clientId] || { gstr9: false, gstr9c: false };
    const clientData: GSTR9FilingStatus = { ...prevClient };

    if (patch.gstr9 !== undefined) {
      clientData.gstr9 = patch.gstr9;
      if (patch.gstr9) {
        clientData.gstr9Date = patch.gstr9Date || prevClient.gstr9Date || new Date().toISOString().split('T')[0];
      } else {
        delete clientData.gstr9Date;
      }
    }
    if (patch.gstr9c !== undefined) {
      clientData.gstr9c = patch.gstr9c;
      if (patch.gstr9c) {
        clientData.gstr9cDate = patch.gstr9cDate || prevClient.gstr9cDate || new Date().toISOString().split('T')[0];
      } else {
        delete clientData.gstr9cDate;
      }
    }

    setFilingData(prev => {
      const yData = { ...(prev[selectedYear] || {}) };
      yData[clientId] = clientData;
      return { ...prev, [selectedYear]: yData };
    });

    await api.patchAppData(STORAGE_KEY_DATA, { [`data.${selectedYear}.${clientId}`]: clientData });
  }, [filingData, selectedYear]);

  return { 
    getStatus, toggleStatus, setAnnualStatuses, updateRemark, watchlist, addToWatchlist, 
    update9CApplicability, updateTurnoverConfig, getConfigEntry, removeFromWatchlist, 
    autoEnrollAbove2CrForSelectedYear, hasFilingInYear, is9CApplicable, updateDueDate, 
    getDueDate, filingData, isDataLoaded 
  };
};