import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Client, LitigationCategory, LitigationRecord, LitigationStatus } from '../types';
import { api } from '../services/api';
import {
  archiveLitigationDocToGoogleVault,
  dataUrlToBlob,
  deleteFileFromDrive,
  downloadCertificateFromDrive,
  getGoogleDriveAccessToken,
  sendCertificateEmailViaGmail,
} from '../services/googleWorkspace';
import { toast } from 'sonner';
import FaIcon from './FaIcon';

interface LitigationDocButtonProps {
  record: LitigationRecord;
  onClick: (record: LitigationRecord) => void;
}

interface DocTabEntry {
  key: string;
  tab: string;
  label: string;
  fileName: string;
  dataUrl?: string;
  driveId?: string;
  driveUrl?: string;
  refNo?: string;
  date?: string;
  textSummary?: string;
}

function collectRecordDocuments(record: LitigationRecord): DocTabEntry[] {
  const entries: DocTabEntry[] = [];
  const seen = new Set<string>();
  const seenPayloads = new Set<string>();
  const payloadSignature = (tab: string, dataUrl?: string) =>
    dataUrl && dataUrl.length > 80
      ? `${tab}|${dataUrl.length}|${dataUrl.slice(0, 120)}|${dataUrl.slice(-64)}`
      : '';
  const pushDoc = (entry: DocTabEntry) => {
    const pSig = payloadSignature(entry.tab, entry.dataUrl);
    if (pSig && seenPayloads.has(pSig)) return;
    const k = `${entry.tab}|${entry.fileName || entry.refNo || ''}|${(entry.dataUrl || '').slice(0, 120)}|${entry.dataUrl?.length || 0}`;
    if (seen.has(k)) return;
    seen.add(k);
    if (pSig) seenPayloads.add(pSig);
    entries.push(entry);
  };

  if (Array.isArray(record.portalDocuments)) {
    record.portalDocuments.forEach((pd, idx) => {
      if (!pd) return;
      if (!pd.dataUrl && !pd.driveId && !pd.driveUrl && !pd.textSummary) return;
      const rawTitle = (pd.title || '').trim();
      const rawFile = (pd.fileName || '').replace(/\.pdf$/i, '').trim();
      const isGenericLabel = (v: string) =>
        !v || /^(notices?|orders?|replies|reply|appeals?|documents?|doc|pdf)$/i.test(v);
      const tabName = pd.tab || 'Notice';
      const detailLabel = !isGenericLabel(rawFile)
        ? rawFile
        : !isGenericLabel(rawTitle) && rawTitle.toLowerCase() !== tabName.toLowerCase()
          ? rawTitle
          : '';
      pushDoc({
        key: `portal_${idx}_${pd.tab}`,
        tab: tabName,
        label: detailLabel ? `${tabName}: ${detailLabel.slice(0, 44)}` : tabName,
        fileName: pd.fileName || `${record.referenceNo || 'GST'}_${pd.tab || 'Doc'}_${idx + 1}.pdf`,
        dataUrl: pd.dataUrl,
        driveId: pd.driveId,
        driveUrl: pd.driveUrl,
        refNo: pd.refNo,
        date: pd.date,
        textSummary: pd.textSummary,
      });
    });
  }

  if (record.orderDocData) {
    pushDoc({
      key: 'order_doc',
      tab: 'Order',
      label: 'Order Copy',
      fileName: record.orderDocName || `${record.oioRefNo || record.referenceNo || 'GST'}_Order.pdf`,
      dataUrl: record.orderDocData,
    });
  }
  if (record.noticeDocData) {
    pushDoc({
      key: 'notice_doc',
      tab: 'Notice',
      label: 'Notice Copy',
      fileName: record.noticeDocName || `${record.referenceNo || 'GST'}_Notice.pdf`,
      dataUrl: record.noticeDocData,
    });
  }
  if (record.intimationDocData) {
    pushDoc({
      key: 'intimation_doc',
      tab: 'Intimation',
      label: 'Intimation',
      fileName: record.intimationDocName || `${record.referenceNo || 'GST'}_Intimation.pdf`,
      dataUrl: record.intimationDocData,
    });
  }
  if (record.replyDocData) {
    pushDoc({
      key: 'reply_doc',
      tab: 'Reply',
      label: 'Reply Filed',
      fileName: record.replyDocName || `${record.replyReferenceNo || record.referenceNo || 'GST'}_Reply.pdf`,
      dataUrl: record.replyDocData,
    });
  }

  if (record.activeDocData || record.activeDocDriveId || record.activeDocDriveUrl) {
    const alreadyHasActive = entries.some(
      (e) =>
        (record.activeDocData && e.dataUrl === record.activeDocData) ||
        (record.activeDocDriveId && e.driveId === record.activeDocDriveId)
    );
    if (!alreadyHasActive) {
      pushDoc({
        key: 'active_doc',
        tab: record.activeDocType || 'Notice',
        label: record.activeDocType === 'Order' ? 'Active Order PDF' : 'Active Notice PDF',
        fileName: record.activeDocName || `${record.referenceNo || 'GST'}_${record.activeDocType || 'Notice'}.pdf`,
        dataUrl: record.activeDocData,
        driveId: record.activeDocDriveId,
        driveUrl: record.activeDocDriveUrl,
      });
    }
  }

  return entries;
}

export const LitigationDocButton: React.FC<LitigationDocButtonProps> = ({ record, onClick }) => {
  const docs = collectRecordDocuments(record);
  const pdfCount = docs.filter((d) => Boolean(d.dataUrl || d.driveId || d.driveUrl)).length;
  const hasDoc = docs.length > 0;
  const isOrder = record.activeDocType === 'Order' || Boolean(record.orderDocData);

  return (
    <button
      type="button"
      onClick={e => {
        e.stopPropagation();
        onClick(record);
      }}
      title={
        hasDoc
          ? `${pdfCount || docs.length} Document(s) attached (Intimation / Notice / Reply / Order) — Click to View PDF`
          : 'Upload or View Notice / Order / Reply PDF'
      }
      className={`h-7 px-2 rounded-lg text-[10px] font-bold flex items-center gap-1 border transition-all cursor-pointer ${
        hasDoc
          ? isOrder
            ? 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100'
            : 'bg-amber-50 text-amber-700 border-amber-200 hover:bg-amber-100'
          : 'bg-slate-50 text-slate-400 border-slate-200 hover:text-indigo-600 hover:border-indigo-200 hover:bg-indigo-50'
      }`}
    >
      <FaIcon className={`fas ${hasDoc ? (isOrder ? 'fa-gavel' : 'fa-file-pdf') : 'fa-file-upload'} text-[10px]`} />
      <span>{pdfCount > 1 ? `${pdfCount} PDFs` : hasDoc ? (isOrder ? 'ORD' : 'PDF') : 'DOC'}</span>
    </button>
  );
};

export interface PortalStatusBadgeMeta {
  fullText: string;
  shortLabel: string;
  tone: 'recommended' | 'drop' | 'demand' | 'neutral';
}

export function getPortalStatusBadgeMeta(record?: Partial<LitigationRecord> | null): PortalStatusBadgeMeta | null {
  if (!record) return null;
  if (
    (record.category || 'Notice') === 'Notice' &&
    record.status === 'Drop' &&
    !record.isDemandPaid &&
    (record.appealStatus === 'Drop' || /\brelief\s+in\s+appeal\b/i.test(String(record.remarks || '')))
  ) {
    const appealMeta = [record.aioRefNo || record.aioArn, record.appealOrderDate || record.aioDate]
      .filter(Boolean)
      .join(' • ');
    return {
      fullText: appealMeta ? `Relief in Appeal (${appealMeta})` : 'Relief in Appeal — Order Dropped u/s 107',
      shortLabel: 'Relief in Appeal (Drop)',
      tone: 'drop',
    };
  }
  const raw = String(record.portalStatus || '').trim();
  const fallbackRec73 = !raw && /\brecommend(?:ed|ation)?\b.*\b(?:73|74|u\/s\s*7[34]|adjudicat|drc-?01)\b/i.test(String(record.remarks || ''))
    ? 'Recommended for action u/s 73'
    : '';
  const text = raw || fallbackRec73;
  if (!text) return null;

  if (/\brecommend(?:ed|ation)?\b.*\b(?:73|74|u\/s\s*7[34]|adjudicat|drc-?01)\b|\b(?:73|74)\s+initiated/i.test(text)) {
    const secHit = /74/.test(text) ? '74' : '73';
    return {
      fullText: text,
      shortLabel: `Portal: Rec. u/s ${secHit} (Awaiting DRC-01)`,
      tone: 'recommended',
    };
  }
  if (/(?:order\s+of\s+acceptance|accepted\s+reply|reply\s+accepted|acceptance\s+of\s+reply|proceedings?\s+dropped|order\s+dropped|drop\s+order|\bASMT-?12\b|\bDRC-?05\b|appeal\s+allowed|relief\s+granted)/i.test(text)) {
    return {
      fullText: text,
      shortLabel: 'Portal: Order Accepted (Drop)',
      tone: 'drop',
    };
  }
  if (/(?:demand\s*(?:order|created|confirmed)|order\s+of\s+determination|order\s+creating\s+demand|\bDRC-?07\b|\bDRC-?08\b|\bAPL-?04\b)/i.test(text)) {
    return {
      fullText: text,
      shortLabel: 'Portal: Demand Order',
      tone: 'demand',
    };
  }
  return {
    fullText: text,
    shortLabel: text.length > 34 ? `${text.slice(0, 32)}…` : text,
    tone: 'neutral',
  };
}

export const LitigationPortalStatusBadge: React.FC<{
  record?: Partial<LitigationRecord> | null;
  compact?: boolean;
}> = ({ record, compact = false }) => {
  const meta = getPortalStatusBadgeMeta(record);
  if (!meta) return null;

  const palette =
    meta.tone === 'recommended'
      ? 'bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-200 border-amber-200 dark:border-amber-700'
      : meta.tone === 'drop'
        ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-200 border-emerald-200 dark:border-emerald-700'
        : meta.tone === 'demand'
          ? 'bg-rose-50 dark:bg-rose-950/50 text-rose-800 dark:text-rose-200 border-rose-200 dark:border-rose-700'
          : 'bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-200 border-indigo-200 dark:border-indigo-800';

  return (
    <span
      title={`GST Portal Status: ${meta.fullText}`}
      className={`inline-flex max-w-full min-w-0 items-center gap-1 rounded-md border font-bold ${palette} ${
        compact ? 'px-1.5 py-0.5 text-[10px] leading-tight max-w-[195px] truncate' : 'px-2.5 py-1 text-[11px]'
      }`}
    >
      <span className="truncate">{compact ? meta.shortLabel : `GST Portal Status: ${meta.fullText}`}</span>
    </span>
  );
};

interface LitigationDocumentModalProps {
  isOpen: boolean;
  onClose: () => void;
  record: LitigationRecord | null;
  client?: Client | null;
  category?: LitigationCategory;
  initialDocKey?: string;
  onUpdateDocument?: (
    record: LitigationRecord,
    patch: Partial<LitigationRecord>
  ) => void | Promise<void>;
}

export const LitigationDocumentModal: React.FC<LitigationDocumentModalProps> = ({
  isOpen,
  onClose,
  record,
  client,
  category,
  initialDocKey,
  onUpdateDocument,
}) => {
  const noticeInputRef = useRef<HTMLInputElement>(null);
  const orderInputRef = useRef<HTMLInputElement>(null);

  const [driveDataUrl, setDriveDataUrl] = useState('');
  const [selectedDocKey, setSelectedDocKey] = useState<string>('');
  const [blobPreviewUrl, setBlobPreviewUrl] = useState<string>('');
  const [isLoadingDrivePdf, setIsLoadingDrivePdf] = useState(false);
  const [isProcessingUpload, setIsProcessingUpload] = useState(false);
  const [isSyncingDrive, setIsSyncingDrive] = useState(false);
  const [isSendingEmail, setIsSendingEmail] = useState(false);
  const [showEmailPrompt, setShowEmailPrompt] = useState(false);
  const [recipientEmail, setRecipientEmail] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  const docEntries = React.useMemo(() => (record ? collectRecordDocuments(record) : []), [record]);

  useEffect(() => {
    if (!isOpen || !record) {
      setDriveDataUrl('');
      setSelectedDocKey('');
      setShowEmailPrompt(false);
      return;
    }

    const defaultEmail =
      client?.email || client?.gstProfile?.stakeholders?.find(s => s.email)?.email || '';
    setRecipientEmail(defaultEmail);

    const preferred =
      (initialDocKey && docEntries.find((d) => d.key === initialDocKey || d.tab.toLowerCase() === initialDocKey.toLowerCase())) ||
      docEntries.find((d) => d.tab === (record.activeDocType || 'Order')) ||
      docEntries[0];
    setSelectedDocKey(preferred?.key || '');
    setDriveDataUrl('');
  }, [isOpen, record, client, initialDocKey, docEntries]);

  const activeEntry = docEntries.find((d) => d.key === selectedDocKey) || docEntries[0] || null;
  const activeEntryData = activeEntry?.dataUrl || driveDataUrl;

  useEffect(() => {
    if (!isOpen || !activeEntry || activeEntry.dataUrl || !activeEntry.driveId) return;
    setIsLoadingDrivePdf(true);
    downloadCertificateFromDrive(activeEntry.driveId)
      .then(url => setDriveDataUrl(url))
      .catch(() => {})
      .finally(() => setIsLoadingDrivePdf(false));
  }, [isOpen, activeEntry?.key, activeEntry?.driveId, activeEntry?.dataUrl]);

  useEffect(() => {
    if (!activeEntryData || !activeEntryData.startsWith('data:')) {
      setBlobPreviewUrl('');
      return;
    }
    try {
      const blob = dataUrlToBlob(activeEntryData);
      const url = URL.createObjectURL(blob);
      setBlobPreviewUrl(url);
      return () => URL.revokeObjectURL(url);
    } catch {
      setBlobPreviewUrl('');
    }
  }, [activeEntryData]);

  if (!isOpen || !record) return null;

  const activeCategory: LitigationCategory = category || record.category || 'Notice';
  const gstin = client?.gstProfile?.gstin || '';
  const clientName = client?.tradeName || client?.legalName || 'Client';
  const effectiveDocData = activeEntryData || '';
  const activeFileName = activeEntry?.fileName || record.activeDocName || 'GST_Document.pdf';
  const hasDoc = Boolean(effectiveDocData);
  const hasTextOnly = Boolean(!hasDoc && activeEntry?.textSummary);
  const isOrder = activeEntry ? activeEntry.tab === 'Order' : record.activeDocType === 'Order';
  const isPdf =
    hasDoc &&
    (effectiveDocData.startsWith('data:application/pdf') ||
      activeFileName.toLowerCase().endsWith('.pdf'));

  const ensureDriveDataUrl = async (): Promise<string> => {
    if (effectiveDocData) return effectiveDocData;
    const targetDriveId = activeEntry?.driveId || record.activeDocDriveId;
    if (!targetDriveId) return '';
    setIsLoadingDrivePdf(true);
    try {
      const url = await downloadCertificateFromDrive(targetDriveId);
      setDriveDataUrl(url);
      return url;
    } finally {
      setIsLoadingDrivePdf(false);
    }
  };

  const handleUploadDoc = (targetDocType: 'Notice' | 'Order') => (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !onUpdateDocument) return;

    if (file.size > 15 * 1024 * 1024) {
      toast.error('PDF / document size must be under 15MB');
      return;
    }

    const reader = new FileReader();
    reader.onload = async ev => {
      const base64 = String(ev.target?.result || '');
      if (!base64) return;

      setIsProcessingUpload(true);
      try {
        const isReplacingNoticeWithOrder =
          targetDocType === 'Order' &&
          (record.activeDocType === 'Notice' || Boolean(record.activeDocData || record.activeDocDriveId));

        let parsedPatch: Partial<LitigationRecord> = {};
        if (file.name.toLowerCase().endsWith('.pdf')) {
          try {
            const { parsed } = await api.parseLitigationPdf(base64, file.name, activeCategory);
            if (parsed.formType) parsedPatch.formType = parsed.formType;
            if (parsed.arn) parsedPatch.arn = parsed.arn;
            if (parsed.din) parsedPatch.din = parsed.din;
            if (parsed.issuingAuthority) parsedPatch.issuingAuthority = parsed.issuingAuthority;
            if (parsed.taxAmount !== undefined) parsedPatch.taxAmount = parsed.taxAmount;
            if (parsed.interestAmount !== undefined) parsedPatch.interestAmount = parsed.interestAmount;
            if (parsed.penaltyAmount !== undefined) parsedPatch.penaltyAmount = parsed.penaltyAmount;
            if (parsed.totalDemandAmount !== undefined) parsedPatch.totalDemandAmount = parsed.totalDemandAmount;
            if (parsed.preDepositAmount !== undefined) parsedPatch.preDepositAmount = parsed.preDepositAmount;
            if (targetDocType === 'Order') {
              if (parsed.referenceNo && !record.referenceNo) {
                parsedPatch.referenceNo = parsed.referenceNo;
              }
              if (parsed.oioRefNo && !record.oioRefNo) {
                parsedPatch.oioRefNo = parsed.oioRefNo;
              }
              if (parsed.orderDate) {
                parsedPatch.orderDate = parsed.orderDate;
              }
              if (
                record.status === 'Pending' ||
                record.status === 'Filed'
              ) {
                if (parsed.suggestedStatus === 'Drop' || parsed.suggestedStatus === 'Demand') {
                  parsedPatch.status = parsed.suggestedStatus as LitigationStatus;
                }
              }
            } else {
              if (parsed.referenceNo && !record.referenceNo) parsedPatch.referenceNo = parsed.referenceNo;
              if (parsed.section && !record.section) parsedPatch.section = parsed.section;
              if (parsed.taxPeriod && !record.taxPeriod) parsedPatch.taxPeriod = parsed.taxPeriod;
              if (parsed.issuedDate && !record.issuedDate) parsedPatch.issuedDate = parsed.issuedDate;
              if (parsed.dueDate && !record.dueDate) parsedPatch.dueDate = parsed.dueDate;
            }
          } catch {
            // Non-blocking: attach PDF even if scanned image PDF cannot extract text
          }
        }

        const previousDriveId =
          targetDocType === 'Order' && record.activeDocType === 'Notice'
            ? record.activeDocDriveId
            : undefined;

        let cloudPatch: Partial<LitigationRecord> = {
          activeDocDriveId: '',
          activeDocDriveUrl: '',
          activeDocGmailId: '',
          activeDocGmailUrl: '',
          activeDocGmailAccount: '',
        };

        if (getGoogleDriveAccessToken()) {
          const archived = await archiveLitigationDocToGoogleVault({
            dataUrl: base64,
            fileName: file.name,
            gstin,
            clientName,
            category: activeCategory,
            docType: targetDocType,
            formType: parsedPatch.formType || record.formType,
            referenceNo: parsedPatch.referenceNo || parsedPatch.oioRefNo || record.referenceNo,
            arn: parsedPatch.arn || record.arn,
            previousNoticeDriveId: previousDriveId,
          });
          cloudPatch = {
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
        } else if (previousDriveId) {
          await deleteFileFromDrive(previousDriveId, { interactive: false });
        }

        await onUpdateDocument(record, {
          ...parsedPatch,
          ...cloudPatch,
          activeDocType: targetDocType,
          activeDocData: base64,
          activeDocName: file.name,
          activeDocSavedAt: cloudPatch.activeDocSavedAt || new Date().toISOString(),
          noticeDocClearedForOrder:
            targetDocType === 'Order'
              ? Boolean(isReplacingNoticeWithOrder || record.noticeDocClearedForOrder)
              : false,
        });

        setDriveDataUrl('');
        toast.success(
          targetDocType === 'Order'
            ? 'Order Copy saved and prior Notice Copy deleted!'
            : 'Notice Copy saved cleanly!'
        );
      } catch (err: any) {
        toast.error(err?.message || 'Failed to update litigation document');
      } finally {
        setIsProcessingUpload(false);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleDeleteActiveDoc = async () => {
    if (!onUpdateDocument) return;
    if (!confirm('Delete the stored Notice/Order PDF copy from App Vault and Drive?')) return;
    if (record.activeDocDriveId) {
      await deleteFileFromDrive(record.activeDocDriveId, { interactive: false });
    }
    await onUpdateDocument(record, {
      activeDocData: '',
      activeDocName: '',
      activeDocDriveId: '',
      activeDocDriveUrl: '',
      activeDocGmailId: '',
      activeDocGmailUrl: '',
      activeDocSavedAt: '',
    });
    setDriveDataUrl('');
    toast.success('Document removed from Vault');
  };

  const handleSyncActiveDocToDrive = async () => {
    if (!onUpdateDocument) return;
    setIsSyncingDrive(true);
    try {
      const dataUrl = await ensureDriveDataUrl();
      if (!dataUrl) {
        toast.error('No PDF data available to upload.');
        return;
      }
      const docType: 'Notice' | 'Order' = isOrder ? 'Order' : 'Notice';
      const archived = await archiveLitigationDocToGoogleVault({
        dataUrl,
        fileName: activeFileName,
        gstin,
        clientName,
        category: activeCategory,
        docType,
        formType: record.formType,
        referenceNo: record.referenceNo || record.oioRefNo,
        arn: record.arn,
        previousNoticeDriveId:
          docType === 'Order' && record.activeDocType === 'Notice' ? record.activeDocDriveId : undefined,
      });
      if (!archived.driveUrl && !archived.gmailUrl) {
        toast.warning(archived.warnings[0] || 'Connect Gmail in Settings > Gmail Vault & Watcher first.');
        return;
      }
      await onUpdateDocument(record, {
        activeDocDriveId: archived.driveId || record.activeDocDriveId || '',
        activeDocDriveUrl: archived.driveUrl || record.activeDocDriveUrl || '',
        activeDocGmailId: archived.gmailId || record.activeDocGmailId || '',
        activeDocGmailUrl: archived.gmailUrl || record.activeDocGmailUrl || '',
        activeDocGmailAccount: archived.gmailAccount || record.activeDocGmailAccount || '',
        activeDocSavedAt: archived.savedAt || new Date().toISOString(),
      });
      toast.success(`Saved ${docType} PDF to Google Drive (Notices & Orders folder)!`);
    } catch (err: any) {
      toast.error(err?.message || 'Failed to save PDF to Google Drive.');
    } finally {
      setIsSyncingDrive(false);
    }
  };

  const handleDownload = async () => {
    try {
      const dataUrl = await ensureDriveDataUrl();
      if (!dataUrl) {
        if (record.activeDocDriveUrl) {
          window.open(record.activeDocDriveUrl, '_blank', 'noopener,noreferrer');
          return;
        }
        toast.error('No PDF data available');
        return;
      }
      const link = document.createElement('a');
      link.href = dataUrl;
      link.download =
        activeEntry?.fileName ||
        record.activeDocName ||
        `${isOrder ? 'Order' : 'Notice'}_${record.referenceNo || record.arn || clientName}.pdf`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    } catch (err: any) {
      toast.error(err?.message || 'Download failed');
    }
  };

  const handlePrint = async () => {
    try {
      const dataUrl = await ensureDriveDataUrl();
      if (!dataUrl) return;
      const win = window.open('', '_blank');
      if (!win) return;
      if (isPdf) {
        win.document.write(
          `<iframe src="${dataUrl}" style="width:100%;height:100vh;border:none;"></iframe>`
        );
      } else {
        win.document.write(
          `<div style="text-align:center;padding:24px;"><img src="${dataUrl}" style="max-width:100%;" /></div>`
        );
      }
      win.document.close();
      setTimeout(() => win.print(), 400);
    } catch (err: any) {
      toast.error(err?.message || 'Print failed');
    }
  };

  const handleWhatsAppShare = () => {
    const label = isOrder ? 'Final Order Copy' : `${activeCategory} / Notice Copy`;
    const msg = [
      `Dear ${clientName},`,
      `Sharing GST ${label}${record.formType ? ` (${record.formType})` : ''}:`,
      record.referenceNo ? `Ref No: ${record.referenceNo}` : '',
      record.arn ? `ARN: ${record.arn}` : '',
      record.taxPeriod ? `Period: ${record.taxPeriod}` : '',
      record.activeDocDriveUrl ? `PDF Link: ${record.activeDocDriveUrl}` : '',
    ]
      .filter(Boolean)
      .join('\n');
    const url = `https://wa.me/?text=${encodeURIComponent(msg)}`;
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  const handleEmailPdf = async () => {
    if (!recipientEmail.trim()) {
      toast.error('Enter recipient email address');
      return;
    }
    setIsSendingEmail(true);
    try {
      const dataUrl = await ensureDriveDataUrl();
      if (!dataUrl) {
        toast.error('No PDF data available to attach');
        return;
      }
      const blob = dataUrlToBlob(dataUrl);
      const docLabel = isOrder ? 'Order Copy' : 'Notice Copy';
      await sendCertificateEmailViaGmail({
        toEmail: recipientEmail.trim(),
        subject: `GST ${docLabel}${record.formType ? ` (${record.formType})` : ''} - ${clientName}`,
        bodyText: [
          `Dear ${clientName},`,
          ``,
          `Please find attached the GST ${docLabel}.`,
          record.referenceNo ? `Reference No: ${record.referenceNo}` : '',
          record.arn ? `ARN: ${record.arn}` : '',
          record.taxPeriod ? `Tax Period: ${record.taxPeriod}` : '',
          record.activeDocDriveUrl ? `Drive Link: ${record.activeDocDriveUrl}` : '',
        ]
          .filter(Boolean)
          .join('\n'),
        fileName: activeEntry?.fileName || record.activeDocName || `${docLabel.replace(/\s+/g, '_')}.pdf`,
        blob,
      });
      toast.success(`PDF sent via Gmail to ${recipientEmail.trim()}`);
      setShowEmailPrompt(false);
    } catch (err: any) {
      toast.error(err?.message || 'Failed to send PDF via Gmail');
    } finally {
      setIsSendingEmail(false);
    }
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[1000060] bg-slate-900/75 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="bg-white w-full max-w-4xl rounded-3xl shadow-2xl border border-slate-200 overflow-hidden flex flex-col max-h-[92vh]"
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 sm:px-6 py-4 bg-slate-900 text-white flex items-start sm:items-center justify-between gap-3 shrink-0 overflow-hidden">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 flex-wrap">
              <span
                className={`px-2.5 py-0.5 rounded-full text-[10px] font-extrabold uppercase tracking-wider ${
                  hasDoc
                    ? isOrder
                      ? 'bg-emerald-500 text-white'
                      : 'bg-amber-500 text-slate-950'
                    : 'bg-slate-700 text-slate-300'
                }`}
              >
                {hasDoc ? (isOrder ? '⚖️ Order Copy Active' : '📄 Notice Copy Active') : 'No PDF Attached'}
              </span>
              {record.formType && (
                <span className="px-2 py-0.5 rounded bg-slate-800 text-indigo-300 text-[10px] font-bold">
                  {record.formType}
                </span>
              )}
              <h3 className="text-sm font-bold truncate">{clientName}</h3>
            </div>
            <p className="text-[11px] text-slate-400 font-mono mt-1 truncate">
              {gstin ? `${gstin} • ` : ''}
              Ref: {record.referenceNo || '—'}
              {record.arn ? ` • ARN: ${record.arn}` : ''}
              {record.din ? ` • DIN: ${record.din}` : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-full bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white flex items-center justify-center shrink-0"
          >
            <FaIcon className="fas fa-times" />
          </button>
        </div>

        {/* Notice -> Order auto-cleanup indicator */}
        {record.noticeDocClearedForOrder && isOrder && (
          <div className="px-6 py-2 bg-emerald-50 border-b border-emerald-100 text-[11px] font-semibold text-emerald-800 flex items-center gap-2">
            <FaIcon className="fas fa-check-circle text-emerald-600" />
            <span>
              Final Order Copy is stored. Prior Notice PDF copy was automatically deleted from App Vault & Google Drive.
            </span>
          </div>
        )}

        {/* Multi-Tab Portal Documents Bar (Intimation, Notice, Reply, Hearing, Appeal, Order) */}
        {docEntries.length > 0 && (
          <div className="px-6 py-2.5 bg-white border-b border-slate-200 flex items-center gap-2 overflow-x-auto no-scrollbar">
            <span className="text-[10px] font-black uppercase tracking-wider text-slate-400 shrink-0">
              Folder Docs ({docEntries.length}):
            </span>
            {docEntries.map((entry) => {
              const active = activeEntry?.key === entry.key;
              return (
                <button
                  key={entry.key}
                  type="button"
                  onClick={() => {
                    setSelectedDocKey(entry.key);
                    setDriveDataUrl('');
                  }}
                  className={`px-3 py-1 rounded-lg text-xs font-bold border transition-all shrink-0 cursor-pointer flex items-center gap-1.5 ${
                    active
                      ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                      : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  <FaIcon className={`fas ${entry.dataUrl || entry.driveId ? 'fa-file-pdf text-rose-500' : 'fa-file-alt text-slate-400'} ${active ? '!text-white' : ''} text-[11px]`} />
                  <span>{entry.label}</span>
                  {entry.date && <span className={`text-[10px] font-mono ${active ? 'text-indigo-200' : 'text-slate-400'}`}>({entry.date})</span>}
                </button>
              );
            })}
          </div>
        )}

        {/* Action Bar */}
        <div className="px-6 py-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            {onUpdateDocument && (
              <>
                <input
                  ref={noticeInputRef}
                  type="file"
                  accept="application/pdf,.pdf,image/*"
                  className="hidden"
                  onChange={handleUploadDoc('Notice')}
                />
                <input
                  ref={orderInputRef}
                  type="file"
                  accept="application/pdf,.pdf,image/*"
                  className="hidden"
                  onChange={handleUploadDoc('Order')}
                />
                {!isOrder && (
                  <button
                    type="button"
                    disabled={isProcessingUpload}
                    onClick={() => noticeInputRef.current?.click()}
                    className="px-3 py-1.5 rounded-xl bg-white border border-slate-300 hover:border-indigo-400 text-slate-700 text-xs font-bold transition-colors"
                  >
                    <FaIcon className="fas fa-upload mr-1.5 text-indigo-500" />
                    {hasDoc ? 'Replace Notice PDF' : 'Upload Notice PDF'}
                  </button>
                )}
                <button
                  type="button"
                  disabled={isProcessingUpload}
                  onClick={() => orderInputRef.current?.click()}
                  className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-sm transition-colors"
                >
                  {isProcessingUpload ? (
                    <FaIcon className="fas fa-circle-notch fa-spin mr-1.5" />
                  ) : (
                    <FaIcon className="fas fa-gavel mr-1.5" />
                  )}
                  {isOrder
                    ? 'Replace Order Copy PDF'
                    : 'Order Received? Upload Order & Delete Notice'}
                </button>
              </>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {record.replyDocData && (
              <a
                href={record.replyDocData}
                download={record.replyDocName || `Reply_${record.replyReferenceNo || record.referenceNo || 'GST'}.pdf`}
                className="px-2.5 py-1.5 rounded-xl bg-amber-50 border border-amber-200 hover:bg-amber-100 text-amber-800 text-xs font-bold"
                title="Download Linked Reply Submission PDF"
              >
                <FaIcon className="fas fa-reply mr-1" />Reply PDF
              </a>
            )}
            {hasDoc && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    const targetUrl = blobPreviewUrl || effectiveDocData;
                    if (targetUrl) window.open(targetUrl, '_blank', 'noopener,noreferrer');
                  }}
                  className="px-2.5 py-1.5 rounded-xl bg-white border border-slate-200 hover:bg-slate-100 text-slate-700 text-xs font-bold inline-flex items-center"
                  title="Open PDF in a new browser tab"
                >
                  <FaIcon className="fas fa-external-link-alt mr-1 text-indigo-600" />Open Tab
                </button>
                <button
                  type="button"
                  onClick={handleDownload}
                  className="px-2.5 py-1.5 rounded-xl bg-white border border-slate-200 hover:bg-slate-100 text-slate-700 text-xs font-bold inline-flex items-center"
                >
                  <FaIcon className="fas fa-download mr-1 text-indigo-600" />Download
                </button>
                <button
                  type="button"
                  onClick={handlePrint}
                  className="px-2.5 py-1.5 rounded-xl bg-white border border-slate-200 hover:bg-slate-100 text-slate-700 text-xs font-bold"
                >
                  <FaIcon className="fas fa-print mr-1 text-slate-600" />Print
                </button>
                <button
                  type="button"
                  onClick={handleWhatsAppShare}
                  className="px-2.5 py-1.5 rounded-xl bg-emerald-50 border border-emerald-200 hover:bg-emerald-100 text-emerald-700 text-xs font-bold"
                >
                  <FaIcon className="fab fa-whatsapp mr-1" />WhatsApp
                </button>
                <button
                  type="button"
                  onClick={() => setShowEmailPrompt(s => !s)}
                  className="px-2.5 py-1.5 rounded-xl bg-indigo-50 border border-indigo-200 hover:bg-indigo-100 text-indigo-700 text-xs font-bold"
                >
                  <FaIcon className="fas fa-envelope mr-1" />Email PDF
                </button>
              </>
            )}
            {record.activeDocDriveUrl ? (
              <a
                href={record.activeDocDriveUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="px-2.5 py-1.5 rounded-xl bg-blue-50 border border-blue-200 text-blue-700 text-xs font-bold hover:bg-blue-100"
              >
                <FaIcon className="fab fa-google-drive mr-1" />Drive
              </a>
            ) : hasDoc && onUpdateDocument ? (
              <button
                type="button"
                onClick={handleSyncActiveDocToDrive}
                disabled={isSyncingDrive}
                className="px-2.5 py-1.5 rounded-xl bg-blue-50 border border-blue-200 text-blue-700 text-xs font-bold hover:bg-blue-100 disabled:opacity-50"
                title="Save Notice / Order PDF to separate Google Drive folder"
              >
                <FaIcon className={`fab fa-google-drive mr-1 ${isSyncingDrive ? 'fa-spin' : ''}`} />
                {isSyncingDrive ? 'Saving...' : 'Save to Drive'}
              </button>
            ) : null}
            {record.activeDocGmailUrl && (
              <a
                href={record.activeDocGmailUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="px-2.5 py-1.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-bold hover:bg-rose-100"
              >
                <FaIcon className="fas fa-envelope-open-text mr-1" />Gmail
              </a>
            )}
            {hasDoc && onUpdateDocument && (
              <button
                type="button"
                onClick={handleDeleteActiveDoc}
                title="Delete active PDF"
                className="w-8 h-8 rounded-xl bg-rose-50 border border-rose-200 hover:bg-rose-100 text-rose-600 flex items-center justify-center text-xs"
              >
                <FaIcon className="fas fa-trash-alt" />
              </button>
            )}
          </div>
        </div>

        {/* Inline Email Sender */}
        {showEmailPrompt && (
          <div className="px-6 py-3 bg-indigo-50 border-b border-indigo-100 flex flex-wrap items-center gap-2">
            <span className="text-xs font-bold text-indigo-900">Send PDF via Gmail to:</span>
            <input
              type="email"
              value={recipientEmail}
              onChange={e => setRecipientEmail(e.target.value)}
              placeholder="client@email.com"
              className="flex-1 min-w-[220px] px-3 py-1.5 rounded-lg border border-indigo-200 text-xs bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
            <button
              type="button"
              disabled={isSendingEmail}
              onClick={handleEmailPdf}
              className="px-4 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold"
            >
              {isSendingEmail ? 'Sending...' : 'Send Attachment'}
            </button>
          </div>
        )}

        {/* Viewer Body */}
        <div className="flex-1 bg-slate-100 p-4 overflow-auto min-h-[380px] flex items-center justify-center">
          {isLoadingDrivePdf ? (
            <div className="text-center space-y-2 text-slate-600">
              <FaIcon className="fas fa-circle-notch fa-spin text-2xl text-indigo-600" />
              <p className="text-xs font-semibold">Loading PDF from Google Drive Vault...</p>
            </div>
          ) : hasDoc ? (
            isPdf ? (
              <iframe
                src={blobPreviewUrl || effectiveDocData}
                title={activeFileName || 'Litigation Document PDF'}
                className="w-full h-[64vh] rounded-xl border border-slate-300 bg-white shadow-sm"
              />
            ) : (
              <img
                src={blobPreviewUrl || effectiveDocData}
                alt={activeFileName || 'Litigation Document'}
                className="max-h-[64vh] rounded-xl shadow-md border border-slate-200"
              />
            )
          ) : hasTextOnly ? (
            <div className="w-full max-w-3xl bg-white rounded-2xl border border-slate-200 p-6 shadow-sm space-y-2">
              <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                <h4 className="text-sm font-bold text-slate-900">{activeEntry?.label} — Extracted Portal Text</h4>
                {activeEntry?.refNo && <span className="text-xs font-mono text-indigo-600">{activeEntry.refNo}</span>}
              </div>
              <pre className="whitespace-pre-wrap text-xs text-slate-700 font-mono leading-relaxed">{activeEntry?.textSummary}</pre>
            </div>
          ) : (
            <div className="text-center max-w-md space-y-3 py-10">
              <div className="w-16 h-16 rounded-2xl bg-slate-200 text-slate-400 flex items-center justify-center text-2xl mx-auto">
                <FaIcon className="fas fa-file-pdf" />
              </div>
              <div>
                <h4 className="text-sm font-bold text-slate-800">No Notice or Order PDF Attached Yet</h4>
                <p className="text-xs text-slate-500 mt-1">
                  Upload the <b>Notice Copy</b> while proceedings are pending. Once the final order is passed,
                  upload the <b>Order Copy</b> — Clientify will automatically delete the old Notice PDF.
                </p>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
};
