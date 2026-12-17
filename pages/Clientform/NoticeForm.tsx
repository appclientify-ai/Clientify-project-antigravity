import React, { useState, useMemo, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { LitigationRecord, LitigationCategory, LitigationStatus, Client } from '../../types';
import { api } from '../../services/api.ts';
import LitigationGuidelinesModal from '../../components/LitigationGuidelinesModal';
import {
  LitigationPortalSyncPanel,
  LitigationSyncApplyPayload,
} from '../../components/LitigationPortalSyncPanel';
import {
  archiveLitigationDocToGoogleVault,
  deleteFileFromDrive,
  getGoogleDriveAccessToken,
} from '../../services/googleWorkspace';
import { GSTNoticeSyncModal } from '../../components/GSTNoticeSyncModal';
import { calculateStatutoryAppealPreDeposit } from '../../services/litigationAutomationService';
import { formatDate } from '../../dateUtils';
import { toast } from 'sonner';
import FaIcon from '../../components/FaIcon';

interface NoticeFormProps {
  isOpen: boolean;
  onClose: () => void;
  onSave: (data: Partial<LitigationRecord>) => void;
  onDelete?: (id: string) => void;
  clients: Client[];
  category: LitigationCategory;
  initialData?: Partial<LitigationRecord> | null;
  isReissue?: boolean;
}

const SECTIONS_BY_CATEGORY: Record<string, string[]> = {
  Notice: ['73', '74', '61', '129', '130', '142', '148', 'DRC-01'],
  Appeal: ['107', '112', '108', 'APL-01', '107(1)', '107(11)'],
  Tribunal: ['112', '113', '108', '107', 'APL-05', '112(1)', '112(3)', '112(6)'],
  'High Court': ['117', '118', 'Art 226', 'Art 227', '117(1)'],
  HighCourt: ['117', '118', 'Art 226', 'Art 227', '117(1)']
};

const COMMON_PERIODS = ['2024-25', '2023-24', '2022-23', '2021-22'];

const FORM_SUGGESTIONS_BY_CATEGORY: Record<string, string[]> = {
  Notice: ['DRC-01', 'DRC-01A', 'ASMT-10', 'DRC-07', 'ASMT-12', 'REG-17', 'REG-31'],
  Appeal: ['APL-01', 'APL-02', 'APL-04', 'Order-in-Original', 'Rectification'],
  Tribunal: ['APL-05', 'GSTAT-01', 'APL-04 (OIA)'],
  'High Court': ['Writ Petition (Art 226)', 'GSTAT Appeal u/s 117'],
  HighCourt: ['Writ Petition (Art 226)', 'GSTAT Appeal u/s 117'],
};

export const NoticeForm: React.FC<NoticeFormProps> = ({
  isOpen,
  onClose,
  onSave,
  onDelete,
  clients: propClients,
  category,
  initialData,
  isReissue
}) => {
  const isNotice = category === 'Notice';
  const isAppeal = category === 'Appeal';
  const isTribunal = category === 'Tribunal';
  const isHighCourt = (category as string) === 'HighCourt' || (category as string) === 'High Court';

  const [isGuidelinesOpen, setIsGuidelinesOpen] = useState(false);
  const [isPortalNoticeSyncOpen, setIsPortalNoticeSyncOpen] = useState(false);
  const [showPortalSync, setShowPortalSync] = useState(false);
  const [isUploadingDoc, setIsUploadingDoc] = useState(false);
  const noticeDocInputRef = useRef<HTMLInputElement>(null);
  const orderDocInputRef = useRef<HTMLInputElement>(null);

  const [formData, setFormData] = useState<Partial<LitigationRecord>>({
    status: 'Pending',
    category: category,
    formType: '',
    taxPeriod: '',
    section: '',
    referenceNo: '',
    arn: '',
    din: '',
    filingNo: '',
    caseNo: '',
    issuingAuthority: '',
    oioRefNo: '',
    oioDate: '',
    issuedDate: '',
    dueDate: '',
    filedDate: '',
    hearingDate: '',
    replyReferenceNo: '',
    orderDate: '',
    taxAmount: undefined,
    interestAmount: undefined,
    penaltyAmount: undefined,
    totalDemandAmount: undefined,
    preDepositAmount: undefined,
    remarks: '',
    isReissued: false,
    caseHistory: '',
    activeDocType: undefined,
    activeDocData: '',
    activeDocName: '',
    activeDocDriveId: '',
    activeDocDriveUrl: '',
    activeDocGmailId: '',
    activeDocGmailUrl: '',
    activeDocGmailAccount: '',
    activeDocSavedAt: '',
    noticeDocClearedForOrder: false,
  });

  const [dbClients, setDbClients] = useState<Client[]>(propClients || []);
  const [searchQuery, setSearchQuery] = useState('');
  const [isDropdownOpen, setIsDropdownOpen] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    if (propClients && propClients.length > 0) {
      setDbClients(propClients);
    }
  }, [propClients]);

  useEffect(() => {
    if (isOpen) {
      setIsSubmitting(false);
      setConfirmDelete(false);
      if (!propClients || propClients.length === 0) {
        api.getClients().then(setDbClients);
      }
    }
  }, [isOpen, propClients]);

  useEffect(() => {
    if (initialData) {
      if (isReissue) {
        const { _id, isDemandPaid, id, ...rest } = initialData as any;
        delete rest.id;
        delete rest._id;

        const oDate = initialData.orderDate || initialData.aioDate || initialData.tioDate || initialData.issuedDate || new Date().toISOString().split('T')[0];
        let nextDueDate = '';
        if (oDate) {
          const d = new Date(oDate);
          if (!isNaN(d.getTime())) {
            d.setDate(d.getDate() + 90);
            nextDueDate = d.toISOString().split('T')[0];
          }
        }

        const prevCategory = initialData.category || 'APPEAL';
        const prevDetails = `\n\n--- PREVIOUS ${prevCategory.toUpperCase()} DETAILS ---\nOrder Ref: ${initialData.referenceNo || 'N/A'}\nOrder Date: ${oDate}\nSection: ${initialData.section ? `U/s ${initialData.section}` : 'N/A'}\nPrevious Due: ${initialData.dueDate || 'N/A'}\nFiled Date: ${initialData.filedDate || 'N/A'}`;

        const defaultSection = category === 'Tribunal' ? '112' : (category === 'HighCourt' || (category as string) === 'High Court' ? '117' : initialData.section || '');
        const preDep =
          category === 'Appeal' && !initialData.preDepositAmount
            ? calculateStatutoryAppealPreDeposit(initialData.taxAmount, initialData.totalDemandAmount).amount || undefined
            : initialData.preDepositAmount;

        setFormData({
          ...rest,
          category: category,
          status: 'Pending',
          referenceNo: initialData.referenceNo || '',
          section: defaultSection,
          issuedDate: oDate,
          dueDate: nextDueDate || initialData.dueDate || '',
          filedDate: '',
          replyReferenceNo: '',
          orderDate: oDate,
          preDepositAmount: preDep,
          remarks: (rest.remarks ? rest.remarks + '\n' : '') + prevDetails,
          isReissued: true,
          // Start escalated stage without carrying stale lower-stage Notice PDF
          activeDocType: undefined,
          activeDocData: '',
          activeDocName: '',
          activeDocDriveId: '',
          activeDocDriveUrl: '',
          activeDocGmailId: '',
          activeDocGmailUrl: '',
          activeDocGmailAccount: '',
          activeDocSavedAt: '',
          noticeDocClearedForOrder: false,
        });
      } else {
        setFormData({
          ...initialData,
          category: category,
          status: (initialData.status as string) === 'Dropped' ? 'Drop' : (initialData.status || 'Pending'),
          formType: initialData.formType || '',
          arn: initialData.arn || '',
          din: initialData.din || '',
          issuingAuthority: initialData.issuingAuthority || '',
          oioRefNo: initialData.oioRefNo || '',
          oioDate: initialData.oioDate || '',
          filingNo: initialData.filingNo || '',
          caseNo: initialData.caseNo || '',
          filedDate: initialData.filedDate || '',
          hearingDate: initialData.hearingDate || '',
          replyReferenceNo: initialData.replyReferenceNo || '',
          orderDate: initialData.orderDate || initialData.aioDate || initialData.tioDate || initialData.oioDate || '',
          caseHistory: initialData.caseHistory || ''
        });
      }
      setSearchQuery(initialData.clientName || '');
    } else {
      setFormData({
        status: 'Pending',
        category: category,
        formType: '',
        taxPeriod: '',
        section: '',
        referenceNo: '',
        arn: '',
        din: '',
        filingNo: '',
        caseNo: '',
        issuingAuthority: '',
        oioRefNo: '',
        oioDate: '',
        issuedDate: '',
        dueDate: '',
        filedDate: '',
        hearingDate: '',
        replyReferenceNo: '',
        orderDate: '',
        taxAmount: undefined,
        interestAmount: undefined,
        penaltyAmount: undefined,
        totalDemandAmount: undefined,
        preDepositAmount: undefined,
        remarks: '',
        isReissued: false,
        caseHistory: '',
        activeDocType: undefined,
        activeDocData: '',
        activeDocName: '',
        activeDocDriveId: '',
        activeDocDriveUrl: '',
        activeDocGmailId: '',
        activeDocGmailUrl: '',
        activeDocGmailAccount: '',
        activeDocSavedAt: '',
        noticeDocClearedForOrder: false,
      });
      setSearchQuery('');
    }
    setShowPortalSync(false);
  }, [initialData, isOpen, category, isReissue]);

  // Selected client lookup
  const selectedClient = useMemo(() => {
    if (formData.clientId) {
      return dbClients.find(c => c.id === formData.clientId);
    }
    return null;
  }, [dbClients, formData.clientId]);

  const filteredClients = useMemo(() => {
    const s = searchQuery.toLowerCase().trim();
    if (!s) return [];
    return dbClients.filter(c => 
      (c.tradeName || '').toLowerCase().includes(s) || 
      (c.gstProfile?.gstin || '').toLowerCase().includes(s) ||
      (c.legalName || '').toLowerCase().includes(s)
    );
  }, [dbClients, searchQuery]);

  const handleClientSelect = (client: Client) => {
    setFormData(prev => ({ 
      ...prev, 
      clientId: client.id, 
      clientName: client.tradeName || client.legalName 
    }));
    setSearchQuery(client.tradeName || client.legalName);
    setIsDropdownOpen(false);
  };

  const handleClearClient = () => {
    setFormData(prev => ({
      ...prev,
      clientId: '',
      clientName: ''
    }));
    setSearchQuery('');
    setIsDropdownOpen(true);
  };

  const addDaysToDate = (baseDateStr: string, days: number) => {
    if (!baseDateStr) return;
    const d = new Date(baseDateStr);
    if (isNaN(d.getTime())) return;
    d.setDate(d.getDate() + days);
    const newDueDate = d.toISOString().split('T')[0];
    setFormData(prev => ({ ...prev, dueDate: newDueDate }));
  };

  const handleAmountChange = (
    field: 'taxAmount' | 'interestAmount' | 'penaltyAmount' | 'totalDemandAmount' | 'preDepositAmount',
    rawVal: string
  ) => {
    const num = rawVal.trim() === '' ? undefined : Number(rawVal);
    const cleanNum = num !== undefined && Number.isFinite(num) ? num : undefined;

    setFormData(prev => {
      const next = { ...prev, [field]: cleanNum };
      if (field === 'taxAmount' || field === 'interestAmount' || field === 'penaltyAmount') {
        const sum =
          (Number(next.taxAmount) || 0) +
          (Number(next.interestAmount) || 0) +
          (Number(next.penaltyAmount) || 0);
        if (sum > 0) {
          next.totalDemandAmount = Number(sum.toFixed(2));
        }
      }
      if (isAppeal && (field === 'taxAmount' || field === 'totalDemandAmount') && !prev.preDepositAmount) {
        const preDep = calculateStatutoryAppealPreDeposit(next.taxAmount, next.totalDemandAmount).amount;
        if (preDep > 0) next.preDepositAmount = preDep;
      }
      return next;
    });
  };

  const applyPortalSyncPayload = (payload: LitigationSyncApplyPayload) => {
    const matched = payload.matchedClientId
      ? dbClients.find(c => c.id === payload.matchedClientId)
      : undefined;

    if (matched) {
      setSearchQuery(matched.tradeName || matched.legalName);
    }

    setFormData(prev => {
      const replacingNoticeWithOrder =
        payload.activeDocType === 'Order' &&
        (prev.activeDocType === 'Notice' || Boolean(payload.noticeDocClearedForOrder));

      const next: Partial<LitigationRecord> = {
        ...prev,
        ...(matched
          ? { clientId: matched.id, clientName: matched.tradeName || matched.legalName }
          : {}),
        formType: payload.formType || prev.formType,
        referenceNo: payload.referenceNo || prev.referenceNo,
        arn: payload.arn || prev.arn,
        din: payload.din || prev.din,
        filingNo: payload.filingNo || prev.filingNo,
        oioRefNo: payload.oioRefNo || prev.oioRefNo,
        oioDate: payload.oioDate || prev.oioDate,
        section: payload.section || prev.section,
        taxPeriod: payload.taxPeriod || prev.taxPeriod,
        issuingAuthority: payload.issuingAuthority || prev.issuingAuthority,
        issuedDate: payload.issuedDate || prev.issuedDate,
        dueDate: payload.dueDate || prev.dueDate,
        filedDate: payload.filedDate || prev.filedDate,
        hearingDate: payload.hearingDate || prev.hearingDate,
        orderDate: payload.orderDate || prev.orderDate,
        taxAmount: payload.taxAmount !== undefined ? payload.taxAmount : prev.taxAmount,
        interestAmount: payload.interestAmount !== undefined ? payload.interestAmount : prev.interestAmount,
        penaltyAmount: payload.penaltyAmount !== undefined ? payload.penaltyAmount : prev.penaltyAmount,
        totalDemandAmount:
          payload.totalDemandAmount !== undefined ? payload.totalDemandAmount : prev.totalDemandAmount,
        preDepositAmount:
          payload.preDepositAmount !== undefined ? payload.preDepositAmount : prev.preDepositAmount,
        status: payload.suggestedStatus || prev.status,
      };

      if (payload.activeDocData) {
        next.activeDocType = payload.activeDocType;
        next.activeDocData = payload.activeDocData;
        next.activeDocName = payload.activeDocName;
        next.activeDocDriveId = payload.activeDocDriveId || '';
        next.activeDocDriveUrl = payload.activeDocDriveUrl || '';
        next.activeDocGmailId = payload.activeDocGmailId || '';
        next.activeDocGmailUrl = payload.activeDocGmailUrl || '';
        next.activeDocGmailAccount = payload.activeDocGmailAccount || '';
        next.activeDocSavedAt = payload.activeDocSavedAt || new Date().toISOString();
        next.noticeDocClearedForOrder = replacingNoticeWithOrder || payload.activeDocType === 'Order';
      }

      return next;
    });
  };

  const handleFormDocUpload = (targetDocType: 'Notice' | 'Order') => (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    if (file.size > 15 * 1024 * 1024) {
      toast.error('Document size must be under 15MB');
      return;
    }

    const reader = new FileReader();
    reader.onload = async ev => {
      const base64 = String(ev.target?.result || '');
      if (!base64) return;

      setIsUploadingDoc(true);
      try {
        const hadNoticeDoc =
          formData.activeDocType === 'Notice' ||
          Boolean(formData.activeDocData || formData.activeDocDriveId);
        const previousNoticeDriveId =
          targetDocType === 'Order' && formData.activeDocType === 'Notice'
            ? formData.activeDocDriveId
            : undefined;

        let extracted: Record<string, any> = {};
        if (file.name.toLowerCase().endsWith('.pdf')) {
          try {
            const res = await api.parseLitigationPdf(base64, file.name, category);
            extracted = res.parsed || {};
          } catch {
            // Non-blocking fallback for scanned PDFs
          }
        }

        const matchedFromPdf = extracted.gstin
          ? dbClients.find(
              c =>
                (c.gstProfile?.gstin || '').trim().toUpperCase() ===
                String(extracted.gstin).trim().toUpperCase()
            )
          : undefined;
        const activeClientObj = matchedFromPdf || selectedClient;

        let cloudMeta: Partial<LitigationRecord> = {
          activeDocDriveId: '',
          activeDocDriveUrl: '',
          activeDocGmailId: '',
          activeDocGmailUrl: '',
          activeDocGmailAccount: '',
          activeDocSavedAt: new Date().toISOString(),
        };

        if (getGoogleDriveAccessToken()) {
          const archived = await archiveLitigationDocToGoogleVault({
            dataUrl: base64,
            fileName: file.name,
            gstin: activeClientObj?.gstProfile?.gstin || extracted.gstin || '',
            clientName:
              activeClientObj?.tradeName ||
              activeClientObj?.legalName ||
              formData.clientName ||
              'Client',
            category,
            docType: targetDocType,
            formType: extracted.formType || formData.formType,
            referenceNo: extracted.referenceNo || formData.referenceNo,
            arn: extracted.arn || formData.arn,
            previousNoticeDriveId,
          });
          cloudMeta = {
            activeDocDriveId: archived.driveId || '',
            activeDocDriveUrl: archived.driveUrl || '',
            activeDocGmailId: archived.gmailId || '',
            activeDocGmailUrl: archived.gmailUrl || '',
            activeDocGmailAccount: archived.gmailAccount || '',
            activeDocSavedAt: archived.savedAt || new Date().toISOString(),
          };
          if (archived.warnings.length > 0) {
            toast.warning(archived.warnings[0]);
          }
        } else if (previousNoticeDriveId) {
          await deleteFileFromDrive(previousNoticeDriveId, { interactive: false });
        }

        if (matchedFromPdf && !formData.clientId) {
          setSearchQuery(matchedFromPdf.tradeName || matchedFromPdf.legalName);
        }

        setFormData(prev => ({
          ...prev,
          ...(matchedFromPdf && !prev.clientId
            ? {
                clientId: matchedFromPdf.id,
                clientName: matchedFromPdf.tradeName || matchedFromPdf.legalName,
              }
            : {}),
          formType: extracted.formType || prev.formType,
          arn: extracted.arn || prev.arn,
          din: extracted.din || prev.din,
          issuingAuthority: extracted.issuingAuthority || prev.issuingAuthority,
          referenceNo:
            targetDocType === 'Notice'
              ? extracted.referenceNo || prev.referenceNo
              : prev.referenceNo || extracted.referenceNo,
          section: extracted.section || prev.section,
          taxPeriod: extracted.taxPeriod || prev.taxPeriod,
          issuedDate: extracted.issuedDate || prev.issuedDate,
          dueDate: extracted.dueDate || prev.dueDate,
          hearingDate: extracted.hearingDate || prev.hearingDate,
          orderDate:
            targetDocType === 'Order'
              ? extracted.orderDate || prev.orderDate || new Date().toISOString().split('T')[0]
              : prev.orderDate,
          taxAmount: extracted.taxAmount !== undefined ? extracted.taxAmount : prev.taxAmount,
          interestAmount:
            extracted.interestAmount !== undefined ? extracted.interestAmount : prev.interestAmount,
          penaltyAmount:
            extracted.penaltyAmount !== undefined ? extracted.penaltyAmount : prev.penaltyAmount,
          totalDemandAmount:
            extracted.totalDemandAmount !== undefined
              ? extracted.totalDemandAmount
              : prev.totalDemandAmount,
          preDepositAmount:
            extracted.preDepositAmount !== undefined
              ? extracted.preDepositAmount
              : prev.preDepositAmount,
          status:
            targetDocType === 'Order' &&
            (prev.status === 'Pending' || prev.status === 'Filed') &&
            (extracted.suggestedStatus === 'Drop' || extracted.suggestedStatus === 'Demand')
              ? extracted.suggestedStatus
              : prev.status,
          ...cloudMeta,
          activeDocType: targetDocType,
          activeDocData: base64,
          activeDocName: file.name,
          noticeDocClearedForOrder:
            targetDocType === 'Order' ? Boolean(hadNoticeDoc || prev.noticeDocClearedForOrder) : false,
        }));

        toast.success(
          targetDocType === 'Order'
            ? 'Order PDF uploaded & prior Notice PDF deleted!'
            : 'Notice PDF uploaded & parsed!'
        );
      } catch (err: any) {
        toast.error(err?.message || 'Document upload failed');
      } finally {
        setIsUploadingDoc(false);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleClearFormDoc = async () => {
    if (formData.activeDocDriveId) {
      await deleteFileFromDrive(formData.activeDocDriveId, { interactive: false });
    }
    setFormData(prev => ({
      ...prev,
      activeDocType: undefined,
      activeDocData: '',
      activeDocName: '',
      activeDocDriveId: '',
      activeDocDriveUrl: '',
      activeDocGmailId: '',
      activeDocGmailUrl: '',
      activeDocSavedAt: '',
    }));
    toast.info('Attached PDF removed');
  };

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    
    if (!formData.clientId && !formData.clientName) {
      alert('Please select a Taxpayer / Client.');
      return;
    }

    setIsSubmitting(true);
    try {
      const finalStatus = (formData.status as string) === 'Dropped' ? 'Drop' : (formData.status || 'Pending');
      let finalOrderDate = formData.orderDate;
      if (!finalOrderDate && (finalStatus === 'Drop' || finalStatus === 'Demand')) {
        finalOrderDate = formData.issuedDate || new Date().toISOString().split('T')[0];
      }

      const finalData: Partial<LitigationRecord> = {
        ...formData,
        status: finalStatus as LitigationStatus,
        orderDate: finalOrderDate
      };

      // Synchronize date fields for compatibility across all views (Tribunal, High Court, Appeal, Notice)
      if (finalData.orderDate) {
        if (!finalData.aioDate) finalData.aioDate = finalData.orderDate;
        if (!finalData.tioDate) finalData.tioDate = finalData.orderDate;
        if (!finalData.oioDate) finalData.oioDate = finalData.orderDate;
      } else {
        const fallback = finalData.aioDate || finalData.tioDate || finalData.oioDate || finalData.issuedDate;
        if (fallback) {
          finalData.orderDate = fallback;
        }
      }

      await onSave(finalData);
      onClose();
    } catch (err) {
      console.error('Failed to save record:', err);
    } finally {
      setIsSubmitting(false);
    }
  };

  const isEditing = !!initialData?.id && !isReissue;
  const sectionSuggestions = SECTIONS_BY_CATEGORY[category] || SECTIONS_BY_CATEGORY['Notice'];

  if (typeof document === 'undefined') return null;

  return createPortal(
    <div className="fixed inset-0 z-[999999] flex items-center justify-center bg-slate-950/70 backdrop-blur-md p-3 sm:p-4 overflow-y-auto animate-in fade-in duration-200">
      <form 
        onSubmit={handleSubmit}
        className="w-full max-w-2xl bg-white dark:bg-slate-900 rounded-[2rem] shadow-2xl border border-slate-200 dark:border-slate-800 flex flex-col max-h-[92vh] overflow-hidden animate-in zoom-in-95 my-auto"
      >
        {/* Header */}
        <div className="px-6 py-4 bg-slate-900 text-white flex items-center justify-between shrink-0">
          <div>
            <div className="flex items-center gap-2 mb-1">
              <span className="px-2.5 py-0.5 rounded-md bg-indigo-500/20 text-indigo-300 border border-indigo-500/30 font-black text-[10px] uppercase tracking-wider">
                {category} Module
              </span>
              {isEditing && (
                <span className="px-2 py-0.5 rounded-md bg-amber-500/20 text-amber-300 font-bold text-[10px] uppercase">
                  Editing Mode
                </span>
              )}
            </div>
            <h3 className="text-lg sm:text-xl font-black text-white tracking-tight">
              {isEditing 
                ? `Modify GST ${category}` 
                : isReissue 
                ? `Escalate / Move to ${category}` 
                : `Add New GST ${category}`}
            </h3>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowPortalSync(s => !s)}
              className={`px-3 py-1.5 rounded-xl border font-black text-xs uppercase tracking-wider transition-all flex items-center gap-1.5 shadow-sm ${
                showPortalSync
                  ? 'bg-emerald-500 text-white border-emerald-400'
                  : 'bg-indigo-600 text-white border-indigo-400 hover:bg-indigo-500'
              }`}
              title="Login to GST Portal or Upload Notice/Order PDF to auto-fill & sync Gmail Vault"
            >
              <FaIcon className="fas fa-bolt text-[11px]" />
              <span>Portal / PDF Sync</span>
            </button>
            <button
              type="button"
              onClick={() => setIsGuidelinesOpen(true)}
              className="px-3 py-1.5 rounded-xl bg-indigo-600/40 hover:bg-indigo-600 text-indigo-200 hover:text-white border border-indigo-400/30 font-black text-xs uppercase tracking-wider transition-all flex items-center gap-1.5 shadow-sm"
              title="View Complete Statutory Guidelines for Notice, Appeal, Tribunal & High Court"
            >
              <span>⚖️</span>
              <span className="hidden sm:inline">Litigation Guide</span>
            </button>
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

        {/* Scrollable Form Body */}
        <div className="p-5 sm:p-6 space-y-6 overflow-y-auto no-scrollbar flex-1 text-slate-900">
          
          {isNotice && (
            <div className="bg-gradient-to-r from-amber-50 to-orange-50 border border-amber-200 rounded-2xl p-4 flex items-start gap-3 shadow-xs animate-in slide-in-from-top-2 duration-300">
              <span className="text-xl">📩</span>
              <div className="space-y-1 flex-1">
                <div className="flex items-center justify-between flex-wrap gap-1">
                  <h4 className="text-xs font-black text-amber-900 uppercase tracking-wide">GST Notice Statutory Guideline</h4>
                  <span className="text-[10px] font-black text-amber-800 bg-amber-100 px-2 py-0.5 rounded border border-amber-200 uppercase">
                    30 Days Reply Deadline
                  </span>
                </div>
                <p className="text-[11px] text-slate-700 font-medium leading-relaxed">
                  GST Notices are issued under <strong>Section 73</strong> (Non-fraud / determination of tax), <strong>Section 74</strong> (Fraud / wilful misstatement / suppression), <strong>Section 61</strong> (Scrutiny of Returns - ASMT-10), <strong>Section 129/130</strong> (E-Way Bill & Transit Detention), or <strong>DRC-01/01A</strong>. Standard statutory reply deadline is <strong>30 days</strong> from date of service in Form DRC-06 or ASMT-11.
                </p>
              </div>
            </div>
          )}

          {isAppeal && (
            <div className="bg-gradient-to-r from-blue-50 to-indigo-50 border border-blue-200 rounded-2xl p-4 flex items-start gap-3 shadow-xs animate-in slide-in-from-top-2 duration-300">
              <span className="text-xl">⚖️</span>
              <div className="space-y-1 flex-1">
                <div className="flex items-center justify-between flex-wrap gap-1">
                  <h4 className="text-xs font-black text-indigo-900 uppercase tracking-wide">GST First Appeal Guideline (Section 107)</h4>
                  <span className="text-[10px] font-black text-indigo-800 bg-indigo-100 px-2 py-0.5 rounded border border-indigo-200 uppercase">
                    Section 107 • Form APL-01
                  </span>
                </div>
                <p className="text-[11px] text-slate-700 font-medium leading-relaxed">
                  First Appeals against Adjudication Orders before the Appellate Authority (JC/ADC/Comm Appeals) are filed under <strong>Section 107 of CGST Act</strong> in <strong>Form GST APL-01</strong> within <strong>90 days (3 months)</strong> of receiving the order. Condonation of delay up to 30 extra days is permissible u/s 107(4) with valid reasons. Mandatory pre-deposit is <strong>10% of disputed tax demand</strong> (max ₹25 Cr each CGST/SGST).
                </p>
              </div>
            </div>
          )}

          {isTribunal && (
            <div className="bg-gradient-to-r from-purple-50 to-indigo-50 border border-purple-200 rounded-2xl p-4 flex items-start gap-3 shadow-xs animate-in slide-in-from-top-2 duration-300">
              <span className="text-xl">🏛️</span>
              <div className="space-y-1 flex-1">
                <div className="flex items-center justify-between flex-wrap gap-1">
                  <h4 className="text-xs font-black text-purple-900 uppercase tracking-wide">GST Appellate Tribunal (GSTAT) Guideline (Section 112)</h4>
                  <span className="text-[10px] font-black text-purple-800 bg-purple-100 px-2 py-0.5 rounded border border-purple-200 uppercase">
                    Section 112 • Form APL-05
                  </span>
                </div>
                <p className="text-[11px] text-slate-700 font-medium leading-relaxed">
                  Appeals before the GST Appellate Tribunal (GSTAT) are filed under <strong>Section 112 of CGST Act</strong> in <strong>Form GST APL-05</strong> within <strong>90 days (3 months)</strong> of communication of the Order-in-Appeal (u/s 107) or Revisional Order (u/s 108). Statutory pre-deposit is <strong>20% of disputed tax demand</strong> (in addition to 10% paid at First Appeal stage). Delay condonation up to 180 days is permitted under Section 112(6) upon showing sufficient cause.
                </p>
              </div>
            </div>
          )}

          {isHighCourt && (
            <div className="bg-gradient-to-r from-slate-100 to-indigo-50 border border-slate-200 rounded-2xl p-4 flex items-start gap-3 shadow-xs animate-in slide-in-from-top-2 duration-300">
              <span className="text-xl">🏛️</span>
              <div className="space-y-1 flex-1">
                <div className="flex items-center justify-between flex-wrap gap-1">
                  <h4 className="text-xs font-black text-slate-900 uppercase tracking-wide">High Court Litigation Guideline (Section 117 / Article 226)</h4>
                  <span className="text-[10px] font-black text-slate-800 bg-slate-200 px-2 py-0.5 rounded border border-slate-300 uppercase">
                    Section 117 • Art 226/227
                  </span>
                </div>
                <p className="text-[11px] text-slate-700 font-medium leading-relaxed">
                  Statutory Appeals against GSTAT orders involving substantial questions of law are filed under <strong>Section 117 of CGST Act</strong> within <strong>180 days</strong>. Constitutional Writ Petitions under <strong>Article 226 / Article 227 of the Constitution of India</strong> can be invoked against orders passed in violation of principles of natural justice, lack of jurisdiction, or unconstitutionality.
                </p>
              </div>
            </div>
          )}

          {/* SECTION 1: Taxpayer / Client Selection */}
          <div className="bg-slate-50 p-4 rounded-2xl border border-slate-200/80 space-y-3">
            <div className="flex items-center justify-between">
              <label className="text-[11px] font-black uppercase text-slate-500 tracking-wider flex items-center gap-1.5">
                <svg className="h-4 w-4 text-indigo-600" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5M9 7h1m-1 4h1m4-4h1m-1 4h1m-5 10v-5a1 1 0 011-1h2a1 1 0 011 1v5m-4 0h4" /></svg>
                1. Select Taxpayer / Client
              </label>
              {selectedClient && (
                <button
                  type="button"
                  onClick={handleClearClient}
                  className="text-[10px] font-black uppercase text-indigo-600 hover:text-indigo-800 bg-indigo-50 px-2.5 py-1 rounded-lg border border-indigo-100 hover:bg-indigo-100 transition-all flex items-center gap-1"
                >
                  <svg className="h-3 w-3" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" /></svg>
                  Change Taxpayer
                </button>
              )}
            </div>

            {selectedClient ? (
              <div className="space-y-2">
                <div className="bg-white p-3.5 rounded-xl border border-indigo-200 shadow-xs flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-black text-slate-900 truncate">{selectedClient.tradeName || selectedClient.legalName}</p>
                    <div className="flex items-center gap-2 mt-0.5">
                      <span className="text-[11px] font-mono font-black text-indigo-700 bg-indigo-50 px-2 py-0.5 rounded border border-indigo-100">
                        {selectedClient.gstProfile?.gstin || 'NO GSTIN'}
                      </span>
                      {selectedClient.legalName && selectedClient.tradeName && (
                        <span className="text-[10px] font-bold text-slate-400 truncate">
                          ({selectedClient.legalName})
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="h-8 w-8 rounded-full bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0">
                    <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" /></svg>
                  </div>
                </div>
                {(isNotice || isAppeal) && selectedClient.gstProfile?.gstin && (
                  <div className="bg-emerald-50/90 border border-emerald-200 rounded-xl px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2.5">
                    <div className="min-w-0 text-[11px] text-emerald-950 leading-snug">
                      <div className="font-black uppercase tracking-wider text-emerald-800 flex items-center gap-1.5">
                        <FaIcon className="fas fa-history text-[10px]" />
                        <span>
                          {(isAppeal
                            ? selectedClient.gstProfile?.lastAppealSyncDate
                            : selectedClient.gstProfile?.lastNoticeSyncDate)
                            ? `Last ${category} Portal Sync: ${formatDate(
                                isAppeal
                                  ? selectedClient.gstProfile?.lastAppealSyncDate
                                  : selectedClient.gstProfile?.lastNoticeSyncDate
                              )}`
                            : `No Prior ${category} Portal Sync Stored`}
                        </span>
                      </div>
                      <p className="text-[10px] font-semibold text-emerald-800/80 mt-0.5">
                        Fetches only notices/orders after last synced date &amp; auto-matches new orders with this party&apos;s old notices.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setIsPortalNoticeSyncOpen(true)}
                      className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-black uppercase tracking-wider shadow-xs transition-all cursor-pointer active:scale-95 flex items-center gap-1.5 shrink-0"
                    >
                      <FaIcon className="fas fa-cloud-download-alt text-[10px]" />
                      <span>
                        {(isAppeal
                          ? selectedClient.gstProfile?.lastAppealSyncDate
                          : selectedClient.gstProfile?.lastNoticeSyncDate)
                          ? 'Sync After Last Date'
                          : 'Auto-Fetch From Portal'}
                      </span>
                    </button>
                  </div>
                )}
              </div>
            ) : formData.clientName && !formData.clientId ? (
              <div className="bg-white p-3.5 rounded-xl border border-amber-200 shadow-xs flex items-center justify-between gap-3">
                <div>
                  <p className="text-sm font-black text-slate-900">{formData.clientName}</p>
                  <p className="text-[10px] text-amber-600 font-bold">Unlinked client record</p>
                </div>
                <button
                  type="button"
                  onClick={handleClearClient}
                  className="text-xs font-bold text-indigo-600 hover:underline"
                >
                  Search & Link
                </button>
              </div>
            ) : (
              <div className="relative">
                <div className="relative">
                  <input
                    required
                    type="text"
                    className="w-full bg-white border border-slate-300 rounded-xl py-3 pl-10 pr-4 font-bold text-xs text-slate-900 placeholder:text-slate-400 focus:ring-2 focus:ring-indigo-600/20 focus:border-indigo-600 outline-none transition-all uppercase"
                    placeholder="Type Trade Name, Legal Name, or GSTIN..."
                    value={searchQuery}
                    onChange={(e) => {
                      setSearchQuery(e.target.value);
                      setIsDropdownOpen(true);
                    }}
                    onFocus={() => setIsDropdownOpen(true)}
                  />
                  <svg className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" /></svg>
                </div>

                {isDropdownOpen && filteredClients.length > 0 && (
                  <div className="absolute top-full mt-1.5 z-50 left-0 right-0 bg-white border border-slate-200 rounded-xl shadow-2xl max-h-56 overflow-y-auto divide-y divide-slate-100">
                    {filteredClients.map(c => (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => handleClientSelect(c)}
                        className="w-full text-left px-4 py-3 hover:bg-indigo-50/80 transition-colors flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <p className="text-xs font-black text-slate-900 truncate">{c.tradeName || c.legalName}</p>
                          {c.legalName && c.tradeName && <p className="text-[10px] text-slate-400 font-medium truncate">{c.legalName}</p>}
                        </div>
                        <span className="text-[10px] font-mono font-black text-indigo-600 bg-indigo-50 px-2 py-0.5 rounded border border-indigo-100 shrink-0">
                          {c.gstProfile?.gstin || 'NO GSTIN'}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
                {isDropdownOpen && searchQuery && filteredClients.length === 0 && (
                  <div className="absolute top-full mt-1.5 z-50 left-0 right-0 bg-white border border-slate-200 rounded-xl shadow-xl p-4 text-center text-xs font-bold text-slate-400">
                    No clients found matching "{searchQuery}"
                  </div>
                )}
              </div>
            )}
          </div>

          {showPortalSync && (
            <LitigationPortalSyncPanel
              category={category}
              client={selectedClient || null}
              clients={dbClients}
              existingDocType={formData.activeDocType}
              existingDocName={formData.activeDocName}
              existingDocDriveId={formData.activeDocDriveId}
              onApply={applyPortalSyncPayload}
              onClose={() => setShowPortalSync(false)}
            />
          )}

          {/* SECTION 2: Notice / Appeal Specifications */}
          <div className="space-y-4">
            <label className="text-[11px] font-black uppercase text-slate-500 tracking-wider flex items-center gap-1.5">
              <svg className="h-4 w-4 text-indigo-600" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>
              2. {category} Specifications & Provisions
            </label>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {/* Section */}
              <div className="space-y-1.5">
                <label className="text-[10px] font-black uppercase text-slate-500 tracking-wider block">
                  {isTribunal ? 'Tribunal Provision / Section / Form' : isAppeal ? 'Appeal Provision / Section / Form' : 'Act / Section'} <span className="text-red-500">*</span>
                </label>
                <input
                  required
                  type="text"
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3 font-bold text-xs outline-none focus:bg-white focus:ring-2 focus:ring-indigo-600/20 focus:border-indigo-600 uppercase"
                  placeholder={isTribunal ? 'e.g. 112, 113, APL-05, GSTAT-01...' : isAppeal ? 'e.g. 107, APL-01, 107(1)...' : 'e.g. 73, 74, 129, 61...'}
                  value={formData.section || ''}
                  onChange={e => setFormData({ ...formData, section: e.target.value })}
                />
                {/* Quick Section Chips */}
                <div className="flex flex-wrap gap-1 pt-1">
                  {sectionSuggestions.map(s => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => setFormData(prev => ({ ...prev, section: s }))}
                      className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase transition-all ${
                        formData.section === s 
                          ? 'bg-indigo-600 text-white font-black' 
                          : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                      }`}
                    >
                      {s.startsWith('APL') || s.startsWith('GSTAT') || s.startsWith('Art') ? s : `U/s ${s}`}
                    </button>
                  ))}
                </div>
              </div>

              {/* Tax Period */}
              <div className="space-y-1.5">
                <label className="text-[10px] font-black uppercase text-slate-500 tracking-wider block">
                  Tax Period / FY <span className="text-red-500">*</span>
                </label>
                <input
                  required
                  type="text"
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3 font-bold text-xs outline-none focus:bg-white focus:ring-2 focus:ring-indigo-600/20 focus:border-indigo-600 uppercase"
                  placeholder="e.g. 2023-24, Apr-23 to Mar-24..."
                  value={formData.taxPeriod || ''}
                  onChange={e => setFormData({ ...formData, taxPeriod: e.target.value })}
                />
                {/* Quick Period Chips */}
                <div className="flex flex-wrap gap-1 pt-1">
                  {COMMON_PERIODS.map(p => (
                    <button
                      key={p}
                      type="button"
                      onClick={() => setFormData(prev => ({ ...prev, taxPeriod: p }))}
                      className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase transition-all ${
                        formData.taxPeriod === p 
                          ? 'bg-indigo-600 text-white font-black' 
                          : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                      }`}
                    >
                      FY {p}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Form Type & Adjudicating Authority */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label className="text-[10px] font-black uppercase text-slate-500 tracking-wider block">
                  GST Form Type
                </label>
                <input
                  type="text"
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3 font-bold text-xs outline-none focus:bg-white focus:ring-2 focus:ring-indigo-600/20 focus:border-indigo-600 uppercase"
                  placeholder={isAppeal ? 'e.g. APL-01, APL-04, Order-in-Original' : 'e.g. DRC-01, ASMT-10, DRC-07'}
                  value={formData.formType || ''}
                  onChange={e => setFormData({ ...formData, formType: e.target.value })}
                />
                <div className="flex flex-wrap gap-1 pt-1">
                  {(FORM_SUGGESTIONS_BY_CATEGORY[category] || FORM_SUGGESTIONS_BY_CATEGORY.Notice).map(ft => (
                    <button
                      key={ft}
                      type="button"
                      onClick={() => setFormData(prev => ({ ...prev, formType: ft }))}
                      className={`px-2 py-0.5 rounded text-[10px] font-bold transition-all ${
                        formData.formType === ft
                          ? 'bg-indigo-600 text-white font-black'
                          : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                      }`}
                    >
                      {ft}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="text-[10px] font-black uppercase text-slate-500 tracking-wider block">
                  Issuing / Adjudicating Authority
                </label>
                <input
                  type="text"
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3 font-bold text-xs outline-none focus:bg-white focus:ring-2 focus:ring-indigo-600/20 focus:border-indigo-600"
                  placeholder="e.g. Assistant Commissioner, Ward / Division / JC Appeals"
                  value={formData.issuingAuthority || ''}
                  onChange={e => setFormData({ ...formData, issuingAuthority: e.target.value })}
                />
              </div>
            </div>

            {/* Reference, ARN, DIN & Filing Numbers */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label className="text-[10px] font-black uppercase text-slate-500 tracking-wider block">
                  {isHighCourt ? 'Impugned GSTAT Order No / Ref' : isTribunal ? 'Order-In-Appeal (OIA) No / Ref' : isAppeal ? 'Notice / Order Reference No' : 'Notice / Order Reference No'} <span className="text-red-500">*</span>
                </label>
                <input
                  required
                  type="text"
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3 font-bold text-xs outline-none focus:bg-white focus:ring-2 focus:ring-indigo-600/20 focus:border-indigo-600 font-mono uppercase"
                  placeholder={isHighCourt ? 'e.g. GSTAT-DEL/ORDER/2024/01' : isTribunal ? 'e.g. OIA-GSTAT-2023-24/105' : 'e.g. ZD2703241234567'}
                  value={formData.referenceNo || ''}
                  onChange={e => setFormData({ ...formData, referenceNo: e.target.value })}
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-[10px] font-black uppercase text-slate-500 tracking-wider block">
                  ARN (Application Reference No)
                </label>
                <input
                  type="text"
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3 font-bold text-xs outline-none focus:bg-white focus:ring-2 focus:ring-indigo-600/20 focus:border-indigo-600 font-mono uppercase"
                  placeholder="e.g. AA2703241234567 / MA..."
                  value={formData.arn || ''}
                  onChange={e => setFormData({ ...formData, arn: e.target.value })}
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-[10px] font-black uppercase text-slate-500 tracking-wider block">
                  DIN / RFN (Document Identification No)
                </label>
                <input
                  type="text"
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3 font-bold text-xs outline-none focus:bg-white focus:ring-2 focus:ring-indigo-600/20 focus:border-indigo-600 font-mono uppercase"
                  placeholder="e.g. 20240356YY000000123A"
                  value={formData.din || ''}
                  onChange={e => setFormData({ ...formData, din: e.target.value })}
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-[10px] font-black uppercase text-slate-500 tracking-wider block flex items-center justify-between">
                  <span>{isHighCourt ? 'HC Filing / Writ No.' : 'Filing No. / Case No.'}</span>
                </label>
                <input
                  type="text"
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3 font-bold text-xs outline-none focus:bg-white focus:ring-2 focus:ring-indigo-600/20 focus:border-indigo-600 font-mono uppercase"
                  placeholder={isHighCourt ? 'e.g. WP-12345/2024' : 'e.g. FIL-12345'}
                  value={formData.filingNo || ''}
                  onChange={e => setFormData({ ...formData, filingNo: e.target.value })}
                />
              </div>
            </div>

            {(isAppeal || isTribunal || isHighCourt) && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
                <div className="space-y-1.5">
                  <label className="text-[10px] font-black uppercase text-indigo-600 tracking-wider block">
                    Impugned Order-in-Original (OIO) No
                  </label>
                  <input
                    type="text"
                    className="w-full bg-indigo-50/40 border border-indigo-200 rounded-xl p-3 font-bold text-xs outline-none focus:bg-white focus:ring-2 focus:ring-indigo-600/20 font-mono uppercase"
                    placeholder="e.g. ZD2701240012345 / OIO-2024/12"
                    value={formData.oioRefNo || ''}
                    onChange={e => setFormData({ ...formData, oioRefNo: e.target.value })}
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-[10px] font-black uppercase text-indigo-600 tracking-wider block">
                    Impugned OIO Date
                  </label>
                  <input
                    type="date"
                    className="w-full bg-indigo-50/40 border border-indigo-200 rounded-xl p-3 font-bold text-xs outline-none focus:bg-white focus:ring-2 focus:ring-indigo-600/20 font-mono uppercase"
                    value={formData.oioDate || ''}
                    onChange={e => setFormData({ ...formData, oioDate: e.target.value })}
                  />
                </div>
              </div>
            )}
          </div>

          {/* SECTION 3: Key Timeline & Dates */}
          <div className="space-y-4 pt-2 border-t border-slate-100">
            <label className="text-[11px] font-black uppercase text-slate-500 tracking-wider flex items-center gap-1.5">
              <svg className="h-4 w-4 text-indigo-600" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" /></svg>
              3. Key Timelines & Statutory Deadlines
            </label>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {/* Notice / OIO Issued Date */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="text-[10px] font-black uppercase text-slate-500 tracking-wider block">
                    {isHighCourt ? 'Impugned Order/Decision Date' : isTribunal ? 'Order-In-Appeal (OIA) Date' : isAppeal ? 'Order-In-Original Date' : 'Issued Date'} <span className="text-red-500">*</span>
                  </label>
                </div>
                <input
                  required
                  type="date"
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3 font-bold text-xs outline-none focus:bg-white focus:ring-2 focus:ring-indigo-600/20 focus:border-indigo-600 uppercase font-mono"
                  value={formData.issuedDate || ''}
                  onChange={e => {
                    const newIssued = e.target.value;
                    setFormData(prev => ({ ...prev, issuedDate: newIssued, orderDate: newIssued }));
                  }}
                />
              </div>

              {/* Due Date */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="text-[10px] font-black uppercase text-red-600 tracking-wider block flex items-center gap-1">
                    {isHighCourt ? 'High Court Petition / WP Filing Deadline' : isTribunal ? 'Tribunal Appeal Filing Deadline' : isAppeal ? 'Appeal Filing Deadline' : 'Due Date (Deadline)'} <span className="text-red-500">*</span>
                  </label>
                  {formData.issuedDate && (
                    <div className="flex gap-1">
                      {isHighCourt ? (
                        <>
                          <button
                            type="button"
                            onClick={() => addDaysToDate(formData.issuedDate!, 90)}
                            className="text-[9px] font-bold bg-indigo-50 text-indigo-700 px-1.5 py-0.5 rounded border border-indigo-200 hover:bg-indigo-100"
                            title="Add 90 Days"
                          >
                            +90d (3 Mo)
                          </button>
                        </>
                      ) : isTribunal ? (
                        <>
                          <button
                            type="button"
                            onClick={() => addDaysToDate(formData.issuedDate!, 90)}
                            className="text-[9px] font-bold bg-indigo-50 text-indigo-700 px-1.5 py-0.5 rounded border border-indigo-200 hover:bg-indigo-100"
                            title="Add 90 Days (3 Months Standard Limit)"
                          >
                            +90d (3 Mo)
                          </button>
                          <button
                            type="button"
                            onClick={() => addDaysToDate(formData.issuedDate!, 180)}
                            className="text-[9px] font-bold bg-amber-50 text-amber-700 px-1.5 py-0.5 rounded border border-amber-200 hover:bg-amber-100"
                            title="Add 180 Days (6 Months Extended Limit)"
                          >
                            +180d (6 Mo)
                          </button>
                        </>
                      ) : isAppeal ? (
                        <>
                          <button
                            type="button"
                            onClick={() => addDaysToDate(formData.issuedDate!, 30)}
                            className="text-[9px] font-bold bg-amber-50 text-amber-700 px-1.5 py-0.5 rounded border border-amber-200 hover:bg-amber-100"
                            title="Add 30 Days"
                          >
                            +30d
                          </button>
                          <button
                            type="button"
                            onClick={() => addDaysToDate(formData.issuedDate!, 90)}
                            className="text-[9px] font-bold bg-indigo-50 text-indigo-700 px-1.5 py-0.5 rounded border border-indigo-200 hover:bg-indigo-100"
                            title="Add 90 Days (Standard Appeal Window)"
                          >
                            +90d (3 Mo)
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => addDaysToDate(formData.issuedDate!, 15)}
                            className="text-[9px] font-bold bg-amber-50 text-amber-700 px-1.5 py-0.5 rounded border border-amber-200 hover:bg-amber-100"
                            title="Add 15 Days from Notice Date"
                          >
                            +15d
                          </button>
                          <button
                            type="button"
                            onClick={() => addDaysToDate(formData.issuedDate!, 30)}
                            className="text-[9px] font-bold bg-indigo-50 text-indigo-700 px-1.5 py-0.5 rounded border border-indigo-200 hover:bg-indigo-100"
                            title="Add 30 Days from Notice Date"
                          >
                            +30d
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </div>
                <input
                  required
                  type="date"
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3 font-bold text-xs outline-none focus:bg-white focus:ring-2 focus:ring-indigo-600/20 focus:border-indigo-600 uppercase font-mono text-red-600"
                  value={formData.dueDate || ''}
                  onChange={e => setFormData({ ...formData, dueDate: e.target.value })}
                />
              </div>

              {/* Personal Hearing Date */}
              <div className="space-y-1.5">
                <label className="text-[10px] font-black uppercase text-slate-500 tracking-wider block">
                  Personal Hearing Date (PH)
                </label>
                <input
                  type="date"
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3 font-bold text-xs outline-none focus:bg-white focus:ring-2 focus:ring-indigo-600/20 focus:border-indigo-600 font-mono uppercase"
                  value={formData.hearingDate || ''}
                  onChange={e => setFormData({ ...formData, hearingDate: e.target.value })}
                />
              </div>

              {/* Order Date */}
              <div className="space-y-1.5">
                <label className="text-[10px] font-black uppercase text-slate-500 tracking-wider block">
                  Order / Adjudication Date
                </label>
                <input
                  type="date"
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3 font-bold text-xs outline-none focus:bg-white focus:ring-2 focus:ring-indigo-600/20 focus:border-indigo-600 font-mono uppercase"
                  value={formData.orderDate || ''}
                  onChange={e => setFormData({ ...formData, orderDate: e.target.value })}
                />
              </div>
            </div>

            {/* Demand & Pre-Deposit Financial Breakdown */}
            <div className="bg-slate-50/80 border border-slate-200 rounded-2xl p-3.5 space-y-2.5">
              <div className="text-[10px] font-black uppercase tracking-wider text-slate-500 flex items-center justify-between">
                <span>Demand & Pre-Deposit Exposure (₹)</span>
                {formData.totalDemandAmount !== undefined && (
                  <span className="text-rose-700 font-extrabold">
                    Total Demand: ₹{Number(formData.totalDemandAmount || 0).toLocaleString('en-IN')}
                  </span>
                )}
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
                <div>
                  <label className="text-[9px] font-bold uppercase text-slate-400 block mb-1">Tax (₹)</label>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    placeholder="0"
                    className="w-full bg-white border border-slate-200 rounded-lg px-2.5 py-2 text-xs font-bold font-mono outline-none focus:border-indigo-500"
                    value={formData.taxAmount ?? ''}
                    onChange={e => handleAmountChange('taxAmount', e.target.value)}
                  />
                </div>
                <div>
                  <label className="text-[9px] font-bold uppercase text-slate-400 block mb-1">Interest (₹)</label>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    placeholder="0"
                    className="w-full bg-white border border-slate-200 rounded-lg px-2.5 py-2 text-xs font-bold font-mono outline-none focus:border-indigo-500"
                    value={formData.interestAmount ?? ''}
                    onChange={e => handleAmountChange('interestAmount', e.target.value)}
                  />
                </div>
                <div>
                  <label className="text-[9px] font-bold uppercase text-slate-400 block mb-1">Penalty (₹)</label>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    placeholder="0"
                    className="w-full bg-white border border-slate-200 rounded-lg px-2.5 py-2 text-xs font-bold font-mono outline-none focus:border-indigo-500"
                    value={formData.penaltyAmount ?? ''}
                    onChange={e => handleAmountChange('penaltyAmount', e.target.value)}
                  />
                </div>
                <div>
                  <label className="text-[9px] font-bold uppercase text-rose-600 block mb-1">Total Demand</label>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    placeholder="0"
                    className="w-full bg-rose-50/50 border border-rose-200 rounded-lg px-2.5 py-2 text-xs font-black font-mono text-rose-700 outline-none focus:border-rose-500"
                    value={formData.totalDemandAmount ?? ''}
                    onChange={e => handleAmountChange('totalDemandAmount', e.target.value)}
                  />
                </div>
                <div>
                  <label className="text-[9px] font-bold uppercase text-indigo-600 block mb-1">Pre-Deposit</label>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    placeholder="10% / 20%"
                    className="w-full bg-indigo-50/50 border border-indigo-200 rounded-lg px-2.5 py-2 text-xs font-bold font-mono text-indigo-700 outline-none focus:border-indigo-500"
                    value={formData.preDepositAmount ?? ''}
                    onChange={e => handleAmountChange('preDepositAmount', e.target.value)}
                  />
                </div>
              </div>
            </div>
          </div>

          {/* SECTION 4: Case Status */}
          <div className="space-y-4 pt-2 border-t border-slate-100 dark:border-slate-800">
            <label className="text-[11px] font-black uppercase text-slate-500 dark:text-slate-400 tracking-wider flex items-center gap-1.5">
              <svg className="h-4 w-4 text-indigo-600" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
              4. Current Stage & Status
            </label>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {[
                { status: 'Pending', label: isHighCourt ? 'Pending Filing' : isTribunal ? 'Pending Filing' : isAppeal ? 'Pending Filing' : 'Pending', color: 'amber' },
                { status: 'Filed', label: isHighCourt ? 'HC Filed' : isTribunal ? 'Tribunal Filed' : isAppeal ? 'Appeal Filed' : 'Reply Filed', color: 'emerald' },
                { status: 'Demand', label: isHighCourt ? 'Sustained / Demand' : isTribunal ? 'Sustained / Order' : isAppeal ? 'Order Passed' : 'Demand Raised', color: 'red' },
                { status: 'Drop', label: isHighCourt ? 'Relief / Closed' : isTribunal ? 'Relief / Closed' : isAppeal ? 'Appeal Allowed' : 'Case Dropped', color: 'slate' }
              ].map(opt => {
                const isSelected = formData.status === opt.status || (opt.status === 'Drop' && (formData.status as string) === 'Dropped');
                return (
                  <button
                    key={opt.status}
                    type="button"
                    onClick={() => {
                      setFormData(prev => ({
                        ...prev,
                        status: opt.status as LitigationStatus,
                        orderDate: (opt.status === 'Drop' || opt.status === 'Demand')
                          ? (prev.orderDate || prev.issuedDate || new Date().toISOString().split('T')[0])
                          : prev.orderDate,
                        filedDate: opt.status === 'Filed'
                          ? (prev.filedDate || new Date().toISOString().split('T')[0])
                          : prev.filedDate
                      }));
                    }}
                    className={`py-3 px-2 rounded-xl border text-center font-black text-xs transition-all uppercase tracking-wider flex items-center justify-center gap-1.5 cursor-pointer ${
                      isSelected
                        ? opt.color === 'amber'
                          ? 'bg-amber-500 text-white border-amber-600 shadow-md scale-[1.02]'
                          : opt.color === 'emerald'
                          ? 'bg-emerald-600 text-white border-emerald-700 shadow-md scale-[1.02]'
                          : opt.color === 'red'
                          ? 'bg-red-600 text-white border-red-700 shadow-md scale-[1.02]'
                          : 'bg-emerald-600 text-white border-emerald-700 dark:bg-emerald-600 dark:border-emerald-600 shadow-md scale-[1.02]'
                        : 'bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-750'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            {/* Conditional Outcome & Date Fields directly under Status Buttons */}
            {formData.status === 'Filed' && (
              <div className={`grid grid-cols-1 ${isTribunal ? 'sm:grid-cols-3' : 'sm:grid-cols-2'} gap-4 bg-emerald-50/70 dark:bg-emerald-950/30 p-4 rounded-2xl border border-emerald-200 dark:border-emerald-800/60 animate-in fade-in duration-200`}>
                <div className="space-y-1.5">
                  <label className="text-[10px] font-black uppercase text-emerald-800 dark:text-emerald-300 tracking-wider block">
                    {isHighCourt ? 'Date of Filing (High Court)' : isTribunal ? 'Date of Filing (Tribunal)' : isAppeal ? 'Appeal Filing Date (APL-01)' : 'Reply Filed Date'} <span className="text-red-500">*</span>
                  </label>
                  <input
                    required
                    type="date"
                    className="w-full bg-white dark:bg-slate-800 border border-emerald-300 dark:border-emerald-700 rounded-xl p-3 font-bold text-xs outline-none focus:ring-2 focus:ring-emerald-600/20 font-mono text-slate-900 dark:text-white"
                    value={formData.filedDate || ''}
                    onChange={e => setFormData({ ...formData, filedDate: e.target.value })}
                  />
                </div>

                {isTribunal ? (
                  <>
                    <div className="space-y-1.5">
                      <label className="text-[10px] font-black uppercase text-emerald-800 dark:text-emerald-300 tracking-wider block">
                        Tribunal Filing No. <span className="text-red-500">*</span>
                      </label>
                      <input
                        required
                        type="text"
                        className="w-full bg-white dark:bg-slate-800 border border-emerald-300 dark:border-emerald-700 rounded-xl p-3 font-bold text-xs outline-none focus:ring-2 focus:ring-emerald-600/20 font-mono uppercase text-slate-900 dark:text-white"
                        placeholder="e.g. GSTAT/FIL/2024/00812"
                        value={formData.filingNo || ''}
                        onChange={e => setFormData({ ...formData, filingNo: e.target.value, replyReferenceNo: e.target.value })}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <label className="text-[10px] font-black uppercase text-emerald-800 dark:text-emerald-300 tracking-wider block">
                        Tribunal Case No.
                      </label>
                      <input
                        type="text"
                        className="w-full bg-white dark:bg-slate-800 border border-emerald-300 dark:border-emerald-700 rounded-xl p-3 font-bold text-xs outline-none focus:ring-2 focus:ring-emerald-600/20 font-mono uppercase text-slate-900 dark:text-white"
                        placeholder="e.g. APL-5/DEL/2024/01"
                        value={formData.caseNo || ''}
                        onChange={e => setFormData({ ...formData, caseNo: e.target.value })}
                      />
                    </div>
                  </>
                ) : (
                  <div className="space-y-1.5">
                    <label className="text-[10px] font-black uppercase text-emerald-800 dark:text-emerald-300 tracking-wider block">
                      {isHighCourt ? 'Writ Petition No / High Court Appeal No' : isAppeal ? 'APL-01 ARN / Acknowledgment No' : 'Reply ARN / Reference'} <span className="text-red-500">*</span>
                    </label>
                    <input
                      required
                      type="text"
                      className="w-full bg-white dark:bg-slate-800 border border-emerald-300 dark:border-emerald-700 rounded-xl p-3 font-bold text-xs outline-none focus:ring-2 focus:ring-emerald-600/20 font-mono uppercase text-slate-900 dark:text-white"
                      placeholder={isHighCourt ? 'e.g. WP-12345/2024 or HC-APPEAL/99/2024' : 'e.g. AA2703241234567'}
                      value={formData.replyReferenceNo || ''}
                      onChange={e => setFormData({ ...formData, replyReferenceNo: e.target.value })}
                    />
                  </div>
                )}
              </div>
            )}

            {(formData.status === 'Drop' || (formData.status as string) === 'Dropped' || formData.status === 'Demand') && (
              <div className={`grid grid-cols-1 sm:grid-cols-2 gap-4 p-4 rounded-2xl border transition-all animate-in fade-in duration-200 ${
                (formData.status === 'Drop' || (formData.status as string) === 'Dropped')
                  ? 'bg-emerald-50/70 dark:bg-emerald-950/30 border-emerald-300 dark:border-emerald-800/80 shadow-xs'
                  : 'bg-rose-50/70 dark:bg-rose-950/30 border-rose-300 dark:border-rose-800/80 shadow-xs'
              }`}>
                <div className="space-y-1.5">
                  <label className={`text-[10px] font-black uppercase tracking-wider block ${
                    (formData.status === 'Drop' || (formData.status as string) === 'Dropped')
                      ? 'text-emerald-800 dark:text-emerald-300'
                      : 'text-rose-800 dark:text-rose-300'
                  }`}>
                    {(formData.status === 'Drop' || (formData.status as string) === 'Dropped')
                      ? (isHighCourt ? 'High Court Judgment / Relief Date' : isTribunal ? 'Tribunal Order / Relief Date' : isAppeal ? 'Appeal Order / Relief Date' : 'Order / Drop Date') 
                      : (isHighCourt ? 'High Court Judgment Date' : isTribunal ? 'Tribunal Order Date' : isAppeal ? 'Appellate Order Date' : 'Demand Order Date')} <span className="text-red-500">*</span>
                  </label>
                  <input
                    required
                    type="date"
                    className="w-full bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 rounded-xl p-3 font-bold text-xs outline-none focus:ring-2 focus:ring-indigo-600/20 font-mono text-slate-900 dark:text-white"
                    value={formData.orderDate || ''}
                    onChange={e => setFormData({ ...formData, orderDate: e.target.value })}
                  />
                </div>

                <div className="space-y-1.5">
                  <label className={`text-[10px] font-black uppercase tracking-wider block ${
                    (formData.status === 'Drop' || (formData.status as string) === 'Dropped')
                      ? 'text-emerald-800 dark:text-emerald-300'
                      : 'text-rose-800 dark:text-rose-300'
                  }`}>
                    {(formData.status === 'Drop' || (formData.status as string) === 'Dropped')
                      ? (isHighCourt ? 'Judgment / Relief Ref No' : isTribunal ? 'Tribunal Order / Relief Ref No' : isAppeal ? 'Appellate Order No' : 'Drop Order Ref No')
                      : (isHighCourt ? 'HC Demand / Order No' : isTribunal ? 'Tribunal Demand / Order Ref' : isAppeal ? 'Appellate Order Ref' : 'Demand Order Ref No')}
                  </label>
                  <input
                    type="text"
                    placeholder={isHighCourt ? 'e.g. HC/ORD/2024/09' : isTribunal ? 'e.g. GSTAT/REL/2024/01' : 'e.g. OIO/2024/123'}
                    className="w-full bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 rounded-xl p-3 font-bold text-xs outline-none focus:ring-2 focus:ring-indigo-600/20 font-mono uppercase text-slate-900 dark:text-white"
                    value={formData.replyReferenceNo || ''}
                    onChange={e => setFormData({ ...formData, replyReferenceNo: e.target.value })}
                  />
                </div>

                {/* If Appeal, Tribunal, or High Court and in Relief / Closed mode, allow setting filing date if known */}
                {(isAppeal || isTribunal || isHighCourt) && (formData.status === 'Drop' || (formData.status as string) === 'Dropped') && (
                  <div className="space-y-1.5 sm:col-span-2 pt-2 border-t border-emerald-200/60 dark:border-emerald-800/60">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div className="space-y-1.5">
                        <label className="text-[10px] font-black uppercase text-emerald-800 dark:text-emerald-300 tracking-wider block">
                          {isHighCourt ? 'Petition / Appeal Filing Date (Optional)' : isTribunal ? 'Tribunal Appeal Filing Date (Optional)' : 'Appeal Filing Date (Optional)'}
                        </label>
                        <input
                          type="date"
                          className="w-full bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 rounded-xl p-3 font-bold text-xs outline-none focus:ring-2 focus:ring-indigo-600/20 font-mono text-slate-900 dark:text-white"
                          value={formData.filedDate || ''}
                          onChange={e => setFormData({ ...formData, filedDate: e.target.value })}
                        />
                      </div>
                      <div className="space-y-1.5">
                        <label className="text-[10px] font-black uppercase text-emerald-800 dark:text-emerald-300 tracking-wider block">
                          {isHighCourt ? 'WP / Case No (Optional)' : isTribunal ? 'Tribunal Case No (Optional)' : 'APL-01 ARN (Optional)'}
                        </label>
                        <input
                          type="text"
                          placeholder={isHighCourt ? 'e.g. WP-12345/2024' : isTribunal ? 'e.g. APL-5/DEL/2024/01' : 'e.g. AA2703241234567'}
                          className="w-full bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 rounded-xl p-3 font-bold text-xs outline-none focus:ring-2 focus:ring-indigo-600/20 font-mono uppercase text-slate-900 dark:text-white"
                          value={formData.caseNo || formData.filingNo || ''}
                          onChange={e => setFormData({ ...formData, caseNo: e.target.value, filingNo: e.target.value })}
                        />
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* SECTION 5: Notice / Order PDF Vault (Strict Notice->Order Replace & Delete) */}
          <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h4 className="text-[11px] font-black uppercase text-slate-600 tracking-wider flex items-center gap-1.5">
                  <FaIcon className="fas fa-folder-open text-indigo-600" />
                  5. Notice / Order Document Vault (Gmail & Drive Link)
                </h4>
                <p className="text-[10px] text-slate-500 mt-0.5">
                  Store the Notice PDF while pending. When Order PDF is uploaded, the Notice copy is automatically deleted.
                </p>
              </div>
              {formData.activeDocType && (
                <span
                  className={`px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase ${
                    formData.activeDocType === 'Order'
                      ? 'bg-emerald-100 text-emerald-800 border border-emerald-200'
                      : 'bg-amber-100 text-amber-800 border border-amber-200'
                  }`}
                >
                  {formData.activeDocType === 'Order' ? '⚖️ Order Copy Stored' : '📄 Notice Copy Stored'}
                </span>
              )}
            </div>

            {formData.noticeDocClearedForOrder && formData.activeDocType === 'Order' && (
              <div className="text-[10px] bg-emerald-50 border border-emerald-200 text-emerald-800 px-3 py-1.5 rounded-xl font-bold flex items-center gap-1.5">
                <FaIcon className="fas fa-check-circle text-emerald-600" />
                Notice copy was deleted automatically upon storing the final Order PDF.
              </div>
            )}

            <input
              ref={noticeDocInputRef}
              type="file"
              accept="application/pdf,.pdf,image/*"
              className="hidden"
              onChange={handleFormDocUpload('Notice')}
            />
            <input
              ref={orderDocInputRef}
              type="file"
              accept="application/pdf,.pdf,image/*"
              className="hidden"
              onChange={handleFormDocUpload('Order')}
            />

            <div className="flex flex-wrap items-center gap-2">
              {formData.activeDocType !== 'Order' && (
                <button
                  type="button"
                  disabled={isUploadingDoc}
                  onClick={() => noticeDocInputRef.current?.click()}
                  className="px-3 py-2 rounded-xl bg-white border border-slate-300 hover:border-indigo-400 text-slate-700 text-[11px] font-bold transition-colors flex items-center gap-1.5"
                >
                  <FaIcon className="fas fa-file-upload text-indigo-500" />
                  {formData.activeDocData ? 'Replace Notice PDF' : 'Upload Notice PDF'}
                </button>
              )}

              <button
                type="button"
                disabled={isUploadingDoc}
                onClick={() => orderDocInputRef.current?.click()}
                className="px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold shadow-sm transition-colors flex items-center gap-1.5"
              >
                {isUploadingDoc ? (
                  <FaIcon className="fas fa-circle-notch fa-spin" />
                ) : (
                  <FaIcon className="fas fa-gavel" />
                )}
                {formData.activeDocType === 'Order'
                  ? 'Replace Order Copy PDF'
                  : 'Order Arrived? Upload Order & Delete Notice PDF'}
              </button>

              {formData.activeDocName && (
                <span className="text-[11px] font-mono font-bold text-slate-700 bg-white px-2.5 py-1.5 rounded-lg border border-slate-200 truncate max-w-[200px]">
                  {formData.activeDocName}
                </span>
              )}

              {formData.activeDocDriveUrl && (
                <a
                  href={formData.activeDocDriveUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-2.5 py-1.5 rounded-lg bg-blue-50 border border-blue-200 text-blue-700 text-[11px] font-bold hover:bg-blue-100"
                >
                  <FaIcon className="fab fa-google-drive mr-1" />Drive Link
                </a>
              )}

              {formData.activeDocGmailUrl && (
                <a
                  href={formData.activeDocGmailUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-2.5 py-1.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-[11px] font-bold hover:bg-rose-100"
                >
                  <FaIcon className="fas fa-envelope mr-1" />Gmail Archive
                </a>
              )}

              {(formData.activeDocData || formData.activeDocDriveId) && (
                <button
                  type="button"
                  onClick={handleClearFormDoc}
                  className="px-2.5 py-1.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-600 text-[11px] font-bold hover:bg-rose-100"
                >
                  Remove
                </button>
              )}
            </div>
          </div>

          {/* SECTION 6: Case History & Staff Remarks */}
          <div className="space-y-4 pt-2 border-t border-slate-100">
            <div className="space-y-1.5">
              <label className="text-[10px] font-black uppercase text-slate-500 tracking-wider block">
                {isHighCourt ? 'Writ Petition Grounds, HC Bench Notes & Proceedings' : isTribunal ? 'Tribunal Appeal Grounds, Bench Notes & Proceedings' : isAppeal ? 'Appeal Grounds & Hearing History' : 'Case History & Proceedings'}
              </label>
              <textarea
                rows={2}
                className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3 font-medium text-xs outline-none focus:bg-white focus:ring-2 focus:ring-indigo-600/20 focus:border-indigo-600"
                placeholder={isHighCourt ? "Record Writ Petition grounds to High Court, bench notes, hearing dates, advocate remarks..." : isTribunal ? "Record grounds of appeal to GSTAT, bench notes, hearing dates, advocate remarks..." : isAppeal ? "Record appeal grounds, hearing dates, appellate officer notes..." : "Record officer hearing notes, submissions, or timeline updates..."}
                value={formData.caseHistory || ''}
                onChange={e => setFormData({ ...formData, caseHistory: e.target.value })}
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-[10px] font-black uppercase text-slate-500 tracking-wider block">
                Internal Staff Notes & Remarks
              </label>
              <textarea
                rows={2}
                className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3 font-medium text-xs outline-none focus:bg-white focus:ring-2 focus:ring-indigo-600/20 focus:border-indigo-600"
                placeholder="Internal office remarks, team assignments, or follow-up instructions..."
                value={formData.remarks || ''}
                onChange={e => setFormData({ ...formData, remarks: e.target.value })}
              />
            </div>
          </div>

        </div>

        {/* Footer Actions */}
        <div className="p-4 bg-slate-50 border-t border-slate-200 flex flex-col sm:flex-row items-center justify-between gap-3 shrink-0">
          <div>
            {onDelete && isEditing && (
              confirmDelete ? (
                <div className="flex items-center gap-2">
                  <span className="text-[10px] font-bold text-red-600 uppercase">Confirm Delete?</span>
                  <button
                    type="button"
                    onClick={() => onDelete(initialData.id!)}
                    className="px-3 py-1.5 bg-red-600 text-white rounded-lg font-black text-[10px] uppercase tracking-wider hover:bg-red-700"
                  >
                    Yes, Remove
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(false)}
                    className="px-2 py-1.5 text-slate-500 font-bold text-[10px] hover:underline"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmDelete(true)}
                  className="px-3 py-2 text-red-600 font-black uppercase tracking-wider text-[10px] bg-red-50 border border-red-200 rounded-xl hover:bg-red-100 transition-colors flex items-center gap-1.5"
                >
                  <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" /></svg>
                  Delete Record
                </button>
              )
            )}
          </div>

          <div className="flex items-center gap-2 w-full sm:w-auto">
            <button
              type="button"
              onClick={onClose}
              disabled={isSubmitting}
              className="flex-1 sm:flex-none px-5 py-3 text-slate-600 font-black uppercase tracking-wider text-[10px] border border-slate-200 rounded-xl hover:bg-slate-100 transition-colors disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="flex-1 sm:flex-none px-7 py-3 bg-indigo-600 text-white font-black uppercase tracking-wider text-[10px] rounded-xl shadow-lg hover:bg-slate-900 transition-all disabled:opacity-50 flex items-center justify-center gap-2"
            >
              {isSubmitting ? (
                <>
                  <svg className="animate-spin h-3.5 w-3.5 text-white" fill="none" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path></svg>
                  Saving...
                </>
              ) : isEditing ? (
                `Update ${category} Record`
              ) : (
                `Save ${category} Record`
              )}
            </button>
          </div>
        </div>
      </form>

      <LitigationGuidelinesModal
        isOpen={isGuidelinesOpen}
        onClose={() => setIsGuidelinesOpen(false)}
        initialCategory={category}
      />

      {(isNotice || isAppeal) && (
        <GSTNoticeSyncModal
          isOpen={isPortalNoticeSyncOpen}
          onClose={() => setIsPortalNoticeSyncOpen(false)}
          clients={dbClients}
          existingRecords={[]}
          defaultClientId={selectedClient?.id}
          scopeCategory={isAppeal ? 'Appeal' : 'Notice'}
          onSynced={() => {
            setIsPortalNoticeSyncOpen(false);
            onClose();
          }}
        />
      )}
    </div>,
    document.body
  );
};

export default NoticeForm;
