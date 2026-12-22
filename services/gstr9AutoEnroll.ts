import { Client, GstFyTurnoverInfo } from '../types';
import { api } from './api';
import {
  computeGstr9EnrollmentPlan,
  evaluateFyTurnoverApplicability,
  formatInrTurnoverCompact,
  normalizeGstFinancialYear,
  resolveFyTurnoverEligibility,
} from '../shared/gstPortalParser';

export const GSTR9_WATCHLIST_STORAGE_KEY = 'clientify_gstr9_watchlist_v2';
export const GSTR9_CONFIG_STORAGE_KEY = 'clientify_gstr9_config_v2';

export interface SyncGstr9TurnoverOptions {
  targetFys?: string[];
  respectManualRemoval?: boolean;
  updateAllEligibleConfig?: boolean;
}

export interface SyncGstr9TurnoverResult {
  autoAddedFys: string[];
  updatedFys: string[];
  watchlistPatch: Record<string, string[]>;
  configPatch: Record<string, any>;
}

/**
 * Syncs a client's eligible FY turnover figures into GSTR-9 Watchlist (> ₹2 Cr auto-add)
 * and GSTR-9/9C Config (> ₹5 Cr sets 9C mandatory, <= ₹5 Cr sets 9C N/A).
 */
export async function syncClientTurnoverToGstr9(
  client: Client | null | undefined,
  options: SyncGstr9TurnoverOptions = {}
): Promise<SyncGstr9TurnoverResult> {
  if (!client?.id || !client?.gstProfile?.fyTurnovers) {
    return { autoAddedFys: [], updatedFys: [], watchlistPatch: {}, configPatch: {} };
  }
  const fyKeys = Object.keys(client.gstProfile.fyTurnovers);
  if (fyKeys.length === 0) {
    return { autoAddedFys: [], updatedFys: [], watchlistPatch: {}, configPatch: {} };
  }

  let existingWatchlist: Record<string, string[]> = {};
  let existingConfig: Record<string, any> = {};
  try {
    const [w, c] = await Promise.all([
      api.getAppData(GSTR9_WATCHLIST_STORAGE_KEY),
      api.getAppData(GSTR9_CONFIG_STORAGE_KEY),
    ]);
    existingWatchlist = w && typeof w === 'object' ? w : {};
    existingConfig = c && typeof c === 'object' ? c : {};
  } catch {
    try {
      const localRaw = localStorage.getItem(GSTR9_CONFIG_STORAGE_KEY);
      if (localRaw) existingConfig = JSON.parse(localRaw) || {};
    } catch {}
  }

  const plan = computeGstr9EnrollmentPlan(client, existingWatchlist, existingConfig, options);

  const ops: Promise<any>[] = [];
  if (Object.keys(plan.watchlistPatch).length > 0) {
    const watchPayload: Record<string, any> = {};
    Object.entries(plan.watchlistPatch).forEach(([fy, ids]) => {
      watchPayload[`data.${fy}`] = ids;
    });
    ops.push(api.patchAppData(GSTR9_WATCHLIST_STORAGE_KEY, watchPayload).catch(console.error));
  }

  if (Object.keys(plan.configPatch).length > 0) {
    try {
      const localRaw = localStorage.getItem(GSTR9_CONFIG_STORAGE_KEY);
      const localObj = localRaw ? JSON.parse(localRaw) : {};
      localStorage.setItem(
        GSTR9_CONFIG_STORAGE_KEY,
        JSON.stringify({ ...(localObj || {}), ...(existingConfig || {}), ...plan.configPatch })
      );
    } catch {}
    const cfgPayload: Record<string, any> = {};
    Object.entries(plan.configPatch).forEach(([k, v]) => {
      cfgPayload[`data.${k}`] = v;
    });
    ops.push(api.patchAppData(GSTR9_CONFIG_STORAGE_KEY, cfgPayload).catch(console.error));
  }

  if (ops.length > 0) {
    await Promise.all(ops);
  }

  return plan;
}

export interface AppliedPortalTurnoverOutcome {
  savedClient: Client | null;
  targetFy: string;
  tvEntry: GstFyTurnoverInfo | null;
  autoAddedFys: string[];
  updatedFys: string[];
  exceeds2Cr?: boolean;
  exceeds5Cr?: boolean;
}

/**
 * Normalizes GST Portal turnover extraction output, persists eligible FY turnovers onto
 * the Client profile, and auto-enrolls FYs exceeding ₹2 Cr into GSTR-9.
 */
export async function applyPortalTurnoverExtractionToClient(
  baseClient: Client | null | undefined,
  extracted: Record<string, any>,
  fallbackInput: Record<string, any> = {},
  allClients: Client[] = []
): Promise<AppliedPortalTurnoverOutcome> {
  const targetFy = normalizeGstFinancialYear(String(fallbackInput?.targetFy || '')) || String(fallbackInput?.targetFy || '');
  const normResp = await api.normalizeGstSyncPayload(extracted, fallbackInput);
  const d = normResp?.data || {};

  const matchedClient =
    baseClient ||
    allClients.find(c => c.id === fallbackInput?.clientId) ||
    allClients.find(
      c =>
        String(c.gstProfile?.gstin || '').toUpperCase() ===
        String(d.gstin || fallbackInput?.gstin || '').toUpperCase()
    ) ||
    null;

  if (!matchedClient || !matchedClient.gstProfile) {
    return {
      savedClient: null,
      targetFy,
      tvEntry: null,
      autoAddedFys: [],
      updatedFys: [],
    };
  }

  const effReg = d.regDate || matchedClient.gstProfile.regDate || '';
  const effCancel = d.cancelDate || matchedClient.gstProfile.cancelDate || '';

  const incomingTurnovers: Record<string, GstFyTurnoverInfo> = {};
  if (d.fyTurnovers && typeof d.fyTurnovers === 'object') {
    Object.entries(d.fyTurnovers).forEach(([fyKey, rawTv]: [string, any]) => {
      const fy = normalizeGstFinancialYear(rawTv?.fy || fyKey);
      if (!fy || !resolveFyTurnoverEligibility(effReg, effCancel, fy)) return;
      const app = evaluateFyTurnoverApplicability(rawTv);
      incomingTurnovers[fy] = {
        ...rawTv,
        fy,
        ...(typeof app.exceeds2Cr === 'boolean' ? { exceeds2Cr: app.exceeds2Cr } : {}),
        ...(typeof app.exceeds5Cr === 'boolean' ? { exceeds5Cr: app.exceeds5Cr } : {}),
      };
    });
  }

  let tvEntry: GstFyTurnoverInfo | null =
    (targetFy && incomingTurnovers[targetFy]) ||
    (matchedClient.gstProfile.fyTurnovers && targetFy ? matchedClient.gstProfile.fyTurnovers[targetFy] || null : null);

  if (
    !tvEntry &&
    targetFy &&
    targetFy !== 'ALL' &&
    resolveFyTurnoverEligibility(effReg, effCancel, targetFy) &&
    (typeof d.annualTurnover === 'number' || d.aggregateTurnoverSlab)
  ) {
    const app = evaluateFyTurnoverApplicability(d.annualTurnover, d.aggregateTurnoverSlab || '');
    tvEntry = {
      fy: targetFy,
      ...(typeof d.annualTurnover === 'number' ? { amount: d.annualTurnover } : {}),
      slab: d.aggregateTurnoverSlab || formatInrTurnoverCompact(d.annualTurnover),
      ...(typeof app.exceeds2Cr === 'boolean' ? { exceeds2Cr: app.exceeds2Cr } : {}),
      ...(typeof app.exceeds5Cr === 'boolean' ? { exceeds5Cr: app.exceeds5Cr } : {}),
      source: 'GST Portal',
      fetchedAt: new Date().toISOString(),
    };
    incomingTurnovers[targetFy] = tvEntry;
  }

  const mergedTurnovers: Record<string, GstFyTurnoverInfo> = {
    ...(matchedClient.gstProfile.fyTurnovers || {}),
    ...incomingTurnovers,
  };

  let savedClient: Client = matchedClient;
  if (Object.keys(incomingTurnovers).length > 0 || (d.regDate && !matchedClient.gstProfile.regDate) || d.aggregateTurnoverSlab) {
    const toSave: Client = {
      ...matchedClient,
      gstProfile: {
        ...matchedClient.gstProfile,
        regDate: effReg,
        cancelDate: effCancel || matchedClient.gstProfile.cancelDate || '',
        aggregateTurnoverSlab:
          d.aggregateTurnoverSlab || matchedClient.gstProfile.aggregateTurnoverSlab || '',
        fyTurnovers: mergedTurnovers,
      },
    };
    savedClient = await api.saveClient(toSave);
  }

  const syncRes = await syncClientTurnoverToGstr9(savedClient, {
    ...(targetFy && targetFy !== 'ALL' ? { targetFys: [targetFy, ...Object.keys(incomingTurnovers)] } : {}),
    respectManualRemoval: false,
    updateAllEligibleConfig: true,
  });

  const tvEval = tvEntry
    ? evaluateFyTurnoverApplicability(tvEntry)
    : {};

  return {
    savedClient,
    targetFy,
    tvEntry,
    autoAddedFys: syncRes.autoAddedFys,
    updatedFys: syncRes.updatedFys,
    exceeds2Cr: tvEval.exceeds2Cr,
    exceeds5Cr: tvEval.exceeds5Cr,
  };
}
