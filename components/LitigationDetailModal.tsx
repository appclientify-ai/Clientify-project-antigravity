import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import { LitigationRecord, Client } from '../types';
import EditableCaseHistory from './EditableCaseHistory';
import { formatISOToDDMMYYYY } from '../dateUtils';
import { api } from '../services/api';
import { toast } from 'sonner';
import { syncDeadlineToGoogleCalendar } from '../services/googleCalendar';
import { LitigationDocumentModal, LitigationPortalStatusBadge } from './LitigationDocumentModal';
import { GSTNoticeSyncModal } from './GSTNoticeSyncModal';
import { useQueryClient } from '@tanstack/react-query';
import {
  autoBillForLitigationStage,
  buildLitigationDeadlineAlertMessage,
  calculateStatutoryAppealPreDeposit,
  LitigationBillingScope,
} from '../services/litigationAutomationService';
import { openWhatsAppShare } from '../services/litigationImportHelper';
import FaIcon from './FaIcon';

interface LitigationDetailModalProps {
  isOpen: boolean;
  onClose: () => void;
  record: LitigationRecord | null;
  clients?: Client[];
  onEdit?: (record: LitigationRecord) => void;
  onDataChange?: () => void;
}

export const LitigationDetailModal: React.FC<LitigationDetailModalProps> = ({
  isOpen,
  onClose,
  record,
  clients = [],
  onEdit,
  onDataChange
}) => {
  const queryClient = useQueryClient();
  const [isSavingRemarks, setIsSavingRemarks] = useState(false);
  const [editingRemarks, setEditingRemarks] = useState(false);
  const [remarksText, setRemarksText] = useState('');
  const [isSyncingCalendar, setIsSyncingCalendar] = useState(false);
  const [isGeneratingFeeInv, setIsGeneratingFeeInv] = useState(false);
  const [isDocModalOpen, setIsDocModalOpen] = useState(false);
  const [docModalInitialKey, setDocModalInitialKey] = useState<string | undefined>(undefined);
  const [isPortalSyncOpen, setIsPortalSyncOpen] = useState(false);

  if (!isOpen || !record) return null;

  const saveByCategory = async (targetRecord: LitigationRecord) => {
    const cat = targetRecord.category || 'Notice';
    if (cat === 'Tribunal') return api.saveTribunalRecord(targetRecord);
    if (cat === 'HighCourt' || (cat as string) === 'High Court') return api.saveHighCourtRecord(targetRecord);
    return api.saveLitigationRecord(targetRecord);
  };

  const handleUpdateDocument = async (
    targetRecord: LitigationRecord,
    patch: Partial<LitigationRecord>
  ) => {
    const updated = { ...targetRecord, ...patch };
    await saveByCategory(updated);
    Object.assign(record, patch);
    if (onDataChange) onDataChange();
  };

  const client = clients.find(c => c.id === record.clientId);
  const category = record.category || 'Notice';
  const isNotice = category === 'Notice';
  const isAppeal = category === 'Appeal';
  const isTribunal = category === 'Tribunal';
  const isHighCourt = (category as string) === 'HighCourt' || (category as string) === 'High Court';

  const tradeName = client?.tradeName || record.clientName;

  const formatDisplayDate = (d?: string) => {
    if (!d) return 'N/A';
    return formatISOToDDMMYYYY(d);
  };

  const handleToggleCalendarSync = async () => {
    setIsSyncingCalendar(true);
    const newSyncState = !record.isCalendarSynced;
    try {
      if (newSyncState) {
        const title = `${record.category}: ${record.referenceNo || 'Case'} - ${tradeName}`;
        const body = `Filing/action required for Section ${record.section || 'N/A'}.\nClient: ${tradeName}\nFiling/Case No: ${record.filingNo || 'N/A'}\nDue Date: ${formatDisplayDate(record.dueDate)}`;
        const dateString = record.dueDate || new Date().toISOString();
        
        await syncDeadlineToGoogleCalendar(title, body, dateString);
        toast.success('Google Calendar event synchronization initiated!');
      } else {
        toast.info('Google Calendar sync disabled for this case.');
      }
      
      const updatedRecord = { ...record, isCalendarSynced: newSyncState };
      await saveByCategory(updatedRecord);
      record.isCalendarSynced = newSyncState;
      if (onDataChange) onDataChange();
    } catch (err) {
      console.error('Failed to update calendar sync settings:', err);
      toast.error('Failed to update calendar sync settings');
    } finally {
      setIsSyncingCalendar(false);
    }
  };

  const getDaysLeft = (dueDateStr?: string) => {
    if (!dueDateStr) return null;
    const cleanStr = dueDateStr.split('T')[0];
    const parts = cleanStr.split(/[-/]/);
    let d: Date | null = null;
    if (parts.length === 3) {
      if (parts[0].length === 4) {
        d = new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10));
      } else if (parts[2].length === 4) {
        d = new Date(parseInt(parts[2], 10), parseInt(parts[1], 10) - 1, parseInt(parts[0], 10));
      }
    }
    if (!d || isNaN(d.getTime())) d = new Date(dueDateStr);
    if (isNaN(d.getTime())) return null;

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    d.setHours(0, 0, 0, 0);
    const diffTime = d.getTime() - today.getTime();
    return Math.ceil(diffTime / (1000 * 60 * 60 * 24));
  };

  const daysLeft = getDaysLeft(record.dueDate);

  const getStatusBadge = (status: string) => {
    switch (status) {
      case 'Pending':
        return 'bg-amber-500/20 text-amber-300 border-amber-500/30';
      case 'Filed':
        return 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30';
      case 'Demand':
        return 'bg-rose-500/20 text-rose-300 border-rose-500/30';
      case 'Drop':
      case 'Dropped':
        return 'bg-slate-500/20 text-slate-300 border-slate-500/30';
      default:
        return 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30';
    }
  };

  const getCategoryStatusLabel = (status: string) => {
    if (isNotice) {
      if (status === 'Pending') return 'Pending Reply';
      if (status === 'Filed') return 'Reply Filed';
      if (status === 'Demand') return 'Demand Raised';
      if (status === 'Drop' || status === 'Dropped') return 'Case Dropped';
    } else if (isAppeal) {
      if (status === 'Pending') return 'Pending Appeal Filing';
      if (status === 'Filed') return 'Appeal Filed (APL-01)';
      if (status === 'Demand') return 'Order Passed';
      if (status === 'Drop' || status === 'Dropped') return 'Appeal Allowed';
    } else if (isTribunal) {
      if (status === 'Pending') return 'Pending Tribunal Filing';
      if (status === 'Filed') return 'Tribunal Filed (APL-05)';
      if (status === 'Demand') return 'Order Sustained';
      if (status === 'Drop' || status === 'Dropped') return 'Tribunal Relief Granted';
    } else if (isHighCourt) {
      if (status === 'Pending') return 'Pending Writ / Petition';
      if (status === 'Filed') return 'Petition Filed in HC';
      if (status === 'Demand') return 'Demand Sustained';
      if (status === 'Drop' || status === 'Dropped') return 'HC Relief Granted';
    }
    return status;
  };

  const handleSaveRemarks = async () => {
    setIsSavingRemarks(true);
    try {
      await api.saveLitigationRecord({ ...record, remarks: remarksText });
      record.remarks = remarksText;
      setEditingRemarks(false);
      toast.success('Remarks updated successfully!');
      if (onDataChange) onDataChange();
    } catch (err) {
      console.error('Failed to update remarks:', err);
      toast.error('Failed to update remarks');
    } finally {
      setIsSavingRemarks(false);
    }
  };

  const handleSaveHistory = async (val: string) => {
    try {
      await api.saveLitigationRecord({ ...record, caseHistory: val });
      record.caseHistory = val;
      toast.success('Case history updated successfully!');
      if (onDataChange) onDataChange();
    } catch (err) {
      console.error('Failed to update case history:', err);
      toast.error('Failed to update case history');
    }
  };

  const legalName = client?.legalName;
  const gstin = client?.gstProfile?.gstin;
  const pan = client?.itProfile?.pan || client?.gstProfile?.pan;
  const mobile = client?.mobile;
  const email = client?.email;
  const address = client?.address || client?.gstProfile?.address;

  if (typeof document === 'undefined') return null;

  return createPortal(
    <div className="fixed inset-0 z-[999999] flex items-start sm:items-center justify-center bg-slate-950/75 backdrop-blur-md p-3 sm:p-4 overflow-y-auto animate-in fade-in duration-200">
      <div className="w-full max-w-3xl bg-white dark:bg-slate-900 rounded-[2rem] shadow-2xl border border-slate-200 dark:border-slate-800 flex flex-col max-h-[92vh] overflow-hidden animate-in zoom-in-95 my-auto">
        
        {/* Dark Header */}
        <div className="px-5 sm:px-6 py-4 bg-slate-900 text-white flex flex-wrap sm:flex-nowrap items-start sm:items-center justify-between gap-3 shrink-0 overflow-hidden">
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 mb-1 flex-wrap">
              <span className="px-2.5 py-0.5 rounded-md bg-indigo-500/20 text-indigo-300 border border-indigo-500/30 font-black text-[10px] uppercase tracking-wider">
                {category} Case Vault
              </span>
              <span className={`px-2.5 py-0.5 rounded-md border font-black text-[10px] uppercase tracking-wider ${getStatusBadge(record.status)}`}>
                {getCategoryStatusLabel(record.status)}
              </span>
              {record.isReissued && (
                <span className="px-2 py-0.5 rounded-md bg-amber-500/20 text-amber-300 border border-amber-500/30 font-black text-[10px] uppercase">
                  Escalated Case
                </span>
              )}
            </div>
            {record.portalStatus && (
              <div className="mt-1 max-w-full min-w-0">
                <LitigationPortalStatusBadge record={record} />
              </div>
            )}
            <h3 className="text-lg sm:text-xl font-black text-white tracking-tight truncate">
              {tradeName}
            </h3>
            <p className="text-xs font-mono text-slate-400 font-bold mt-0.5 flex items-center gap-2 flex-wrap">
              <span>Ref No: <strong className="text-indigo-300">{record.referenceNo || 'N/A'}</strong></span>
              {record.filingNo && <span>• Filing No: <strong className="text-slate-200">{record.filingNo}</strong></span>}
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
            {(isNotice || isAppeal) && client?.gstProfile?.gstin && (
              <button
                type="button"
                onClick={() => setIsPortalSyncOpen(true)}
                className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-black text-xs uppercase tracking-wider transition-all shadow-md active:scale-95 flex items-center gap-1.5"
                title="Auto-Login & Fetch Replies / Order Updates for This Case"
              >
                <FaIcon className="fas fa-sync-alt text-[11px]" />
                <span className="hidden sm:inline">Fetch Case / Order</span>
              </button>
            )}
            {onEdit && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onEdit(record);
                }}
                className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-black text-xs uppercase tracking-wider transition-all shadow-md active:scale-95 flex items-center gap-1.5"
              >
                <span>✏️</span>
                <span className="hidden sm:inline">Modify Record</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="h-8 w-8 flex items-center justify-center rounded-lg bg-white/10 hover:bg-white/20 text-slate-300 hover:text-white transition-all cursor-pointer active:scale-95 shrink-0"
              title="Close (Esc)"
            >
              <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>
        </div>

        {/* Scrollable Body */}
        <div className="p-5 sm:p-6 space-y-6 overflow-y-auto no-scrollbar flex-1 text-slate-900">
          
          {/* Statutory Banner */}
          {isNotice && (
            <div className="bg-gradient-to-r from-amber-50 to-orange-50 border border-amber-200 rounded-2xl p-4 flex items-start gap-3 shadow-xs">
              <span className="text-xl">📩</span>
              <div className="space-y-1 flex-1">
                <div className="flex items-center justify-between flex-wrap gap-1">
                  <h4 className="text-xs font-black text-amber-900 uppercase tracking-wide">GST Notice Statutory Overview</h4>
                  <span className="text-[10px] font-black text-amber-800 bg-amber-100 px-2 py-0.5 rounded border border-amber-200 uppercase">
                    30 Days Statutory Reply Limit
                  </span>
                </div>
                <p className="text-[11px] text-slate-700 font-medium leading-relaxed">
                  Notice under <strong>Section {record.section || '73/74'}</strong>. Formal reply in Form DRC-06 or ASMT-11 must be submitted on the GST Portal within statutory timelines.
                </p>
              </div>
            </div>
          )}

          {isAppeal && (
            <div className="bg-gradient-to-r from-blue-50 to-indigo-50 border border-blue-200 rounded-2xl p-4 flex items-start gap-3 shadow-xs">
              <span className="text-xl">⚖️</span>
              <div className="space-y-1 flex-1">
                <div className="flex items-center justify-between flex-wrap gap-1">
                  <h4 className="text-xs font-black text-indigo-900 uppercase tracking-wide">GST First Appeal Overview (Section 107)</h4>
                  <span className="text-[10px] font-black text-indigo-800 bg-indigo-100 px-2 py-0.5 rounded border border-indigo-200 uppercase">
                    10% Disputed Pre-Deposit
                  </span>
                </div>
                <p className="text-[11px] text-slate-700 font-medium leading-relaxed">
                  First Appeal against Adjudication Order before the Appellate Authority in <strong>Form GST APL-01</strong>. Pre-deposit of 10% disputed tax is mandatory u/s 107(6).
                </p>
              </div>
            </div>
          )}

          {isTribunal && (
            <div className="bg-gradient-to-r from-purple-50 to-indigo-50 border border-purple-200 rounded-2xl p-4 flex items-start gap-3 shadow-xs">
              <span className="text-xl">🏛️</span>
              <div className="space-y-1 flex-1">
                <div className="flex items-center justify-between flex-wrap gap-1">
                  <h4 className="text-xs font-black text-purple-900 uppercase tracking-wide">GSTAT Tribunal Appeal Overview (Section 112)</h4>
                  <span className="text-[10px] font-black text-purple-800 bg-purple-100 px-2 py-0.5 rounded border border-purple-200 uppercase">
                    20% Additional Pre-Deposit
                  </span>
                </div>
                <p className="text-[11px] text-slate-700 font-medium leading-relaxed">
                  Appeal before GST Appellate Tribunal (GSTAT) filed in <strong>Form GST APL-05</strong> within 90 days of Order-in-Appeal communication.
                </p>
              </div>
            </div>
          )}

          {isHighCourt && (
            <div className="bg-gradient-to-r from-slate-100 to-indigo-50 border border-slate-200 rounded-2xl p-4 flex items-start gap-3 shadow-xs">
              <span className="text-xl">🏛️</span>
              <div className="space-y-1 flex-1">
                <div className="flex items-center justify-between flex-wrap gap-1">
                  <h4 className="text-xs font-black text-slate-900 uppercase tracking-wide">High Court Litigation / Writ Petition Overview</h4>
                  <span className="text-[10px] font-black text-slate-800 bg-slate-200 px-2 py-0.5 rounded border border-slate-300 uppercase">
                    Section 117 • Article 226/227
                  </span>
                </div>
                <p className="text-[11px] text-slate-700 font-medium leading-relaxed">
                  Statutory Appeal u/s 117 on substantial questions of law (180 days) or Constitutional Writ Petition under Article 226/227.
                </p>
              </div>
            </div>
          )}

          {/* SECTION 1: Taxpayer / Client Information Card */}
          <div className="bg-slate-50 p-5 rounded-2xl border border-slate-200/80 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-200/80 pb-2">
              <h4 className="text-xs font-black uppercase tracking-wider text-slate-700 flex items-center gap-2">
                <svg className="h-4 w-4 text-indigo-600" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5M9 7h1m-1 4h1m4-4h1m-1 4h1m-5 10v-5a1 1 0 011-1h2a1 1 0 011 1v5m-4 0h4" />
                </svg>
                1. Taxpayer & Entity Details
              </h4>
              {gstin && (
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard.writeText(gstin);
                    toast.success('GSTIN Copied!');
                    window.open('https://services.gst.gov.in/services/searchtp', '_blank');
                  }}
                  className="text-[10px] font-black text-indigo-600 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 px-2.5 py-1 rounded-lg transition-all flex items-center gap-1 uppercase"
                >
                  <span>🔍 Verify on GST Portal</span>
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
              <div className="bg-white p-3 rounded-xl border border-slate-200/80">
                <p className="text-[10px] font-black uppercase text-slate-400">Trade / Business Name</p>
                <p className="text-xs font-black text-slate-900 truncate" title={tradeName}>{tradeName}</p>
              </div>

              <div className="bg-white p-3 rounded-xl border border-slate-200/80">
                <p className="text-[10px] font-black uppercase text-slate-400">Legal Entity Name</p>
                <p className="text-xs font-black text-slate-800 truncate" title={legalName || 'N/A'}>{legalName || 'N/A'}</p>
              </div>

              <div className="bg-white p-3 rounded-xl border border-slate-200/80">
                <p className="text-[10px] font-black uppercase text-slate-400">GSTIN / Identification</p>
                <p className="text-xs font-black font-mono text-indigo-600 tracking-wide">{gstin || 'N/A'}</p>
              </div>

              <div className="bg-white p-3 rounded-xl border border-slate-200/80">
                <p className="text-[10px] font-black uppercase text-slate-400">PAN Number</p>
                <p className="text-xs font-black font-mono text-slate-800">{pan || 'N/A'}</p>
              </div>

              <div className="bg-white p-3 rounded-xl border border-slate-200/80">
                <p className="text-[10px] font-black uppercase text-slate-400">Contact Mobile</p>
                <p className="text-xs font-bold font-mono text-slate-800">{mobile || 'N/A'}</p>
              </div>

              <div className="bg-white p-3 rounded-xl border border-slate-200/80">
                <p className="text-[10px] font-black uppercase text-slate-400">Email Address</p>
                <p className="text-xs font-bold text-slate-800 truncate" title={email || 'N/A'}>{email || 'N/A'}</p>
              </div>

              {client?.gstProfile && (
                <>
                  <div className="bg-white p-3 rounded-xl border border-slate-200/80">
                    <p className="text-[10px] font-black uppercase text-slate-400">Registration Type & Freq</p>
                    <p className="text-xs font-bold text-slate-800">
                      {client.gstProfile.regType || 'Regular'} • {client.gstProfile.filingFreq || 'Monthly'}
                    </p>
                  </div>

                  <div className="bg-white p-3 rounded-xl border border-slate-200/80">
                    <p className="text-[10px] font-black uppercase text-slate-400">Jurisdiction & Constitution</p>
                    <p className="text-xs font-bold text-slate-800">
                      {client.gstProfile.constitution || 'Proprietorship'} ({client.gstProfile.jurisdictionType || 'State'})
                    </p>
                  </div>
                </>
              )}

              {address && (
                <div className="bg-white p-3 rounded-xl border border-slate-200/80 col-span-1 sm:col-span-2 md:col-span-3">
                  <p className="text-[10px] font-black uppercase text-slate-400">Principal Business Address</p>
                  <p className="text-xs font-medium text-slate-700">{address}</p>
                </div>
              )}
            </div>
          </div>

          {/* SECTION 2: Case Specifications & Statutory Provisions */}
          <div className="bg-slate-50 p-5 rounded-2xl border border-slate-200/80 space-y-4">
            <h4 className="text-xs font-black uppercase tracking-wider text-slate-700 flex items-center gap-2 border-b border-slate-200/80 pb-2">
              <svg className="h-4 w-4 text-indigo-600" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
              </svg>
              2. {category} Specifications & Provisions
            </h4>

            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3">
              <div className="bg-white p-3.5 rounded-xl border border-slate-200/80">
                <p className="text-[10px] font-black uppercase text-slate-400">Act / Section / Form</p>
                <p className="text-xs font-black text-indigo-700 uppercase">
                  {record.section ? (record.section.startsWith('APL') || record.section.startsWith('Art') ? record.section : `Section ${record.section}`) : 'N/A'}
                </p>
              </div>

              <div className="bg-white p-3.5 rounded-xl border border-slate-200/80">
                <p className="text-[10px] font-black uppercase text-slate-400">Tax Period / FY</p>
                <p className="text-xs font-black text-slate-900 uppercase">{record.taxPeriod || 'N/A'}</p>
              </div>

              <div className="bg-white p-3.5 rounded-xl border border-slate-200/80">
                <p className="text-[10px] font-black uppercase text-slate-400 truncate">
                  {isHighCourt ? 'Impugned Order Ref' : isTribunal ? 'OIA No / Ref' : isAppeal ? 'OIO / Notice Ref' : 'Notice Ref / DIN'}
                </p>
                <p className="text-xs font-black font-mono text-slate-900 uppercase truncate" title={record.referenceNo}>{record.referenceNo || 'N/A'}</p>
              </div>

              <div className="bg-white p-3.5 rounded-xl border border-slate-200/80">
                <p className="text-[10px] font-black uppercase text-slate-400">Filing No / Case No</p>
                <div className="flex flex-col gap-0.5 mt-0.5">
                  <span className="text-xs font-black font-mono text-slate-900 uppercase">
                    {record.filingNo || 'N/A'}
                  </span>
                  {record.caseNo && (
                    <span className="text-[10px] font-black font-mono text-indigo-600 uppercase">
                      Case: {record.caseNo}
                    </span>
                  )}
                </div>
              </div>

              {(record.formType || record.arn || record.din || record.demandId || record.issuingAuthority) && (
                <>
                  <div className="bg-white p-3.5 rounded-xl border border-slate-200/80">
                    <p className="text-[10px] font-black uppercase text-slate-400">GST Form Type</p>
                    <p className="text-xs font-black text-indigo-700 uppercase">{record.formType || 'N/A'}</p>
                  </div>

                  <div className="bg-white p-3.5 rounded-xl border border-slate-200/80">
                    <p className="text-[10px] font-black uppercase text-slate-400">ARN (Application Ref)</p>
                    <p className="text-xs font-black font-mono text-slate-900 uppercase truncate" title={record.arn}>
                      {record.arn || 'N/A'}
                    </p>
                  </div>

                  <div className="bg-white p-3.5 rounded-xl border border-slate-200/80">
                    <p className="text-[10px] font-black uppercase text-slate-400">DIN / RFN</p>
                    <p className="text-xs font-black font-mono text-slate-900 uppercase truncate" title={record.din}>
                      {record.din || 'N/A'}
                    </p>
                  </div>

                  {record.demandId && (
                    <div className="bg-white p-3.5 rounded-xl border border-rose-200/80">
                      <p className="text-[10px] font-black uppercase text-rose-500">Demand ID</p>
                      <p className="text-xs font-black font-mono text-rose-700 uppercase truncate" title={record.demandId}>
                        {record.demandId}
                      </p>
                    </div>
                  )}

                  <div className="bg-white p-3.5 rounded-xl border border-slate-200/80">
                    <p className="text-[10px] font-black uppercase text-slate-400">Issuing Authority</p>
                    <p className="text-xs font-bold text-slate-800 truncate" title={record.issuingAuthority}>
                      {record.issuingAuthority || 'N/A'}
                    </p>
                  </div>
                </>
              )}
            </div>

            {(record.totalDemandAmount !== undefined ||
              record.taxAmount !== undefined ||
              record.interestAmount !== undefined ||
              record.penaltyAmount !== undefined ||
              record.preDepositAmount !== undefined) && (() => {
              const computedPreDep =
                record.preDepositAmount !== undefined
                  ? { amount: record.preDepositAmount, basis: 'tax_10pct' as const }
                  : calculateStatutoryAppealPreDeposit(record.taxAmount, record.totalDemandAmount);
              return (
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 pt-2">
                <div className="bg-white p-2.5 rounded-xl border border-slate-200/80">
                  <p className="text-[9px] font-black uppercase text-slate-400">Tax</p>
                  <p className="text-xs font-black font-mono text-slate-900">
                    {record.taxAmount !== undefined ? `₹${record.taxAmount.toLocaleString('en-IN')}` : '—'}
                  </p>
                </div>
                <div className="bg-white p-2.5 rounded-xl border border-slate-200/80">
                  <p className="text-[9px] font-black uppercase text-slate-400">Interest</p>
                  <p className="text-xs font-black font-mono text-slate-900">
                    {record.interestAmount !== undefined ? `₹${record.interestAmount.toLocaleString('en-IN')}` : '—'}
                  </p>
                </div>
                <div className="bg-white p-2.5 rounded-xl border border-slate-200/80">
                  <p className="text-[9px] font-black uppercase text-slate-400">Penalty</p>
                  <p className="text-xs font-black font-mono text-slate-900">
                    {record.penaltyAmount !== undefined ? `₹${record.penaltyAmount.toLocaleString('en-IN')}` : '—'}
                  </p>
                </div>
                <div className="bg-rose-50/70 p-2.5 rounded-xl border border-rose-200">
                  <p className="text-[9px] font-black uppercase text-rose-600">Total Demand</p>
                  <p className="text-xs font-black font-mono text-rose-700">
                    {record.totalDemandAmount !== undefined ? `₹${record.totalDemandAmount.toLocaleString('en-IN')}` : '—'}
                  </p>
                </div>
                <div className="bg-indigo-50/70 p-2.5 rounded-xl border border-indigo-200">
                  <p className="text-[9px] font-black uppercase text-indigo-600">
                    {computedPreDep.basis === 'demand_est_10pct' ? 'Est. 10% u/s 107(6)' : 'Pre-Deposit (10%)'}
                  </p>
                  <p className="text-xs font-black font-mono text-indigo-700">
                    {computedPreDep.amount > 0 ? `₹${computedPreDep.amount.toLocaleString('en-IN')}` : '—'}
                  </p>
                </div>
              </div>
              );
            })()}
          </div>

          {/* SECTION 3: Key Timelines & Statutory Deadlines */}
          <div className="bg-slate-50 p-5 rounded-2xl border border-slate-200/80 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-200/80 pb-2">
              <h4 className="text-xs font-black uppercase tracking-wider text-slate-700 flex items-center gap-2">
                <svg className="h-4 w-4 text-indigo-600" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
                </svg>
                3. Key Timelines & Statutory Deadlines
              </h4>

              {record.status === 'Pending' && daysLeft !== null && (
                <span className={`px-2.5 py-1 rounded-lg text-[10px] font-black uppercase border ${
                  daysLeft < 0 
                    ? 'bg-red-50 text-red-700 border-red-200 animate-pulse' 
                    : daysLeft <= 7 
                    ? 'bg-amber-50 text-amber-700 border-amber-200' 
                    : 'bg-emerald-50 text-emerald-700 border-emerald-200'
                }`}>
                  {daysLeft < 0 
                    ? `${Math.abs(daysLeft)} Days Overdue` 
                    : daysLeft === 0 
                    ? 'Due Today!' 
                    : `${daysLeft} Days Remaining`}
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
              <div className="bg-white p-3.5 rounded-xl border border-slate-200/80">
                <p className="text-[10px] font-black uppercase text-slate-400">
                  {isHighCourt ? 'Impugned Order Date' : isTribunal ? 'OIA Date' : isAppeal ? 'OIO Date' : 'Issued Date'}
                </p>
                <p className="text-xs font-black text-slate-900 font-mono">{formatDisplayDate(record.issuedDate)}</p>
              </div>

              <div className="bg-white p-3.5 rounded-xl border border-slate-200/80">
                <p className="text-[10px] font-black uppercase text-red-600">
                  {isHighCourt ? 'HC Petition Deadline' : isTribunal ? 'Tribunal Filing Deadline' : isAppeal ? 'Appeal Filing Deadline' : 'Statutory Due Date'}
                </p>
                <p className="text-xs font-black text-red-600 font-mono">{formatDisplayDate(record.dueDate)}</p>
              </div>

              <div className="bg-white p-3.5 rounded-xl border border-slate-200/80">
                <p className="text-[10px] font-black uppercase text-slate-400">
                  {isHighCourt ? 'HC Filing Date' : isTribunal ? 'Tribunal Filing Date' : isAppeal ? 'APL-01 Filing Date' : 'Reply Filed Date'}
                </p>
                <p className="text-xs font-black text-emerald-700 font-mono">{formatDisplayDate(record.filedDate)}</p>
              </div>

              <div className="bg-white p-3.5 rounded-xl border border-slate-200/80">
                <p className="text-[10px] font-black uppercase text-slate-400">
                  {isHighCourt ? 'WP / Appeal Case No' : isTribunal ? 'APL-05 ARN / GSTAT No' : isAppeal ? 'APL-01 ARN' : 'Reply ARN / DRC-06 Ref'}
                </p>
                <p className="text-xs font-black font-mono text-emerald-700 uppercase">{record.replyReferenceNo || 'N/A'}</p>
              </div>

              <div className="bg-white p-3.5 rounded-xl border border-slate-200/80">
                <p className="text-[10px] font-black uppercase text-slate-400">
                  {isHighCourt ? 'HC Judgment Date' : isTribunal ? 'Tribunal Order Date' : isAppeal ? 'Appellate Order Date' : 'Order / Relief Date'}
                </p>
                <p className="text-xs font-black text-slate-900 font-mono">{formatDisplayDate(record.orderDate)}</p>
              </div>

              {record.hearingDate && (
                <div className="bg-white p-3.5 rounded-xl border border-slate-200/80">
                  <p className="text-[10px] font-black uppercase text-indigo-600">Last / Scheduled Hearing Date</p>
                  <p className="text-xs font-black text-indigo-600 font-mono">{formatDisplayDate(record.hearingDate)}</p>
                </div>
              )}

              {isAppeal && (record.previousNoticeRef || record.oioRefNo) && (
                <div className="bg-indigo-50/70 p-3.5 rounded-xl border border-indigo-200/80">
                  <p className="text-[10px] font-black uppercase text-indigo-700">Linked Notice / OIO Ref</p>
                  <p className="text-xs font-black text-indigo-900 font-mono truncate">
                    {record.previousNoticeRef || record.oioRefNo}
                    {record.oioRefNo && record.previousNoticeRef && record.oioRefNo !== record.previousNoticeRef
                      ? ` • OIO: ${record.oioRefNo}`
                      : ''}
                  </p>
                </div>
              )}

              {isNotice && (record.aioArn || record.aioDate) && (
                <div className="bg-emerald-50/70 p-3.5 rounded-xl border border-emerald-200/80">
                  <p className="text-[10px] font-black uppercase text-emerald-700">Linked Appeal (APL-01 / OIA)</p>
                  <p className="text-xs font-black text-emerald-900 font-mono truncate">
                    {record.aioArn || 'Appeal Filed'}
                    {record.aioDate ? ` (${formatDisplayDate(record.aioDate)})` : ''}
                  </p>
                </div>
              )}
            </div>

            {/* Google Calendar Toggle Switch */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-4 bg-indigo-50/60 rounded-2xl border border-indigo-100/80 mt-4">
              <div className="flex items-center gap-3">
                <div className="p-2.5 bg-indigo-500/10 text-indigo-600 rounded-xl shrink-0">
                  <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
                  </svg>
                </div>
                <div>
                  <h5 className="text-[11px] font-black uppercase tracking-wider text-slate-800">Google Calendar Synchronization</h5>
                  <p className="text-[10px] font-medium text-slate-500 mt-0.5 leading-normal">
                    Sync this specific deadline to your calendar with high-priority 3-day and 1-day reminders.
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={isSyncingCalendar}
                onClick={handleToggleCalendarSync}
                className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none focus:ring-2 focus:ring-indigo-600 focus:ring-offset-2 ${
                  record.isCalendarSynced ? 'bg-indigo-600' : 'bg-slate-200'
                }`}
              >
                <span
                  className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-md ring-0 transition duration-200 ease-in-out ${
                    record.isCalendarSynced ? 'translate-x-5' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>

            {/* Client WhatsApp / Email Intimation & Direct Fee Billing Bar */}
            {(isNotice || isAppeal) && (
              <div className="flex flex-wrap items-center justify-between gap-2 p-3.5 bg-white rounded-2xl border border-slate-200/80">
                <div className="text-[11px] font-bold text-slate-600">
                  Quick Client Alert &amp; Litigation Fee Billing
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      const msg = buildLitigationDeadlineAlertMessage(record, client);
                      openWhatsAppShare(msg.body, client?.mobile);
                    }}
                    className="px-3 py-1.5 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 text-[11px] font-black cursor-pointer flex items-center gap-1.5"
                  >
                    <FaIcon className="fab fa-whatsapp text-xs" />
                    <span>WhatsApp Deadline Alert</span>
                  </button>
                  <a
                    href={(() => {
                      const msg = buildLitigationDeadlineAlertMessage(record, client);
                      return `mailto:${encodeURIComponent(client?.email || '')}?subject=${encodeURIComponent(msg.subject)}&body=${encodeURIComponent(msg.body)}`;
                    })()}
                    className="px-3 py-1.5 rounded-xl bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 text-[11px] font-black cursor-pointer flex items-center gap-1.5"
                  >
                    <FaIcon className="fas fa-envelope text-[10px]" />
                    <span>Email Draft</span>
                  </a>
                  <button
                    type="button"
                    disabled={isGeneratingFeeInv}
                    onClick={async () => {
                      setIsGeneratingFeeInv(true);
                      try {
                        const scope: LitigationBillingScope = isAppeal
                          ? record.status === 'Drop'
                            ? 'appeal_drop'
                            : 'appeal_filing'
                          : record.status === 'Drop'
                            ? 'notice_drop'
                            : 'notice_reply';
                        const res = await autoBillForLitigationStage({
                          client,
                          record,
                          scope,
                          forceIfDisabled: true,
                        });
                        queryClient.invalidateQueries({ queryKey: ['invoices'] });
                        queryClient.invalidateQueries({ queryKey: ['category_items', 'invoice'] });
                        window.dispatchEvent(new Event('clientify_db_change'));
                        if (res.status === 'created' && res.invoice) {
                          toast.success(`Invoice ${res.invoice.invoiceNo} (${res.invoice.status}) created!`);
                        } else if (res.status === 'skipped_duplicate' && res.invoice) {
                          toast.info(`Invoice ${res.invoice.invoiceNo} already exists for this stage.`);
                        } else {
                          toast.error('Please set a Fee > 0 in Settings -> Litigation Auto-Billing.');
                        }
                      } catch (err: any) {
                        toast.error(err?.message || 'Could not generate fee invoice');
                      } finally {
                        setIsGeneratingFeeInv(false);
                      }
                    }}
                    className="px-3 py-1.5 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 text-[11px] font-black cursor-pointer flex items-center gap-1.5 disabled:opacity-50"
                  >
                    <FaIcon className="fas fa-file-invoice-dollar text-[10px]" />
                    <span>{isGeneratingFeeInv ? 'Creating...' : 'Create Fee Invoice'}</span>
                  </button>
                </div>
              </div>
            )}

          </div>

          {/* Notice / Order PDF Document Vault */}
          <div className="bg-slate-50 p-5 rounded-2xl border border-slate-200/80 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span
                  className={`px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase ${
                    record.activeDocType === 'Order'
                      ? 'bg-emerald-100 text-emerald-800 border border-emerald-200'
                      : record.activeDocType === 'Notice'
                      ? 'bg-amber-100 text-amber-800 border border-amber-200'
                      : 'bg-slate-200 text-slate-600'
                  }`}
                >
                  {record.activeDocType === 'Order'
                    ? '⚖️ Order Copy PDF Active'
                    : record.activeDocType === 'Notice'
                    ? '📄 Notice Copy PDF Active'
                    : 'No PDF Stored'}
                </span>
                {record.activeDocName && (
                  <span className="text-xs font-mono font-bold text-slate-700 truncate max-w-[260px]">
                    {record.activeDocName}
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {record.activeDocDriveUrl && (
                  <a
                    href={record.activeDocDriveUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-2.5 py-1.5 rounded-xl bg-blue-50 border border-blue-200 text-blue-700 text-[10px] font-black uppercase hover:bg-blue-100"
                  >
                    Google Drive
                  </a>
                )}
                {record.activeDocGmailUrl && (
                  <a
                    href={record.activeDocGmailUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-2.5 py-1.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-[10px] font-black uppercase hover:bg-rose-100"
                  >
                    Gmail Link
                  </a>
                )}
                <button
                  type="button"
                  onClick={() => setIsDocModalOpen(true)}
                  className="px-3.5 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-[10px] font-black uppercase tracking-wider shadow-sm transition-colors"
                >
                  {record.activeDocType === 'Order'
                    ? 'Open / Share Order PDF'
                    : record.activeDocData || record.activeDocDriveId
                    ? 'View Notice / Upload Order PDF'
                    : 'Upload Notice / Order PDF'}
                </button>
              </div>
            </div>
            {record.noticeDocClearedForOrder && record.activeDocType === 'Order' && (
              <p className="text-[11px] font-semibold text-emerald-700">
                ✓ Prior Notice PDF copy was marked archived when the final Order PDF was saved.
              </p>
            )}

            {/* Quick Clickable Portal Case Folder Document Pills (Intimation / Notice / Reply / Hearing / Appeal / Order) */}
            {(record.portalDocuments?.length || record.intimationDocData || record.noticeDocData || record.replyDocData || record.orderDocData) ? (
              <div className="pt-2 border-t border-slate-200/80 flex flex-wrap items-center gap-2">
                <span className="text-[10px] font-black uppercase tracking-wider text-slate-500">
                  Portal Tabs:
                </span>
                {record.portalDocuments && record.portalDocuments.length > 0 ? (
                  record.portalDocuments.map((pd, i) => {
                    const cleanFile = (pd.fileName || '').replace(/\.pdf$/i, '').trim();
                    const cleanTitle = (pd.title || '').trim();
                    const isGeneric = (v: string) =>
                      !v || /^(notices?|orders?|replies|reply|appeals?|documents?|doc|pdf)$/i.test(v);
                    const displayName = !isGeneric(cleanFile)
                      ? cleanFile
                      : !isGeneric(cleanTitle)
                        ? cleanTitle
                        : `${pd.tab || 'Document'} ${i + 1}`;
                    return (
                      <button
                        key={`${pd.tab}-${i}`}
                        type="button"
                        onClick={() => {
                          setDocModalInitialKey(`portal_${i}_${pd.tab}`);
                          setIsDocModalOpen(true);
                        }}
                        title={pd.fileName || pd.title || pd.tab}
                        className="px-2.5 py-1 rounded-lg bg-white border border-indigo-200 hover:bg-indigo-50 text-indigo-700 text-xs font-bold flex items-center gap-1.5 shadow-2xs cursor-pointer max-w-[260px]"
                      >
                        <FaIcon className={`fas ${pd.dataUrl ? 'fa-file-pdf text-rose-500' : 'fa-file-alt text-indigo-500'} text-[11px]`} />
                        <span className="truncate">{pd.tab ? `${pd.tab}: ` : ''}{displayName}</span>
                      </button>
                    );
                  })
                ) : (
                  <>
                    {record.intimationDocData && (
                      <button
                        type="button"
                        onClick={() => { setDocModalInitialKey('intimation_doc'); setIsDocModalOpen(true); }}
                        className="px-2.5 py-1 rounded-lg bg-white border border-amber-200 text-amber-800 text-xs font-bold cursor-pointer"
                      >
                        📄 View Intimation PDF
                      </button>
                    )}
                    {record.noticeDocData && (
                      <button
                        type="button"
                        onClick={() => { setDocModalInitialKey('notice_doc'); setIsDocModalOpen(true); }}
                        className="px-2.5 py-1 rounded-lg bg-white border border-amber-200 text-amber-800 text-xs font-bold cursor-pointer"
                      >
                        📄 View Notice PDF
                      </button>
                    )}
                    {record.replyDocData && (
                      <button
                        type="button"
                        onClick={() => { setDocModalInitialKey('reply_doc'); setIsDocModalOpen(true); }}
                        className="px-2.5 py-1 rounded-lg bg-white border border-indigo-200 text-indigo-700 text-xs font-bold cursor-pointer"
                      >
                        ↩️ View Reply PDF
                      </button>
                    )}
                    {record.orderDocData && (
                      <button
                        type="button"
                        onClick={() => { setDocModalInitialKey('order_doc'); setIsDocModalOpen(true); }}
                        className="px-2.5 py-1 rounded-lg bg-white border border-emerald-200 text-emerald-700 text-xs font-bold cursor-pointer"
                      >
                        ⚖️ View Order PDF
                      </button>
                    )}
                  </>
                )}
              </div>
            ) : null}
          </div>

          {/* Preceding History / Escalation Trail & Complete Litigation Dates */}
          {(record.isReissued || record.previousNoticeRef || record.previousNoticeSection || record.oioRefNo || record.aioArn || record.priorNoticeDate || record.priorReplyDate || record.appealFiledDate || record.appealOrderDate) && (
            <div className="bg-indigo-50/70 p-4 rounded-2xl border border-indigo-200/80 space-y-2">
              <p className="text-[10px] font-black text-indigo-600 uppercase tracking-widest flex items-center gap-1.5">
                <span>🔁</span>
                <span>Full Case Chronology &amp; Escalation Dates</span>
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3 bg-white p-3.5 rounded-xl border border-indigo-100">
                {record.previousNoticeRef && (
                  <div>
                    <p className="text-[9px] font-bold text-slate-400 uppercase">Preceding Notice Ref</p>
                    <p className="text-xs font-black font-mono text-slate-800">{record.previousNoticeRef}</p>
                  </div>
                )}
                {record.previousNoticeSection && (
                  <div>
                    <p className="text-[9px] font-bold text-slate-400 uppercase">Preceding Section</p>
                    <p className="text-xs font-black text-slate-800">Section {record.previousNoticeSection}</p>
                  </div>
                )}
                {record.priorNoticeDate && (
                  <div>
                    <p className="text-[9px] font-bold text-slate-400 uppercase">Original Notice Date</p>
                    <p className="text-xs font-black font-mono text-slate-800">
                      {formatDisplayDate(record.priorNoticeDate)}
                      {record.priorNoticeDueDate ? ` (Due: ${formatDisplayDate(record.priorNoticeDueDate)})` : ''}
                    </p>
                  </div>
                )}
                {record.priorReplyDate && (
                  <div>
                    <p className="text-[9px] font-bold text-slate-400 uppercase">Notice Reply Date</p>
                    <p className="text-xs font-black font-mono text-emerald-700">
                      {formatDisplayDate(record.priorReplyDate)}
                      {record.priorReplyRef ? ` (${record.priorReplyRef})` : ''}
                    </p>
                  </div>
                )}
                {record.oioRefNo && (
                  <div>
                    <p className="text-[9px] font-bold text-slate-400 uppercase">Order-In-Original (OIO)</p>
                    <p className="text-xs font-black font-mono text-slate-800">{record.oioRefNo} ({formatDisplayDate(record.oioDate)})</p>
                  </div>
                )}
                {record.appealFiledDate && (
                  <div>
                    <p className="text-[9px] font-bold text-slate-400 uppercase">Appeal Filed Date (APL-01)</p>
                    <p className="text-xs font-black font-mono text-indigo-700">
                      {formatDisplayDate(record.appealFiledDate)}
                      {record.aioArn ? ` (${record.aioArn})` : ''}
                    </p>
                  </div>
                )}
                {(record.aioArn || record.appealOrderDate) && (
                  <div>
                    <p className="text-[9px] font-bold text-slate-400 uppercase">Order-In-Appeal (APL-04)</p>
                    <p className="text-xs font-black font-mono text-slate-800">
                      {record.aioRefNo || record.aioArn || 'APL-04'} ({formatDisplayDate(record.appealOrderDate || record.aioDate)})
                    </p>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* SECTION 5: Editable Case History & Grounds */}
          <div className="bg-slate-50 p-5 rounded-2xl border border-slate-200/80 space-y-2">
            <h4 className="text-xs font-black uppercase tracking-wider text-slate-700 mb-1">
              {isHighCourt ? 'Writ Petition Grounds & Bench Proceedings' : isTribunal ? 'Tribunal Appeal Grounds & Proceedings' : isAppeal ? 'Appeal Grounds & Hearing History' : 'Case History & Proceedings'}
            </h4>
            <EditableCaseHistory
              value={record.caseHistory || ''}
              onSave={handleSaveHistory}
            />
          </div>

          {/* SECTION 6: Staff Remarks & Internal Notes */}
          <div className="bg-slate-50 p-5 rounded-2xl border border-slate-200/80 space-y-2">
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-black uppercase tracking-wider text-slate-700">
                Staff Remarks & Internal Office Notes
              </h4>
              {!editingRemarks ? (
                <button
                  type="button"
                  onClick={() => {
                    setRemarksText(record.remarks || '');
                    setEditingRemarks(true);
                  }}
                  className="px-3 py-1 bg-indigo-50 hover:bg-indigo-100 text-indigo-600 rounded-lg text-[10px] font-black uppercase tracking-wider transition-colors"
                >
                  Edit Remarks
                </button>
              ) : (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={isSavingRemarks}
                    onClick={() => setEditingRemarks(false)}
                    className="px-3 py-1 bg-slate-200 hover:bg-slate-300 text-slate-600 rounded-lg text-[10px] font-black uppercase tracking-wider transition-colors"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={isSavingRemarks}
                    onClick={handleSaveRemarks}
                    className="px-3 py-1 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-[10px] font-black uppercase tracking-wider transition-colors"
                  >
                    {isSavingRemarks ? 'Saving...' : 'Save'}
                  </button>
                </div>
              )}
            </div>

            {!editingRemarks ? (
              <p className="text-xs font-medium text-slate-700 italic leading-relaxed whitespace-pre-wrap bg-white p-3.5 rounded-xl border border-slate-200/80">
                {record.remarks ? record.remarks : <span className="text-slate-400">No internal staff remarks recorded.</span>}
              </p>
            ) : (
              <textarea
                value={remarksText}
                onChange={(e) => setRemarksText(e.target.value)}
                rows={3}
                placeholder="Enter internal office remarks, team assignments, or follow-up notes..."
                className="w-full bg-white border border-slate-300 rounded-xl p-3 text-xs font-medium text-slate-800 outline-none focus:ring-2 focus:ring-indigo-600/20 focus:border-indigo-600 transition-all resize-y"
              />
            )}
          </div>

        </div>

        {/* Modal Footer */}
        <div className="px-6 py-4 bg-slate-50 border-t border-slate-200 flex items-center justify-between shrink-0">
          <span className="text-[11px] font-black text-slate-400 uppercase tracking-wider">
            GST Litigation Vault • {category} Module
          </span>
          <div className="flex items-center gap-3">
            {onEdit && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onEdit(record);
                }}
                className="px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-slate-900 text-white font-black text-xs uppercase tracking-wider transition-all shadow-md active:scale-95"
              >
                Modify Case
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="px-6 py-2.5 rounded-xl bg-slate-200 hover:bg-slate-300 text-slate-700 font-black text-xs uppercase tracking-wider transition-all"
            >
              Close
            </button>
          </div>
        </div>

      </div>
      <LitigationDocumentModal
        isOpen={isDocModalOpen}
        onClose={() => {
          setIsDocModalOpen(false);
          setDocModalInitialKey(undefined);
        }}
        record={record}
        client={client || null}
        category={category}
        initialDocKey={docModalInitialKey}
        onUpdateDocument={handleUpdateDocument}
      />

      {(isNotice || isAppeal) && (
        <GSTNoticeSyncModal
          isOpen={isPortalSyncOpen}
          onClose={() => setIsPortalSyncOpen(false)}
          clients={clients}
          existingRecords={[record]}
          defaultClientId={record.clientId}
          scopeCategory={isAppeal ? 'Appeal' : 'Notice'}
          targetRecord={record}
          onSynced={() => {
            setIsPortalSyncOpen(false);
            if (onDataChange) onDataChange();
          }}
        />
      )}
    </div>,
    document.body
  );
};

export default LitigationDetailModal;
