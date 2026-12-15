import React, { useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Client } from '../types';
import {
  ALL_GOOGLE_SCOPES,
  connectGoogleWithScopes,
  getGoogleAccessToken,
  getGoogleVaultSettingsLocal,
  hasGoogleScope,
} from '../services/googleWorkspace';
import {
  findItClientByPanOrName,
  ItMailSyncCandidate,
  parseItUploadedFile,
  readFileAsText,
  saveSyncedItrReturnEntry,
  scanItMailboxCandidates,
  syncSelectedItCandidates,
  upsertItClientFromParsedData,
} from '../services/itMailSyncService';
import {
  ParsedItDocumentData,
  parseItrDocumentText,
  stripItHtmlToText,
} from '../shared/itPortalParser';
import { autoBillForReturnFiling, loadReturnBillingRules } from '../services/returnBillingService';
import { toast } from 'sonner';

interface ITReturnSyncModalProps {
  isOpen: boolean;
  onClose: () => void;
  selectedAY: string;
  clients: Client[];
  existingFilingData?: Record<string, Record<string, any>>;
  onSynced: () => void;
}

interface ParsedFileQueueRow {
  id: string;
  file: File;
  fileName: string;
  dataUrl?: string;
  parsed?: ParsedItDocumentData;
  matchedClient?: Client;
  needsPassword?: boolean;
  password?: string;
  error?: string;
}

export const ITReturnSyncModal: React.FC<ITReturnSyncModalProps> = ({
  isOpen,
  onClose,
  selectedAY,
  clients,
  existingFilingData,
  onSynced,
}) => {
  const [activeTab, setActiveTab] = useState<'gmail' | 'bulk' | 'portal'>('gmail');
  const [lookbackDays, setLookbackDays] = useState<number>(180);
  const [autoCreateMissing, setAutoCreateMissing] = useState<boolean>(true);
  const [downloadPdfs, setDownloadPdfs] = useState<boolean>(true);
  const [filterByCurrentAY, setFilterByCurrentAY] = useState<boolean>(false);
  const [autoBillOnSync, setAutoBillOnSync] = useState<boolean>(true);

  const [isScanning, setIsScanning] = useState(false);
  const [isApplying, setIsApplying] = useState(false);
  const [candidates, setCandidates] = useState<ItMailSyncCandidate[]>([]);
  const [selectedMailIds, setSelectedMailIds] = useState<Record<string, boolean>>({});
  const [hasScannedOnce, setHasScannedOnce] = useState(false);

  const bulkInputRef = useRef<HTMLInputElement>(null);
  const portalHtmlRef = useRef<HTMLInputElement>(null);
  const [fileRows, setFileRows] = useState<ParsedFileQueueRow[]>([]);
  const [isParsingFiles, setIsParsingFiles] = useState(false);

  const [portalPasteText, setPortalPasteText] = useState('');
  const [portalTargetClientId, setPortalTargetClientId] = useState('');
  const [portalParsedPreview, setPortalParsedPreview] = useState<ParsedItDocumentData | null>(null);

  React.useEffect(() => {
    if (!isOpen) return;
    loadReturnBillingRules()
      .then(r => setAutoBillOnSync(Boolean(r.scopes.itr?.enabled)))
      .catch(() => {});
  }, [isOpen]);

  const displayedCandidates = useMemo(() => {
    if (!filterByCurrentAY) return candidates;
    return candidates.filter(c => !c.parsed.assessmentYear || c.parsed.assessmentYear === selectedAY);
  }, [candidates, filterByCurrentAY, selectedAY]);

  if (!isOpen) return null;

  const handleScanGmail = async () => {
    setIsScanning(true);
    try {
      if (!getGoogleAccessToken() || !hasGoogleScope('gmail.readonly')) {
        const settings = getGoogleVaultSettingsLocal();
        await connectGoogleWithScopes(
          ALL_GOOGLE_SCOPES,
          'consent',
          settings.monitoredEmail || undefined
        );
      }

      const res = await scanItMailboxCandidates({
        clients,
        lookbackDays,
        interactive: true,
      });

      setCandidates(res.candidates);
      setHasScannedOnce(true);

      const initialChecked: Record<string, boolean> = {};
      res.candidates.forEach(item => {
        if (!filterByCurrentAY || !item.parsed.assessmentYear || item.parsed.assessmentYear === selectedAY) {
          initialChecked[item.mail.id] = true;
        }
      });
      setSelectedMailIds(initialChecked);

      if (res.candidates.length === 0) {
        toast.info('No Income Tax / ITR-V / 143(1) emails found in this period.');
      } else {
        toast.success(`Found ${res.candidates.length} Income Tax mail(s) across ${res.totalScanned} scanned!`);
      }
    } catch (err: any) {
      toast.error(err?.message || 'Failed to scan Gmail for ITR mails');
    } finally {
      setIsScanning(false);
    }
  };

  const handleApplyGmailSync = async () => {
    const picked = displayedCandidates.filter(c => selectedMailIds[c.mail.id]);
    if (picked.length === 0) {
      toast.error('Please select at least 1 Income Tax email to sync.');
      return;
    }

    setIsApplying(true);
    try {
      const summary = await syncSelectedItCandidates({
        candidates: picked,
        clients,
        defaultAY: selectedAY,
        existingFilingData,
        autoCreateMissingClients: autoCreateMissing,
        downloadPdfs,
      });

      let billedCount = 0;
      if (autoBillOnSync && summary.updatedItems.length > 0) {
        const refreshedClients = [...clients];
        for (const u of summary.updatedItems) {
          const targetClient = refreshedClients.find(c => c.id === u.clientId) || {
            id: u.clientId,
            legalName: u.clientName,
            tradeName: u.clientName,
            mobile: '',
            email: '',
            status: 'Active' as const,
            createdAt: Date.now(),
            itProfile: { pan: u.pan, username: u.pan, category: 'Individual', itrFiled: (u.itrForm as any) || 'ITR-1' },
          };
          const billRes = await autoBillForReturnFiling({
            client: targetClient as Client,
            scope: 'itr',
            year: u.ay || selectedAY,
            itrForm: u.itrForm,
            forceIfDisabled: true,
          });
          if (billRes.status === 'created') billedCount++;
        }
      }

      onSynced();
      toast.success(
        `Synced ${summary.returnsUpdated} ITR Return(s), downloaded ${summary.pdfsDownloaded} PDF(s)${
          summary.clientsAdded > 0 ? `, auto-added ${summary.clientsAdded} client(s)` : ''
        }${billedCount > 0 ? `, auto-billed ${billedCount} invoice(s)` : ''}!`
      );
      onClose();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to sync ITR emails');
    } finally {
      setIsApplying(false);
    }
  };

  const processBulkFiles = async (files: FileList | File[]) => {
    const arr = Array.from(files);
    if (arr.length === 0) return;

    setIsParsingFiles(true);
    const parsedRows: ParsedFileQueueRow[] = [];

    for (const file of arr) {
      const id = `${file.name}-${file.size}-${Math.random().toString(36).slice(2, 7)}`;
      try {
        const res = await parseItUploadedFile(file, undefined, { clientsForUnlock: clients });
        const matchedClient = findItClientByPanOrName(clients, res.parsed.pan, res.parsed.legalName);
        parsedRows.push({
          id,
          file,
          fileName: res.fileName,
          dataUrl: res.dataUrl,
          parsed: res.parsed,
          matchedClient,
        });
      } catch (err: any) {
        const msg = String(err?.message || '');
        parsedRows.push({
          id,
          file,
          fileName: file.name,
          needsPassword: msg.toLowerCase().includes('password'),
          error: msg,
        });
      }
    }

    setFileRows(prev => [...parsedRows, ...prev]);
    setIsParsingFiles(false);
  };

  const unlockPasswordRow = async (rowId: string) => {
    const row = fileRows.find(r => r.id === rowId);
    if (!row) return;
    try {
      const res = await parseItUploadedFile(row.file, row.password || '');
      const matchedClient = findItClientByPanOrName(clients, res.parsed.pan, res.parsed.legalName);
      setFileRows(prev =>
        prev.map(r =>
          r.id === rowId
            ? { ...r, parsed: res.parsed, dataUrl: res.dataUrl, matchedClient, needsPassword: false, error: undefined }
            : r
        )
      );
      toast.success(`Unlocked & extracted ${row.fileName}`);
    } catch (err: any) {
      toast.error(err?.message || 'Incorrect PDF password');
    }
  };

  const handleApplyBulkFiles = async () => {
    const valid = fileRows.filter(r => r.parsed);
    if (valid.length === 0) {
      toast.error('Upload at least one valid ITR PDF or JSON file first.');
      return;
    }

    setIsApplying(true);
    let workingClients = [...clients];
    let updated = 0;
    let added = 0;
    let billed = 0;

    try {
      for (const row of valid) {
        const p = row.parsed!;
        let client = row.matchedClient || findItClientByPanOrName(workingClients, p.pan, p.legalName);

        if (!client) {
          if (!autoCreateMissing) continue;
          const res = await upsertItClientFromParsedData(p, workingClients, { allowCreate: true });
          client = res.client;
          if (res.created) {
            added++;
            workingClients = [client, ...workingClients];
          }
        }

        const targetAy = p.assessmentYear || selectedAY;
        await saveSyncedItrReturnEntry({
          client,
          ay: targetAy,
          filingDate: p.filingDate,
          ackNo: p.acknowledgementNo,
          itrForm: p.itrForm,
          refundStatus: (p.refundStatus as any) || 'N/A',
          itrFile: row.dataUrl,
          itrFileName: row.fileName,
          syncedFrom: 'pdf',
          existingEntry: existingFilingData?.[targetAy]?.[client.id],
        });
        updated++;

        if (autoBillOnSync) {
          const billRes = await autoBillForReturnFiling({
            client,
            scope: 'itr',
            year: targetAy,
            itrForm: p.itrForm,
            forceIfDisabled: true,
          });
          if (billRes.status === 'created') billed++;
        }
      }

      onSynced();
      toast.success(
        `Updated ${updated} Filed Return(s)${added > 0 ? `, added ${added} client(s)` : ''}${
          billed > 0 ? `, auto-billed ${billed} invoice(s)` : ''
        }!`
      );
      onClose();
    } catch (err: any) {
      toast.error(err?.message || 'Bulk ITR sync failed');
    } finally {
      setIsApplying(false);
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-[130] flex items-center justify-center p-3 sm:p-5 bg-slate-950/75 backdrop-blur-xs animate-in fade-in duration-150">
      <div className="w-full max-w-4xl max-h-[90vh] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 bg-slate-900 dark:bg-slate-950 text-white flex items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-black tracking-tight flex items-center gap-2">
              <span className="h-7 w-7 rounded-xl bg-emerald-600 text-white flex items-center justify-center text-xs">
                ⚡
              </span>
              Auto-Sync ITR Filed &amp; Download Return PDFs
            </h3>
            <p className="text-[11px] text-slate-300 mt-0.5">
              Sync Income Tax Returns from Gmail (`incometax.gov.in`) or bulk ITR-V PDF / Portal JSON files.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="h-8 w-8 rounded-xl bg-white/10 hover:bg-white/20 text-slate-200 flex items-center justify-center cursor-pointer"
          >
            ✕
          </button>
        </div>

        {/* Mode Tabs & Shared Flags */}
        <div className="px-5 py-3 border-b border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setActiveTab('gmail')}
              className={`px-3.5 py-1.5 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
                activeTab === 'gmail'
                  ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                  : 'bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700'
              }`}
            >
              📧 Gmail ITR Auto-Sync
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('bulk')}
              className={`px-3.5 py-1.5 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
                activeTab === 'bulk'
                  ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                  : 'bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700'
              }`}
            >
              📄 Bulk ITR-V PDF / JSON
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('portal')}
              className={`px-3.5 py-1.5 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
                activeTab === 'portal'
                  ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                  : 'bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700'
              }`}
            >
              🌐 Portal View Filed Returns
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <label className="inline-flex items-center gap-1.5 text-[11px] font-bold text-slate-700 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={autoBillOnSync}
                onChange={e => setAutoBillOnSync(e.target.checked)}
                className="rounded border-slate-300 text-emerald-600"
              />
              Auto-Bill Synced ITRs
            </label>
            <label className="inline-flex items-center gap-1.5 text-[11px] font-bold text-slate-700 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={autoCreateMissing}
                onChange={e => setAutoCreateMissing(e.target.checked)}
                className="rounded border-slate-300 text-indigo-600"
              />
              Auto-Add Missing Clients
            </label>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {activeTab === 'gmail' ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 dark:bg-slate-800/50 p-3.5 rounded-2xl border border-slate-200/80 dark:border-slate-700/80">
                <div className="flex flex-wrap items-center gap-3 text-xs font-semibold text-slate-700 dark:text-slate-300">
                  <label className="flex items-center gap-1.5">
                    <span>Lookback:</span>
                    <select
                      value={lookbackDays}
                      onChange={e => setLookbackDays(Number(e.target.value))}
                      className="h-8 px-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-bold"
                    >
                      <option value={45}>Last 45 days</option>
                      <option value={90}>Last 90 days</option>
                      <option value={180}>Last 6 months</option>
                      <option value={365}>Last 1 year</option>
                    </select>
                  </label>

                  <label className="inline-flex items-center gap-1.5 text-[11px] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={downloadPdfs}
                      onChange={e => setDownloadPdfs(e.target.checked)}
                      className="rounded border-slate-300 text-emerald-600"
                    />
                    Download ITR-V PDF Attachments
                  </label>

                  <label className="inline-flex items-center gap-1.5 text-[11px] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={filterByCurrentAY}
                      onChange={e => setFilterByCurrentAY(e.target.checked)}
                      className="rounded border-slate-300 text-indigo-600"
                    />
                    Only AY {selectedAY}
                  </label>
                </div>

                <button
                  type="button"
                  disabled={isScanning}
                  onClick={handleScanGmail}
                  className="h-9 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black cursor-pointer disabled:opacity-50 flex items-center gap-1.5"
                >
                  {isScanning ? 'Scanning Gmail...' : 'Scan Gmail for ITRs'}
                </button>
              </div>

              {displayedCandidates.length === 0 ? (
                <div className="py-12 text-center border border-dashed border-slate-200 dark:border-slate-700 rounded-2xl text-xs text-slate-500">
                  {hasScannedOnce
                    ? 'No matching Income Tax emails found. Try increasing lookback days or switching to Bulk PDF/JSON tab.'
                    : 'Click "Scan Gmail for ITRs" to find ITR-V, e-Verification, and 143(1) Intimation mails from @incometax.gov.in.'}
                </div>
              ) : (
                <div className="border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
                  <div className="max-h-72 overflow-y-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead className="sticky top-0 bg-slate-100 dark:bg-slate-800 text-[10px] font-black uppercase text-slate-500 border-b border-slate-200 dark:border-slate-700">
                        <tr>
                          <th className="p-2.5 w-10 text-center">Pick</th>
                          <th className="p-2.5">Assessee / PAN</th>
                          <th className="p-2.5">Type / ITR / AY</th>
                          <th className="p-2.5">Ack No &amp; Date</th>
                          <th className="p-2.5">Client Match</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {displayedCandidates.map(item => {
                          const checked = !!selectedMailIds[item.mail.id];
                          return (
                            <tr
                              key={item.mail.id}
                              onClick={() =>
                                setSelectedMailIds(prev => ({
                                  ...prev,
                                  [item.mail.id]: !prev[item.mail.id],
                                }))
                              }
                              className={`cursor-pointer ${
                                checked ? 'bg-indigo-50/60 dark:bg-indigo-950/30' : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                              }`}
                            >
                              <td className="p-2.5 text-center" onClick={e => e.stopPropagation()}>
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={e =>
                                    setSelectedMailIds(prev => ({
                                      ...prev,
                                      [item.mail.id]: e.target.checked,
                                    }))
                                  }
                                />
                              </td>
                              <td className="p-2.5">
                                <div className="font-bold text-slate-900 dark:text-white">
                                  {item.matchedClient?.legalName || item.parsed.assesseeName || item.mail.subject}
                                </div>
                                <div className="font-mono text-[10.5px] text-indigo-600">
                                  {item.parsed.pan || 'PAN not in text (checks PDF)'}
                                </div>
                              </td>
                              <td className="p-2.5">
                                <div className="font-bold text-slate-800 dark:text-slate-200">
                                  {item.parsed.itrForm || item.parsed.emailType} • AY {item.parsed.assessmentYear || selectedAY}
                                </div>
                                {item.pdfAttachment && (
                                  <span className="inline-block mt-0.5 px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[10px] font-bold">
                                    📎 {item.pdfAttachment.filename}
                                  </span>
                                )}
                              </td>
                              <td className="p-2.5 font-mono text-[11px]">
                                <div>{item.parsed.acknowledgementNo || '—'}</div>
                                <div className="text-slate-500">{item.parsed.eventDate || '—'}</div>
                              </td>
                              <td className="p-2.5">
                                {item.matchedClient ? (
                                  <span className="px-2 py-0.5 rounded-md bg-emerald-100 text-emerald-800 text-[10px] font-bold">
                                    Matched
                                  </span>
                                ) : autoCreateMissing ? (
                                  <span className="px-2 py-0.5 rounded-md bg-indigo-100 text-indigo-800 text-[10px] font-bold">
                                    Auto-Add Client
                                  </span>
                                ) : (
                                  <span className="px-2 py-0.5 rounded-md bg-amber-100 text-amber-800 text-[10px] font-bold">
                                    Skipped
                                  </span>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </>
          ) : activeTab === 'bulk' ? (
            <div className="space-y-3">
              <div className="p-5 rounded-2xl border-2 border-dashed border-indigo-200 dark:border-slate-700 bg-indigo-50/40 dark:bg-slate-800/40 text-center space-y-2">
                <p className="text-xs font-bold text-slate-700 dark:text-slate-200">
                  Select one or multiple <strong>ITR-V Acknowledgement PDFs</strong> or <strong>e-Portal ITR JSONs</strong>
                </p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Clientify reads PAN, Assessment Year, Ack No, Filing Date, auto-adds missing clients if enabled, and attaches the Return PDF for download.
                </p>
                <button
                  type="button"
                  disabled={isParsingFiles}
                  onClick={() => {
                    if (bulkInputRef.current) {
                      bulkInputRef.current.value = '';
                      bulkInputRef.current.click();
                    }
                  }}
                  className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black cursor-pointer disabled:opacity-50"
                >
                  {isParsingFiles ? 'Parsing Files...' : 'Choose ITR PDFs / JSONs'}
                </button>
                <input
                  ref={bulkInputRef}
                  type="file"
                  multiple
                  accept=".pdf,.json,application/pdf,application/json"
                  className="hidden"
                  onChange={e => e.target.files && processBulkFiles(e.target.files)}
                />
              </div>

              {fileRows.length > 0 && (
                <div className="border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden divide-y divide-slate-100 dark:divide-slate-800">
                  {fileRows.map(row => (
                    <div key={row.id} className="p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="min-w-0 flex-1">
                        <div className="font-bold text-slate-900 dark:text-white truncate">{row.fileName}</div>
                        {row.parsed ? (
                          <div className="text-[11px] font-mono text-slate-600 dark:text-slate-300">
                            PAN: {row.parsed.pan || '—'} • {row.parsed.legalName || 'Unknown'} • AY {row.parsed.assessmentYear || selectedAY} • Ack: {row.parsed.acknowledgementNo || '—'}
                          </div>
                        ) : (
                          <div className="text-[11px] text-rose-600 font-semibold">{row.error}</div>
                        )}
                      </div>
                      {row.needsPassword ? (
                        <div className="flex items-center gap-1.5">
                          <input
                            type="text"
                            value={row.password || ''}
                            onChange={e =>
                              setFileRows(prev =>
                                prev.map(r => (r.id === row.id ? { ...r, password: e.target.value } : r))
                              )
                            }
                            placeholder="pan+ddmmyyyy"
                            className="h-8 px-2.5 rounded-lg border border-amber-300 text-xs font-mono w-36"
                          />
                          <button
                            type="button"
                            onClick={() => unlockPasswordRow(row.id)}
                            className="h-8 px-2.5 rounded-lg bg-amber-600 text-white text-[11px] font-bold cursor-pointer"
                          >
                            Unlock
                          </button>
                        </div>
                      ) : row.parsed ? (
                        <span
                          className={`px-2 py-0.5 rounded-md text-[10px] font-bold ${
                            row.matchedClient
                              ? 'bg-emerald-100 text-emerald-800'
                              : autoCreateMissing
                              ? 'bg-indigo-100 text-indigo-800'
                              : 'bg-amber-100 text-amber-800'
                          }`}
                        >
                          {row.matchedClient ? 'Matched Client' : autoCreateMissing ? 'Auto-Add Client' : 'No Match'}
                        </span>
                      ) : null}
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              <div className="p-3.5 rounded-2xl bg-indigo-50/50 dark:bg-slate-800/60 border border-indigo-100 dark:border-slate-700 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                    Log into <strong>eportal.incometax.gov.in</strong> → <em>e-File → View Filed Returns</em>, press <strong>Ctrl+A + Ctrl+C</strong> (or upload saved HTML):
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => window.open('https://eportal.incometax.gov.in/iec/foservices/#/login', '_blank')}
                      className="h-8 px-3 rounded-xl bg-slate-900 hover:bg-indigo-600 text-white text-xs font-bold cursor-pointer"
                    >
                      Open IT Portal ↗
                    </button>
                    <button
                      type="button"
                      onClick={() => portalHtmlRef.current?.click()}
                      className="h-8 px-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-bold cursor-pointer"
                    >
                      Upload HTML
                    </button>
                    <input
                      ref={portalHtmlRef}
                      type="file"
                      accept=".html,.htm,.txt"
                      className="hidden"
                      onChange={async e => {
                        const f = e.target.files?.[0];
                        if (!f) return;
                        const txt = await readFileAsText(f);
                        const cleaned = stripItHtmlToText(txt);
                        setPortalPasteText(cleaned);
                        const parsed = parseItrDocumentText(cleaned);
                        setPortalParsedPreview(parsed);
                        const matched = findItClientByPanOrName(clients, parsed.pan, parsed.legalName);
                        if (matched) setPortalTargetClientId(matched.id);
                      }}
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={portalTargetClientId}
                    onChange={e => setPortalTargetClientId(e.target.value)}
                    className="h-8 px-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-bold flex-1 min-w-[200px]"
                  >
                    <option value="">-- Auto-detect Client by PAN / Name (or pick manually) --</option>
                    {clients.map(c => (
                      <option key={c.id} value={c.id}>
                        {c.legalName || c.tradeName} ({c.itProfile?.pan || c.pan || 'NO PAN'})
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => {
                      if (!portalPasteText.trim()) {
                        toast.error('Paste View Filed Returns text first.');
                        return;
                      }
                      const parsed = parseItrDocumentText(portalPasteText);
                      setPortalParsedPreview(parsed);
                      if (!portalTargetClientId) {
                        const matched = findItClientByPanOrName(clients, parsed.pan, parsed.legalName);
                        if (matched) setPortalTargetClientId(matched.id);
                      }
                      toast.success(
                        `Detected ${(parsed.filedReturns || []).length || (parsed.assessmentYear ? 1 : 0)} AY row(s)!`
                      );
                    }}
                    className="h-8 px-3.5 rounded-xl bg-indigo-600 text-white text-xs font-bold cursor-pointer"
                  >
                    Parse Returns Table
                  </button>
                </div>

                <textarea
                  rows={4}
                  value={portalPasteText}
                  onChange={e => setPortalPasteText(e.target.value)}
                  placeholder="Paste View Filed Returns page text (all AY rows, ITR Forms, Ack Numbers, Filing Dates, e-Verification / 143(1) status)..."
                  className="w-full p-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-mono outline-none"
                />
              </div>

              {portalParsedPreview && (
                <div className="border border-emerald-200 dark:border-emerald-800 bg-emerald-50/60 dark:bg-emerald-950/20 rounded-2xl p-3.5 space-y-2 text-xs">
                  <div className="font-black text-emerald-800 dark:text-emerald-300">
                    PAN: {portalParsedPreview.pan || '—'} • {portalParsedPreview.legalName || 'Selected Client'}
                  </div>
                  {(portalParsedPreview.filedReturns && portalParsedPreview.filedReturns.length > 0) ? (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {portalParsedPreview.filedReturns.map(r => (
                        <div
                          key={`${r.assessmentYear}-${r.acknowledgementNo}`}
                          className="p-2 rounded-xl bg-white dark:bg-slate-900 border border-emerald-200/80 dark:border-emerald-800 flex items-center justify-between gap-2"
                        >
                          <div>
                            <div className="font-bold">AY {r.assessmentYear} • {r.itrForm || 'ITR'}</div>
                            <div className="text-[10.5px] font-mono text-slate-500">
                              Ack: {r.acknowledgementNo || '—'} • {r.filingDate || '—'}
                            </div>
                          </div>
                          <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[10px] font-bold">
                            {r.refundStatus || 'Filed'}
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="text-[11px] text-slate-600">
                      Single return detected: AY {portalParsedPreview.assessmentYear || selectedAY} • Ack {portalParsedPreview.acknowledgementNo || '—'}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-slate-100 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60 flex items-center justify-between gap-3">
          <div className="text-xs font-semibold text-slate-500">
            {activeTab === 'gmail'
              ? `${displayedCandidates.filter(c => selectedMailIds[c.mail.id]).length} email(s) selected`
              : activeTab === 'bulk'
              ? `${fileRows.filter(r => r.parsed).length} parsed file(s) ready`
              : `${(portalParsedPreview?.filedReturns?.length || (portalParsedPreview ? 1 : 0))} AY entry ready`}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={isApplying}
              className="h-9 px-4 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-600 dark:text-slate-300 cursor-pointer"
            >
              Close
            </button>
            <button
              type="button"
              disabled={isApplying}
              onClick={async () => {
                if (activeTab === 'gmail') return handleApplyGmailSync();
                if (activeTab === 'bulk') return handleApplyBulkFiles();
                if (!portalParsedPreview) {
                  toast.error('Paste View Filed Returns text & click Parse Returns Table first.');
                  return;
                }
                setIsApplying(true);
                try {
                  let targetClient =
                    clients.find(c => c.id === portalTargetClientId) ||
                    findItClientByPanOrName(clients, portalParsedPreview.pan, portalParsedPreview.legalName);
                  if (!targetClient) {
                    if (!autoCreateMissing) {
                      toast.error('Please pick a client from the dropdown or enable Auto-Add Missing Clients.');
                      return;
                    }
                    const res = await upsertItClientFromParsedData(portalParsedPreview, clients, { allowCreate: true });
                    targetClient = res.client;
                  }
                  const rowsToSync =
                    portalParsedPreview.filedReturns && portalParsedPreview.filedReturns.length > 0
                      ? portalParsedPreview.filedReturns
                      : [
                          {
                            assessmentYear: portalParsedPreview.assessmentYear || selectedAY,
                            itrForm: portalParsedPreview.itrForm,
                            acknowledgementNo: portalParsedPreview.acknowledgementNo,
                            filingDate: portalParsedPreview.filingDate,
                            refundStatus: portalParsedPreview.refundStatus,
                          },
                        ];
                  let billedCount = 0;
                  for (const row of rowsToSync) {
                    const ay = row.assessmentYear || selectedAY;
                    await saveSyncedItrReturnEntry({
                      client: targetClient,
                      ay,
                      filingDate: row.filingDate,
                      ackNo: row.acknowledgementNo,
                      itrForm: row.itrForm,
                      refundStatus: (row.refundStatus as any) || 'N/A',
                      syncedFrom: 'portal',
                      existingEntry: existingFilingData?.[ay]?.[targetClient.id],
                    });
                    if (autoBillOnSync && ay === selectedAY) {
                      const billRes = await autoBillForReturnFiling({
                        client: targetClient,
                        scope: 'itr',
                        year: ay,
                        itrForm: row.itrForm,
                        forceIfDisabled: true,
                      });
                      if (billRes.status === 'created') billedCount++;
                    }
                  }
                  onSynced();
                  toast.success(
                    `Synced ${rowsToSync.length} AY Return(s) for ${targetClient.legalName}${
                      billedCount > 0 ? ` + created ${billedCount} invoice(s)` : ''
                    }!`
                  );
                  onClose();
                } catch (err: any) {
                  toast.error(err?.message || 'Portal returns sync failed');
                } finally {
                  setIsApplying(false);
                }
              }}
              className="h-9 px-5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black cursor-pointer disabled:opacity-50"
            >
              {isApplying ? 'Syncing...' : 'Sync & Attach Returns'}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
};

export default ITReturnSyncModal;
