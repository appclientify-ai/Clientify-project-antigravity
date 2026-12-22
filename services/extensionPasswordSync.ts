import { Client, GSTProfile, ITProfile } from '../types';
import { api } from './api';
import { queryClient } from '../App';
import { toast } from 'sonner';
import { triggerInAppNotification } from '../components/NotificationCenter';

export interface ExtensionPasswordUpdatePayload {
  portal: 'gst' | 'it';
  newPassword: string;
  clientId?: string;
  gstin?: string;
  pan?: string;
  username?: string;
}

const recentPasswordSaves = new Map<string, number>();

export function findMatchingClientForPortalPassword(
  clients: Client[],
  payload: Pick<ExtensionPasswordUpdatePayload, 'portal' | 'clientId' | 'gstin' | 'pan' | 'username'>
): Client | null {
  if (!Array.isArray(clients) || clients.length === 0) return null;
  const cleanId = String(payload.clientId || '').trim();
  if (cleanId) {
    const byId = clients.find(c => c.id === cleanId);
    if (byId) return byId;
  }

  const cleanUser = String(payload.username || '').trim().toLowerCase();
  if (payload.portal === 'gst') {
    const cleanGstin = String(payload.gstin || '').trim().toUpperCase();
    if (cleanGstin) {
      const byGstin = clients.find(
        c => String(c.gstProfile?.gstin || '').trim().toUpperCase() === cleanGstin
      );
      if (byGstin) return byGstin;
    }
    if (cleanUser) {
      const byUser = clients.find(
        c =>
          String(c.gstProfile?.username || '').trim().toLowerCase() === cleanUser ||
          String(c.gstProfile?.gstin || '').trim().toLowerCase() === cleanUser
      );
      if (byUser) return byUser;
    }
    return null;
  }

  const cleanPan = String(payload.pan || '').trim().toUpperCase();
  if (cleanPan) {
    const byPan = clients.find(
      c => String(c.itProfile?.pan || c.pan || '').trim().toUpperCase() === cleanPan
    );
    if (byPan) return byPan;
  }
  if (cleanUser) {
    const byUser = clients.find(
      c =>
        String(c.itProfile?.username || '').trim().toLowerCase() === cleanUser ||
        String(c.itProfile?.pan || c.pan || '').trim().toLowerCase() === cleanUser
    );
    if (byUser) return byUser;
  }
  return null;
}

export async function saveUpdatedPortalPasswordToClient(
  payload: ExtensionPasswordUpdatePayload
): Promise<Client | null> {
  const newPassword = String(payload?.newPassword || '').trim();
  if (!newPassword) return null;

  const portal: 'gst' | 'it' = payload.portal === 'it' ? 'it' : 'gst';
  const dedupeKey = [
    portal,
    payload.clientId || '',
    String(payload.gstin || '').toUpperCase(),
    String(payload.pan || '').toUpperCase(),
    String(payload.username || '').toLowerCase(),
    newPassword,
  ].join('|');

  const lastAt = recentPasswordSaves.get(dedupeKey) || 0;
  if (Date.now() - lastAt < 10000) {
    return null;
  }
  recentPasswordSaves.set(dedupeKey, Date.now());

  try {
    const clients = await api.getClients(true);
    const target = findMatchingClientForPortalPassword(clients, { ...payload, portal });
    if (!target) {
      return null;
    }

    let updatedClient: Client;
    if (portal === 'gst') {
      const curPass = String(target.gstProfile?.password || '').trim();
      const baseGst: GSTProfile = target.gstProfile || {
        gstin: String(payload.gstin || '').trim().toUpperCase(),
        username: String(payload.username || payload.gstin || '').trim(),
        gstStatus: 'Active',
        regDate: new Date().toISOString().split('T')[0],
        regType: 'Regular',
        filingFreq: 'Monthly',
        constitution: 'Proprietorship',
        stakeholders: [],
      };
      if (curPass === newPassword) {
        return target;
      }
      updatedClient = {
        ...target,
        gstProfile: {
          ...baseGst,
          ...(payload.username && !baseGst.username ? { username: payload.username } : {}),
          password: newPassword,
        },
      };
    } else {
      const curPass = String(target.itProfile?.password || '').trim();
      const baseIt: ITProfile = target.itProfile || {
        pan: String(payload.pan || target.pan || '').trim().toUpperCase(),
        category: 'Individual',
        username: String(payload.username || payload.pan || target.pan || '').trim().toUpperCase(),
        password: '',
      };
      if (curPass === newPassword) {
        return target;
      }
      updatedClient = {
        ...target,
        itProfile: {
          ...baseIt,
          ...(payload.username && !baseIt.username ? { username: payload.username } : {}),
          password: newPassword,
        },
      };
    }

    const saved = await api.saveClient(updatedClient);
    queryClient.invalidateQueries({ queryKey: ['clients'] });
    queryClient.invalidateQueries({ queryKey: ['gst_clients'] });
    queryClient.invalidateQueries({ queryKey: ['it_clients'] });
    queryClient.invalidateQueries({ queryKey: ['dashboard_summary'] });
    window.dispatchEvent(
      new CustomEvent('clientify_portal_password_updated', {
        detail: {
          clientId: saved.id,
          portal,
          gstin: saved.gstProfile?.gstin || payload.gstin || '',
          pan: saved.itProfile?.pan || saved.pan || payload.pan || '',
          username:
            (portal === 'gst' ? saved.gstProfile?.username : saved.itProfile?.username) ||
            payload.username ||
            '',
          newPassword,
          client: saved,
        },
      })
    );
    window.dispatchEvent(new Event('clientify_db_change'));

    const partyName = saved.tradeName || saved.legalName || payload.gstin || payload.pan || 'Client';
    const portalLabel = portal === 'gst' ? 'GST Portal' : 'Income Tax Portal';
    toast.success(`🔐 ${portalLabel} expired password auto-updated in Clientify for ${partyName}!`);
    triggerInAppNotification(
      `🔐 ${portalLabel} Password Updated`,
      `Expired password changed on portal & auto-saved in Clientify for ${partyName}.`,
      'success',
      portal === 'gst' ? '/gst-portfolio' : '/it-portfolio',
      'system'
    );
    return saved;
  } catch (err) {
    recentPasswordSaves.delete(dedupeKey);
    console.warn('Failed to persist updated portal password:', err);
    return null;
  }
}

export function registerExtensionPortalListeners(): () => void {
  const onMessage = (event: MessageEvent) => {
    if (event.source !== window || !event.data || typeof event.data !== 'object') return;
    const msg = event.data;

    if (msg.type === 'CLIENTIFY_EXTENSION_PASSWORD_UPDATED' && msg.newPassword) {
      saveUpdatedPortalPasswordToClient({
        portal: msg.portal === 'it' ? 'it' : 'gst',
        newPassword: String(msg.newPassword),
        clientId: msg.clientId,
        gstin: msg.gstin,
        pan: msg.pan,
        username: msg.username,
      }).catch(() => {});
      return;
    }

    if (
      (msg.type === 'CLIENTIFY_EXTENSION_RESULT' ||
        msg.type === 'CLIENTIFY_EXTENSION_NOTICE_RESULT' ||
        msg.type === 'CLIENTIFY_EXTENSION_TURNOVER_RESULT') &&
      msg.extracted?.updatedPassword
    ) {
      saveUpdatedPortalPasswordToClient({
        portal: 'gst',
        newPassword: String(msg.extracted.updatedPassword),
        clientId: msg.fallbackInput?.clientId,
        gstin: msg.extracted?.gstin || msg.fallbackInput?.gstin,
        username: msg.fallbackInput?.username,
      }).catch(() => {});
      return;
    }

    if (msg.type === 'CLIENTIFY_EXTENSION_IT_RESULT' && msg.extracted?.updatedPassword) {
      saveUpdatedPortalPasswordToClient({
        portal: 'it',
        newPassword: String(msg.extracted.updatedPassword),
        clientId: msg.fallbackInput?.clientId,
        pan: msg.extracted?.pan || msg.fallbackInput?.pan,
        username: msg.fallbackInput?.username,
      }).catch(() => {});
      return;
    }

    if (msg.type === 'CLIENTIFY_EXTENSION_LOGIN_ERROR') {
      toast.error(msg.error || 'Portal Login stopped due to Wrong ID / Password.');
      return;
    }

    if (msg.type === 'CLIENTIFY_EXTENSION_LOGIN_READY') {
      toast.success(msg.stageMessage || 'Portal Auto-Login complete! You can continue working.');
    }
  };

  window.addEventListener('message', onMessage);
  return () => window.removeEventListener('message', onMessage);
}

export const GST_SEARCH_TAXPAYER_URL = 'https://services.gst.gov.in/services/searchtp';

/**
 * Opens GST Portal Search Taxpayer page and auto-types GSTIN/ARN via Clientify Extension
 * when available, cleanly falling back to clipboard copy + window.open.
 */
export function openGstSearchTaxpayerPage(
  token?: string,
  options?: { mode?: 'gstin' | 'arn'; fallbackUrl?: string }
) {
  const cleanVal = String(token || '').trim().toUpperCase();
  const mode = options?.mode === 'arn' ? 'arn' : 'gstin';
  const targetUrl = options?.fallbackUrl || GST_SEARCH_TAXPAYER_URL;

  if (cleanVal && typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(cleanVal).catch(() => {});
  }

  const extDetected =
    typeof document !== 'undefined' && Boolean(document.documentElement?.dataset?.clientifyExtVersion);

  if (extDetected && cleanVal && targetUrl === GST_SEARCH_TAXPAYER_URL && typeof window !== 'undefined') {
    const reqId = `gst_srch_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    let settled = false;
    const onAck = (ev: MessageEvent) => {
      if (ev.source !== window || !ev.data || typeof ev.data !== 'object') return;
      if (ev.data.type === 'CLIENTIFY_EXTENSION_GST_SEARCH_ACK' && (!ev.data.requestId || ev.data.requestId === reqId)) {
        settled = true;
        window.removeEventListener('message', onAck);
        toast.success(
          mode === 'arn'
            ? `ARN (${cleanVal}) copied! Opening GST Portal...`
            : `Opening GST Search & typing GSTIN (${cleanVal})...`
        );
      } else if (
        ev.data.type === 'CLIENTIFY_EXTENSION_GST_SEARCH_ERROR' &&
        (!ev.data.requestId || ev.data.requestId === reqId)
      ) {
        settled = true;
        window.removeEventListener('message', onAck);
        toast.success(mode === 'arn' ? 'ARN Copied!' : 'GSTIN Copied!');
        window.open(targetUrl, '_blank');
      }
    };
    window.addEventListener('message', onAck);
    window.postMessage(
      {
        type: 'CLIENTIFY_EXTENSION_OPEN_GST_SEARCH',
        requestId: reqId,
        payload: {
          gstin: cleanVal,
          arn: mode === 'arn' ? cleanVal : '',
          mode,
        },
      },
      '*'
    );
    // Fallback if an older extension build hasn't been reloaded yet
    window.setTimeout(() => {
      window.removeEventListener('message', onAck);
      if (!settled) {
        toast.success(mode === 'arn' ? 'ARN Copied!' : 'GSTIN Copied!');
        window.open(targetUrl, '_blank');
      }
    }, 650);
    return;
  }

  if (cleanVal) {
    toast.success(
      targetUrl.includes('incometax') ? 'ID Copied!' : mode === 'arn' ? 'ARN Copied!' : 'GSTIN Copied!'
    );
  }
  if (typeof window !== 'undefined') {
    window.open(targetUrl, '_blank');
  }
}
