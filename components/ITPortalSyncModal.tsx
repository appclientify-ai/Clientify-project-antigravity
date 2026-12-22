import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Client, ITProfile, RefundStatus } from '../types';
import { api } from '../services/api';
import { saveSyncedItrReturnEntry } from '../services/itMailSyncService';
import { archiveItDocToGoogleVault } from '../services/googleWorkspace';
import { autoBillForReturnFiling } from '../services/returnBillingService';
import { ayToFy, inferNatureAndEmploymentFromItr, normalizeAssessmentYear } from '../shared/itPortalParser';
import { fyToAy } from '../services/itShareHelper';
import FaIcon from './FaIcon';

const AUDIT_FIN_DATA_KEY = 'clientify_audit_fin_data_v3';

export type ITPortalSyncMode = 'all' | 'profile' | 'itr' | 'audit';

interface NormalizedFiledReturnRow {
  assessmentYear: string;
  itrForm: string;
  acknowledgementNo: string;
  filingDate: string;
  refundStatus: RefundStatus;
  portalStatus: string;
  convertToFiled: boolean;
  selected?: boolean;
}

interface NormalizedFiledFormRow {
  assessmentYear: string;
  fy: string;
  formType: string;
  acknowledgementNo: string;
  filingDate: string;
  caName?: string;
  udin?: string;
  status: string;
  selected?: boolean;
}

interface NormalizedItSyncState {
  profile: {
    pan: string;
    legalName: string;
    fatherName: string;
    dob: string;
    aadhaarLinked?: boolean;
    aadhaarStatus?: string;
    aadhaarNumber?: string;
    mobile: string;
    email: string;
    address: string;
    category: string;
    itrForm: string;
    natureOfWork?: string;
    employmentType?: string;
    bankDetails?: {
      bankName?: string;
      accountNo?: string;
      ifsc?: string;
    };
  };
  filedReturns: NormalizedFiledReturnRow[];
  returnPdfDataUrl: string;
  returnPdfFileName: string;
  returnPdfAy?: string;
  returnPdfParsedAy?: string;
  returnPdfsByAy?: Record<string, { dataUrl: string; fileName: string; parsedAy?: string }>;
  filedForms: NormalizedFiledFormRow[];
  auditPdfDataUrl: string;
  auditPdfFileName: string;
  balanceSheetPdfDataUrl: string;
  balanceSheetPdfFileName: string;
  warnings: string[];
}

interface ITPortalSyncModalProps {
  isOpen: boolean;
  onClose: () => void;
  clients: Client[];
  defaultClientId?: string;
  selectedAY?: string;
  selectedFY?: string;
  mode?: ITPortalSyncMode;
  onSynced?: (result: { clientId: string; convertedAys: string[]; focusedAy?: string }) => void;
}

function toPdfDataUrl(b64?: string): string {
  if (!b64) return '';
  const trimmed = String(b64).trim();
  if (!trimmed) return '';
  return trimmed.startsWith('data:') ? trimmed : `data:application/pdf;base64,${trimmed}`;
}

export const ITPortalSyncModal: React.FC<ITPortalSyncModalProps> = ({
  isOpen,
  onClose,
  clients,
  defaultClientId,
  selectedAY,
  selectedFY,
  mode = 'all',
  onSynced,
}) => {
  const queryClient = useQueryClient();

  const [selectedClientId, setSelectedClientId] = useState<string>(defaultClientId || '');
  const [clientSearch, setClientSearch] = useState('');

  // Step selection toggles — initialized strictly per mode (Profile Only vs ITR Only vs Audit vs All)
  const [stepProfile, setStepProfile] = useState(mode === 'all' || mode === 'profile');
  const [stepReturns, setStepReturns] = useState(mode === 'all' || mode === 'itr');
  const [stepAudit, setStepAudit] = useState(mode === 'audit' || mode === 'all');
  const [targetAyChoice, setTargetAyChoice] = useState<string>(selectedAY || '');
  const [autoFillOnOpen, setAutoFillOnOpen] = useState(true);
  const [autoLogoutAfterSync, setAutoLogoutAfterSync] = useState(
    () => localStorage.getItem('clientify_it_auto_logout') !== 'false'
  );
  const [autoSaveOnResult, setAutoSaveOnResult] = useState(true);
  const latestUpdatedItPassRef = useRef<string>('');

  const [extensionInstalled, setExtensionInstalled] = useState(false);
  const [syncState, setSyncState] = useState<'idle' | 'working' | 'review' | 'saved' | 'error'>('idle');
  const [stageMessage, setStageMessage] = useState('');
  const [errorText, setErrorText] = useState('');
  const [isApplying, setIsApplying] = useState(false);
  const [normalized, setNormalized] = useState<NormalizedItSyncState | null>(null);
  const [appliedSummary, setAppliedSummary] = useState<string>('');

  const selectedClient = useMemo(
    () => clients.find(c => c.id === selectedClientId) || null,
    [clients, selectedClientId]
  );

  const filteredClients = useMemo(() => {
    const q = clientSearch.trim().toLowerCase();
    const sorted = [...clients].sort((a, b) =>
      (a.legalName || a.tradeName || '').localeCompare(b.legalName || b.tradeName || '')
    );
    if (!q) return sorted.slice(0, 80);
    return sorted
      .filter(
        c =>
          (c.legalName || '').toLowerCase().includes(q) ||
          (c.tradeName || '').toLowerCase().includes(q) ||
          (c.itProfile?.pan || c.pan || '').toLowerCase().includes(q) ||
          (c.mobile || '').includes(q)
      )
      .slice(0, 80);
  }, [clients, clientSearch]);

  useEffect(() => {
    if (!isOpen) return;
    if (defaultClientId) setSelectedClientId(defaultClientId);
    setTargetAyChoice(selectedAY || '');
    setStepProfile(mode === 'all' || mode === 'profile');
    setStepReturns(mode === 'all' || mode === 'itr');
    setStepAudit(mode === 'all' || mode === 'audit');
    setSyncState('idle');
    setErrorText('');
    setStageMessage('');
    setAppliedSummary('');
    setNormalized(null);
  }, [isOpen, defaultClientId, mode, selectedAY]);

  useEffect(() => {
    if (!isOpen) return;
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleEsc);
    return () => window.removeEventListener('keydown', handleEsc);
  }, [isOpen, onClose]);

  const applyNormalizedToVault = async (
    payload: NormalizedItSyncState,
    explicitClient?: Client | null
  ) => {
    setIsApplying(true);
    try {
      const targetPan = (payload.profile.pan || explicitClient?.itProfile?.pan || explicitClient?.pan || '')
        .trim()
        .toUpperCase();

      let targetClient =
        explicitClient ||
        clients.find(c => c.id === selectedClientId) ||
        (targetPan
          ? clients.find(c => (c.itProfile?.pan || c.pan || '').toUpperCase() === targetPan)
          : undefined) ||
        null;

      if (!targetClient && !targetPan) {
        throw new Error('Select a client or sync a valid PAN before saving to Vault.');
      }

      const cleanMob = payload.profile.mobile.replace(/\D/g, '').slice(-10);
      const baseProfile: Partial<ITProfile> = targetClient?.itProfile || {
        pan: targetPan,
        username: targetPan,
        password: '',
        category: (payload.profile.category as any) || 'Individual',
      };

      const resolvedItrFiled = (
        payload.profile.itrForm || baseProfile.itrFiled || 'N/A'
      ) as ITProfile['itrFiled'];

      const rawWork = String(payload.profile.natureOfWork || '').trim();
      const mappedWork =
        rawWork === 'Business' || rawWork === 'Profession' || rawWork === 'Business/Profession'
          ? 'Business/Profession'
          : rawWork === 'Capital Gain' || rawWork === 'Capital Gains'
            ? 'Capital Gains'
            : rawWork;
      const inferredWork = inferNatureAndEmploymentFromItr(
        resolvedItrFiled === 'N/A' ? '' : resolvedItrFiled,
        '',
        payload.profile.category || baseProfile.category
      );

      const resolvedAadhaarStatus = (
        payload.profile.aadhaarStatus ||
        (payload.profile.aadhaarLinked === true
          ? 'Linked'
          : payload.profile.aadhaarLinked === false
            ? 'Not Linked'
            : baseProfile.aadhaarStatus) ||
        'Unknown'
      ) as ITProfile['aadhaarStatus'];

      const mergedProfile: ITProfile = {
        ...baseProfile,
        pan: targetPan || baseProfile.pan || '',
        username: baseProfile.username || targetPan || '',
        password: latestUpdatedItPassRef.current || baseProfile.password || '',
        fatherName: payload.profile.fatherName || baseProfile.fatherName || '',
        dob: payload.profile.dob || baseProfile.dob || targetClient?.dob || '',
        aadhaarLinked:
          typeof payload.profile.aadhaarLinked === 'boolean'
            ? payload.profile.aadhaarLinked
            : baseProfile.aadhaarLinked,
        aadhaarStatus: resolvedAadhaarStatus,
        aadhaarNumber: payload.profile.aadhaarNumber || baseProfile.aadhaarNumber || '',
        category: (payload.profile.category || baseProfile.category || 'Individual') as any,
        itrFiled: resolvedItrFiled,
        natureOfWork: (mappedWork || inferredWork.natureOfWork || baseProfile.natureOfWork || 'Salaried') as any,
        employmentType: ((payload.profile.employmentType || inferredWork.employmentType || baseProfile.employmentType || 'Private') as any),
        lastSyncAt: new Date().toISOString(),
      };

      const mergedBankDetails =
        payload.profile.bankDetails && (payload.profile.bankDetails.accountNo || payload.profile.bankDetails.ifsc)
          ? {
            accountName: targetClient?.bankDetails?.accountName || payload.profile.legalName || '',
            bankName: payload.profile.bankDetails.bankName || targetClient?.bankDetails?.bankName || '',
            accountNo: payload.profile.bankDetails.accountNo || targetClient?.bankDetails?.accountNo || '',
            ifsc: payload.profile.bankDetails.ifsc || targetClient?.bankDetails?.ifsc || '',
          }
          : targetClient?.bankDetails;

      const resolvedName =
        payload.profile.legalName ||
        targetClient?.legalName ||
        targetClient?.tradeName ||
        targetPan ||
        'Income Tax Client';
      const nextClientPayload: Client = targetClient
        ? {
          ...targetClient,
          legalName: payload.profile.legalName || targetClient.legalName || resolvedName,
          tradeName: targetClient.tradeName || payload.profile.legalName || resolvedName,
          pan: mergedProfile.pan || targetClient.pan,
          mobile: cleanMob || targetClient.mobile || '',
          email: payload.profile.email || targetClient.email || '',
          address: payload.profile.address || targetClient.address || '',
          dob: mergedProfile.dob || targetClient.dob || '',
          bankDetails: mergedBankDetails,
          itProfile: mergedProfile,
        }
        : {
          id: `c_${Date.now()}`,
          legalName: resolvedName,
          tradeName: resolvedName,
          pan: mergedProfile.pan,
          mobile: cleanMob,
          email: payload.profile.email || '',
          address: payload.profile.address || '',
          dob: mergedProfile.dob || '',
          bankDetails: mergedBankDetails,
          services: ['Income Tax'],
          status: 'Active',
          createdAt: Date.now(),
          itProfile: mergedProfile,
        };

      const savedClient = await api.saveClient(nextClientPayload);
      setSelectedClientId(savedClient.id);

      // 1. Convert fetched AY ITR(s) to Filed & archive PDF into exact AY & Google Drive
      const selectedReturns = payload.filedReturns.filter(r => r.selected !== false);
      const targetAyNorm = targetAyChoice ? normalizeAssessmentYear(targetAyChoice) : '';
      const returnsToSave =
        targetAyNorm && selectedReturns.some(r => normalizeAssessmentYear(r.assessmentYear) === targetAyNorm)
          ? selectedReturns.filter(r => normalizeAssessmentYear(r.assessmentYear) === targetAyNorm)
          : targetAyNorm
            ? []
            : selectedReturns;

      const existingItrRes = await api.getAppData('clientify_itr_filing_data_v2').catch(() => ({ data: {} }));
      const allItrMap = existingItrRes?.data && typeof existingItrRes.data === 'object' ? existingItrRes.data : {};
      const convertedAys: string[] = [];
      let driveItrArchivedCount = 0;
      const driveWarnings: string[] = [];

      const verifiedSingleAy =
        normalizeAssessmentYear(payload.returnPdfParsedAy || '') ||
        normalizeAssessmentYear(payload.returnPdfAy || '');

      for (let i = 0; i < returnsToSave.length; i++) {
        const ret = returnsToSave[i];
        const ayNorm = normalizeAssessmentYear(ret.assessmentYear);
        if (!ayNorm) continue;

        const existingEntry = allItrMap?.[ayNorm]?.[savedClient.id];
        const perAyDoc = payload.returnPdfsByAy?.[ayNorm];
        const perAyMatchesVerified =
          perAyDoc?.dataUrl && (!perAyDoc.parsedAy || normalizeAssessmentYear(perAyDoc.parsedAy) === ayNorm);

        const matchesPrimaryPdf =
          Boolean(payload.returnPdfDataUrl) &&
          (verifiedSingleAy
            ? verifiedSingleAy === ayNorm
            : Boolean(payload.returnPdfFileName && payload.returnPdfFileName.includes(ayNorm)));

        const chosenItrDataUrl = perAyMatchesVerified
          ? perAyDoc!.dataUrl
          : matchesPrimaryPdf
            ? payload.returnPdfDataUrl
            : undefined;
        const chosenItrFileName = perAyMatchesVerified
          ? perAyDoc!.fileName
          : matchesPrimaryPdf
            ? payload.returnPdfFileName
            : undefined;

        const savedItrEntry: any = await saveSyncedItrReturnEntry({
          client: savedClient,
          ay: ayNorm,
          filingDate: ret.filingDate,
          ackNo: ret.acknowledgementNo,
          itrForm: ret.itrForm,
          refundStatus: ret.refundStatus || 'N/A',
          itrFile: chosenItrDataUrl,
          itrFileName: chosenItrFileName,
          syncedFrom: 'IT Portal Extension',
          existingEntry,
        });
        if (chosenItrDataUrl && savedItrEntry?.itrDriveId) {
          driveItrArchivedCount++;
        }
        if (Array.isArray(savedItrEntry?._driveWarnings) && savedItrEntry._driveWarnings.length > 0) {
          driveWarnings.push(...savedItrEntry._driveWarnings);
        }

        await autoBillForReturnFiling({
          client: savedClient,
          scope: 'itr',
          year: ayNorm,
          itrForm: ret.itrForm,
        }).catch(() => { });

        convertedAys.push(ayNorm);
      }

      // 2. Save Tax Audit Form (3CA/3CB-3CD) & Audited Balance Sheet if fetched
      const selectedForms = payload.filedForms.filter(f => f.selected !== false);
      let savedAuditCount = 0;
      if (selectedForms.length > 0 || payload.auditPdfDataUrl || payload.balanceSheetPdfDataUrl) {
        const auditRes = await api.getAppData(AUDIT_FIN_DATA_KEY).catch(() => ({ data: {} }));
        const nextAuditAll: Record<string, Record<string, any>> =
          auditRes?.data && typeof auditRes.data === 'object' ? { ...auditRes.data } : {};

        const rowsToProcess: NormalizedFiledFormRow[] =
          selectedForms.length > 0
            ? selectedForms
            : [
              {
                assessmentYear: selectedAY || (selectedFY ? fyToAy(selectedFY) : '2026-27'),
                fy: selectedFY || (selectedAY ? ayToFy(selectedAY) : '2025-26'),
                formType: 'Form 3CB-3CD',
                acknowledgementNo: '',
                filingDate: new Date().toISOString().split('T')[0],
                status: 'Filed',
              },
            ];

        for (let idx = 0; idx < rowsToProcess.length; idx++) {
          const fRow = rowsToProcess[idx];
          const fyKey =
            fRow.fy ||
            (fRow.assessmentYear ? ayToFy(fRow.assessmentYear) : '') ||
            selectedFY ||
            '2025-26';
          if (!fyKey) continue;

          const prevYearMap = nextAuditAll[fyKey] ? { ...nextAuditAll[fyKey] } : {};
          const prevEntry = prevYearMap[savedClient.id] || { bsStatus: 'Pending', auditFiled: false };

          let auditDriveId = prevEntry.auditReportDriveId;
          let auditDriveUrl = prevEntry.auditReportDriveUrl;
          let auditReportFile = prevEntry.auditReportFile;
          const attachPdf = idx === 0 && Boolean(payload.auditPdfDataUrl);

          if (attachPdf) {
            const clientDisplayName = savedClient.legalName || savedClient.tradeName || targetPan;
            const auditName = payload.auditPdfFileName || `${clientDisplayName}_TaxAudit_${fyKey}.pdf`;
            try {
              const v = await archiveItDocToGoogleVault({
                dataUrl: payload.auditPdfDataUrl,
                fileName: auditName,
                pan: savedClient.itProfile?.pan || targetPan,
                clientName: clientDisplayName,
                ay: fRow.assessmentYear || fyToAy(fyKey),
                ackNo: fRow.acknowledgementNo,
                docKind: 'TaxAuditReport',
              });
              if (v.driveId) {
                auditDriveId = v.driveId;
                auditDriveUrl = v.driveUrl;
              }
            } catch {
              // Keep in-app storage on Drive failure
            }
            auditReportFile = auditDriveId ? undefined : payload.auditPdfDataUrl;
          }

          prevYearMap[savedClient.id] = {
            ...prevEntry,
            auditFiled: true,
            auditDate: fRow.filingDate || prevEntry.auditDate || new Date().toISOString().split('T')[0],
            auditFormType: fRow.formType || prevEntry.auditFormType || 'Form 3CB-3CD',
            auditAckNo: fRow.acknowledgementNo || prevEntry.auditAckNo,
            udin: fRow.udin || prevEntry.udin,
            caName: fRow.caName || prevEntry.caName,
            auditReportFile,
            auditReportFileName: attachPdf
              ? payload.auditPdfFileName || `TaxAudit_${fyKey}.pdf`
              : prevEntry.auditReportFileName,
            auditReportDriveId: auditDriveId,
            auditReportDriveUrl: auditDriveUrl,
            bsStatus: prevEntry.bsStatus === 'Pending' && attachPdf ? 'Ready' : prevEntry.bsStatus || 'Ready',
            bsDate: prevEntry.bsDate || fRow.filingDate || new Date().toISOString().split('T')[0],
            syncedFrom: 'IT Portal Extension',
          };

          nextAuditAll[fyKey] = prevYearMap;
          savedAuditCount++;

          await autoBillForReturnFiling({
            client: savedClient,
            scope: 'tax_audit',
            year: fyToAy(fyKey),
            subPeriod: `Audit AY ${fyToAy(fyKey)}`,
          }).catch(() => { });
        }

        await api.patchAppData(AUDIT_FIN_DATA_KEY, nextAuditAll);
      }

      queryClient.invalidateQueries({ queryKey: ['it_clients'] });
      queryClient.invalidateQueries({ queryKey: ['clients'] });
      queryClient.invalidateQueries({ queryKey: ['itr_filing_page_data'] });
      queryClient.invalidateQueries({ queryKey: ['tax_audit_filing_page_data'] });
      queryClient.invalidateQueries({ queryKey: ['invoices'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard_summary'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard_data'] });
      window.dispatchEvent(new Event('clientify_db_change'));

      const summaryParts = [stepProfile ? 'Profile synced' : 'IT Sync saved'];
      if (convertedAys.length > 0) {
        summaryParts.push(`${convertedAys.length} AY converted to Filed (${convertedAys.join(', ')})`);
      }
      if (driveItrArchivedCount > 0) {
        summaryParts.push(`${driveItrArchivedCount} ITR PDF saved to Google Drive`);
      }
      if (savedAuditCount > 0) {
        summaryParts.push(`${savedAuditCount} Audit form(s) updated`);
      }
      const msg = summaryParts.join(' • ');
      const normalizedTargetChoice = targetAyChoice ? normalizeAssessmentYear(targetAyChoice) : '';
      const focusedAy =
        (normalizedTargetChoice && convertedAys.includes(normalizedTargetChoice) ? normalizedTargetChoice : '') ||
        convertedAys[0] ||
        '';
      setAppliedSummary(msg);
      setSyncState('saved');
      toast.success(msg);
      if (driveWarnings.length > 0 && driveItrArchivedCount === 0) {
        toast.info(driveWarnings[0]);
      }
      onSynced?.({ clientId: savedClient.id, convertedAys, focusedAy });
    } catch (err: any) {
      const m = err?.message || 'Failed to save synced Income Tax data.';
      setErrorText(m);
      setSyncState('error');
      toast.error(m);
    } finally {
      setIsApplying(false);
    }
  };

  useEffect(() => {
    if (!isOpen) return;

    const pingExtension = () => {
      if (document.documentElement?.dataset?.clientifyExtVersion) {
        setExtensionInstalled(true);
      }
      window.postMessage({ type: 'CLIENTIFY_EXTENSION_PING' }, '*');
    };

    const handleExtensionMessage = async (event: MessageEvent) => {
      if (event.source !== window || !event.data || typeof event.data !== 'object') return;
      const msg = event.data;

      if (msg.type === 'CLIENTIFY_EXTENSION_READY') {
        setExtensionInstalled(true);
        return;
      }

      if (msg.type === 'CLIENTIFY_EXTENSION_PASSWORD_UPDATED' && msg.portal === 'it' && msg.newPassword) {
        latestUpdatedItPassRef.current = String(msg.newPassword).trim();
        return;
      }

      if (msg.type === 'CLIENTIFY_EXTENSION_IT_PROGRESS') {
        setErrorText('');
        setSyncState('working');
        setStageMessage(msg.stageMessage || 'Running step-by-step Income Tax e-Portal extraction...');
        return;
      }

      if (msg.type === 'CLIENTIFY_EXTENSION_IT_ERROR') {
        setSyncState('error');
        const m = msg.error || 'Income Tax Portal Extension sync failed.';
        setErrorText(m);
        toast.error(m);
        return;
      }

      if (msg.type === 'CLIENTIFY_EXTENSION_IT_RESULT' && msg.extracted) {
        if (msg.extracted.updatedPassword) {
          latestUpdatedItPassRef.current = String(msg.extracted.updatedPassword).trim();
        }
        setErrorText('');
        setSyncState('working');
        setStageMessage('Normalizing Profile, Multi-AY ITRs & Audit PDFs...');
        try {
          const resp = await api.normalizeItPortalSync(msg.extracted, {
            pan: selectedClient?.itProfile?.pan || selectedClient?.pan || '',
            dob: selectedClient?.itProfile?.dob || '',
            ...(msg.fallbackInput || {}),
          });
          const d = resp?.data || {};
          const nextNorm: NormalizedItSyncState = {
            profile: {
              pan: d.profile?.pan || selectedClient?.itProfile?.pan || selectedClient?.pan || '',
              legalName: d.profile?.legalName || selectedClient?.legalName || selectedClient?.tradeName || '',
              fatherName: d.profile?.fatherName || selectedClient?.itProfile?.fatherName || '',
              dob: d.profile?.dob || selectedClient?.itProfile?.dob || selectedClient?.dob || '',
              aadhaarLinked:
                typeof d.profile?.aadhaarLinked === 'boolean'
                  ? d.profile.aadhaarLinked
                  : selectedClient?.itProfile?.aadhaarLinked,
              aadhaarStatus: d.profile?.aadhaarStatus || selectedClient?.itProfile?.aadhaarStatus || '',
              aadhaarNumber: d.profile?.aadhaarNumber || selectedClient?.itProfile?.aadhaarNumber || '',
              mobile: d.profile?.mobile || selectedClient?.mobile || '',
              email: d.profile?.email || selectedClient?.email || '',
              address: d.profile?.address || selectedClient?.address || '',
              category: d.profile?.category || selectedClient?.itProfile?.category || 'Individual',
              itrForm: d.profile?.itrForm || selectedClient?.itProfile?.itrFiled || '',
              natureOfWork: d.profile?.natureOfWork || '',
              employmentType: d.profile?.employmentType || '',
              bankDetails: d.profile?.bankDetails || selectedClient?.bankDetails,
            },
            filedReturns: (Array.isArray(d.filedReturns) ? d.filedReturns : []).map((r: any) => ({
              assessmentYear: r.assessmentYear || '',
              itrForm: r.itrForm || 'ITR-1',
              acknowledgementNo: r.acknowledgementNo || '',
              filingDate: r.filingDate || '',
              refundStatus: (r.refundStatus as RefundStatus) || 'N/A',
              portalStatus: r.portalStatus || 'Filed',
              convertToFiled: true,
              selected: true,
            })),
            returnPdfDataUrl: toPdfDataUrl(d.returnPdfBase64),
            returnPdfFileName: d.returnPdfFileName || '',
            returnPdfAy: d.returnPdfAy || '',
            returnPdfParsedAy: d.returnPdfParsedAy || '',
            returnPdfsByAy: d.returnPdfsByAy && typeof d.returnPdfsByAy === 'object'
              ? Object.fromEntries(
                  Object.entries(d.returnPdfsByAy).map(([k, v]: [string, any]) => [
                    k,
                    {
                      dataUrl: toPdfDataUrl(v?.base64 || v?.dataUrl),
                      fileName: v?.fileName || `ITR_${k}.pdf`,
                      parsedAy: v?.parsedAy || k,
                    },
                  ])
                )
              : undefined,
            filedForms: (Array.isArray(d.filedForms) ? d.filedForms : []).map((f: any) => ({
              assessmentYear: f.assessmentYear || '',
              fy: f.fy || '',
              formType: f.formType || 'Form 3CB-3CD',
              acknowledgementNo: f.acknowledgementNo || '',
              filingDate: f.filingDate || '',
              caName: f.caName || '',
              udin: f.udin || '',
              status: f.status || 'Filed',
              selected: true,
            })),
            auditPdfDataUrl: toPdfDataUrl(d.auditPdfBase64),
            auditPdfFileName: d.auditPdfFileName || '',
            balanceSheetPdfDataUrl: toPdfDataUrl(d.balanceSheetPdfBase64),
            balanceSheetPdfFileName: d.balanceSheetPdfFileName || '',
            warnings: Array.isArray(d.warnings) ? d.warnings : [],
          };

          setNormalized(nextNorm);
          if (autoSaveOnResult) {
            await applyNormalizedToVault(nextNorm, selectedClient);
          } else {
            setSyncState('review');
            toast.success('IT Portal data extracted! Review & click Apply to Vault.');
          }
        } catch (err: any) {
          setSyncState('error');
          const m = err?.message || 'Failed to normalize IT Portal sync payload.';
          setErrorText(m);
          toast.error(m);
        }
      }
    };

    window.addEventListener('message', handleExtensionMessage);
    window.addEventListener('focus', pingExtension);
    pingExtension();
    const timer = window.setTimeout(pingExtension, 600);
    return () => {
      window.removeEventListener('message', handleExtensionMessage);
      window.removeEventListener('focus', pingExtension);
      window.clearTimeout(timer);
    };
  }, [isOpen, selectedClient, selectedAY, selectedFY, autoSaveOnResult]);

  if (!isOpen) return null;

  const resolveEffectiveSteps = (override?: 'all' | 'profile' | 'returns' | 'audit' | 'logout') => {
    if (override === 'profile') return { profile: true, returns: false, audit: false, logout: autoLogoutAfterSync };
    if (override === 'returns') return { profile: false, returns: true, audit: false, logout: autoLogoutAfterSync };
    if (override === 'audit') return { profile: false, returns: false, audit: true, logout: autoLogoutAfterSync };
    if (override === 'logout') return { profile: false, returns: false, audit: false, logout: true };
    if (override === 'all') return { profile: true, returns: true, audit: true, logout: autoLogoutAfterSync };
    return {
      profile: Boolean(stepProfile),
      returns: Boolean(stepReturns),
      audit: Boolean(stepAudit),
      logout: Boolean(autoLogoutAfterSync),
    };
  };

  const resolveStepMode = (override?: 'all' | 'profile' | 'returns' | 'audit' | 'logout') => {
    if (override) return override;
    const s = resolveEffectiveSteps();
    if (s.profile && s.returns && s.audit) return 'all';
    if (s.profile && !s.returns && !s.audit) return 'profile';
    if (!s.profile && s.returns && !s.audit) return 'returns';
    if (!s.profile && !s.returns && s.audit) return 'audit';
    return 'custom';
  };

  const buildPayload = (stepOverride?: 'all' | 'profile' | 'returns' | 'audit' | 'logout', clearCookies = false) => {
    const pan = (selectedClient?.itProfile?.pan || selectedClient?.pan || '').trim().toUpperCase();
    const effectiveAy = targetAyChoice ? normalizeAssessmentYear(targetAyChoice) : (selectedAY ? normalizeAssessmentYear(selectedAY) : (selectedFY ? fyToAy(selectedFY) : ''));
    const steps = resolveEffectiveSteps(stepOverride);
    return {
      clientId: selectedClient?.id || '',
      pan,
      username: selectedClient?.itProfile?.username || pan,
      password: autoFillOnOpen ? selectedClient?.itProfile?.password || '' : '',
      dob: selectedClient?.itProfile?.dob || '',
      targetAY: effectiveAy,
      targetFY: effectiveAy ? ayToFy(effectiveAy) : (selectedFY || ''),
      stepMode: resolveStepMode(stepOverride),
      steps,
      clearCookies,
      autoLogoutAfterSync,
    };
  };

  const handleOpenItLogin = (clearCookies = false, stepOverride?: 'all' | 'profile' | 'returns' | 'audit') => {
    localStorage.setItem('clientify_it_auto_logout', String(autoLogoutAfterSync));
    if (stepOverride === 'profile') {
      setStepProfile(true); setStepReturns(false); setStepAudit(false);
    } else if (stepOverride === 'returns') {
      setStepProfile(false); setStepReturns(true); setStepAudit(false);
    } else if (stepOverride === 'audit') {
      setStepProfile(false); setStepReturns(false); setStepAudit(true);
    }
    const eff = resolveEffectiveSteps(stepOverride);
    const activeLabels = [
      eff.profile ? 'Profile & Bank Only' : '',
      eff.returns ? `Filed ITR Copy${targetAyChoice ? ` (AY ${targetAyChoice} / FY ${ayToFy(targetAyChoice)})` : ''}` : '',
      eff.audit ? 'Audit Forms & Balance Sheet' : '',
    ].filter(Boolean);
    setErrorText('');
    setAppliedSummary('');
    setSyncState('working');
    setStageMessage(
      `Opening Income Tax e-Portal for ${activeLabels.join(' + ') || 'Selected Steps'}... Verify PAN, Password & OTP once; Extension fetches & saves automatically.`
    );
    window.postMessage(
      {
        type: 'CLIENTIFY_EXTENSION_OPEN_IT_LOGIN',
        payload: buildPayload(stepOverride, clearCookies),
      },
      '*'
    );
  };

  const handleSyncActiveTab = (stepOverride?: 'all' | 'profile' | 'returns' | 'audit' | 'logout') => {
    localStorage.setItem('clientify_it_auto_logout', String(autoLogoutAfterSync));
    if (stepOverride === 'profile') {
      setStepProfile(true); setStepReturns(false); setStepAudit(false);
    } else if (stepOverride === 'returns') {
      setStepProfile(false); setStepReturns(true); setStepAudit(false);
    } else if (stepOverride === 'audit') {
      setStepProfile(false); setStepReturns(false); setStepAudit(true);
    }
    setErrorText('');
    setAppliedSummary('');
    setSyncState('working');
    const eff = resolveEffectiveSteps(stepOverride);
    const stepDesc = stepOverride === 'logout'
      ? 'Clean Logout'
      : [
          eff.profile ? 'Profile Only' : '',
          eff.returns ? `ITR${targetAyChoice ? ` AY ${targetAyChoice}` : ''}` : '',
          eff.audit ? 'Audit' : '',
        ].filter(Boolean).join(' + ') || 'Selected Steps';
    setStageMessage(`Running IT Portal Step (${stepDesc}) on open tab...`);
    window.postMessage(
      {
        type: 'CLIENTIFY_EXTENSION_START_IT_SYNC',
        payload: buildPayload(stepOverride, false),
      },
      '*'
    );
  };

  const handleLoadLastSync = () => {
    setErrorText('');
    window.postMessage({ type: 'CLIENTIFY_EXTENSION_GET_LAST_IT' }, '*');
  };

  const modalNode = (
    <div
      className="fixed inset-0 z-[999999] flex items-center justify-center p-3 sm:p-5 bg-slate-950/70 backdrop-blur-sm animate-in fade-in duration-150"
      onClick={onClose}
    >
      <div
        className="w-full max-w-4xl max-h-[92vh] bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <header className="px-5 py-4 bg-gradient-to-r from-indigo-950 via-slate-900 to-emerald-950 text-white flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="px-2 py-0.5 rounded-full text-[11px] font-bold uppercase tracking-wider bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                IT e-Portal Step-by-Step Fetch
              </span>
              <span
                className={`px-2 py-0.5 rounded-full text-[11px] font-bold border ${extensionInstalled
                  ? 'bg-emerald-500/15 text-emerald-200 border-emerald-400/30'
                  : 'bg-amber-500/20 text-amber-200 border-amber-400/30'
                  }`}
              >
                {extensionInstalled ? '● Extension Connected' : '○ Extension Ping Pending'}
              </span>
            </div>
            <h2 className="text-lg font-extrabold tracking-tight mt-1">
              Income Tax Profile, Filed ITR (Auto-Filed) & Audit Balance Sheet Sync
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="h-9 w-9 rounded-full bg-white/10 hover:bg-white/20 text-white flex items-center justify-center cursor-pointer"
          >
            <FaIcon className="fas fa-times" />
          </button>
        </header>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4 text-sm">
          {/* Client Selection */}
          <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-850 border border-slate-200 dark:border-slate-800 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="text-xs font-extrabold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                1. Target Assessee (PAN)
              </label>
              {selectedClient && (
                <span className="font-mono text-xs font-bold px-2.5 py-1 rounded-lg bg-indigo-100 dark:bg-indigo-900/50 text-indigo-700 dark:text-indigo-300">
                  PAN: {selectedClient.itProfile?.pan || selectedClient.pan || 'MISSING'}
                  {selectedAY ? ` • Focus AY ${selectedAY}` : ''}
                  {selectedFY ? ` • Focus FY ${selectedFY}` : ''}
                </span>
              )}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <input
                type="text"
                placeholder="Filter client by Name, PAN or Mobile..."
                value={clientSearch}
                onChange={(e) => setClientSearch(e.target.value)}
                className="h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm outline-none focus:ring-2 focus:ring-indigo-500"
              />
              <select
                value={selectedClientId}
                onChange={(e) => setSelectedClientId(e.target.value)}
                className="h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm font-semibold outline-none focus:ring-2 focus:ring-indigo-500"
              >
                <option value="">Auto-detect from logged-in PAN...</option>
                {filteredClients.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.legalName || c.tradeName} ({c.itProfile?.pan || c.pan || 'No PAN'})
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Step Checkboxes & Separate Detail / ITR Dedicated Actions */}
          <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-extrabold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                2. Select Steps to Fetch
              </div>
              <div className="flex items-center gap-2 text-xs">
                <label className="font-bold text-slate-500">Target FY / AY:</label>
                <select
                  value={targetAyChoice}
                  onChange={(e) => setTargetAyChoice(e.target.value)}
                  className="h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-xs font-bold"
                >
                  <option value="">All AYs (Separate PDF per AY)</option>
                  {['2026-27', '2025-26', '2024-25', '2023-24', '2022-23', '2021-22', '2020-21'].map((ay) => (
                    <option key={ay} value={ay}>AY {ay} (FY {ayToFy(ay)})</option>
                  ))}
                </select>
              </div>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
              <label className="flex items-start gap-2.5 p-3 rounded-xl bg-slate-50 dark:bg-slate-850 border border-slate-200 dark:border-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={stepProfile}
                  onChange={(e) => setStepProfile(e.target.checked)}
                  className="mt-1 h-4 w-4 accent-indigo-600"
                />
                <span>
                  <strong className="block text-slate-900 dark:text-white text-xs">Step 1: My Profile + Bank</strong>
                  <span className="text-xs text-slate-500">Name, Father Name, DOB, Mobile, Email, Address, Bank & IFSC</span>
                </span>
              </label>

              <label className="flex items-start gap-2.5 p-3 rounded-xl bg-slate-50 dark:bg-slate-850 border border-slate-200 dark:border-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={stepReturns}
                  onChange={(e) => setStepReturns(e.target.checked)}
                  className="mt-1 h-4 w-4 accent-indigo-600"
                />
                <span>
                  <strong className="block text-slate-900 dark:text-white text-xs">Step 2: Filed ITRs + Receipt PDF</strong>
                  <span className="text-xs text-slate-500">Fetches AY returns & automatically converts AY status to Filed</span>
                </span>
              </label>

              <label className="flex items-start gap-2.5 p-3 rounded-xl bg-slate-50 dark:bg-slate-850 border border-slate-200 dark:border-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={stepAudit}
                  onChange={(e) => setStepAudit(e.target.checked)}
                  className="mt-1 h-4 w-4 accent-indigo-600"
                />
                <span>
                  <strong className="block text-slate-900 dark:text-white text-xs">Step 3: Audit Forms & Balance Sheet</strong>
                  <span className="text-xs text-slate-500">View Filed Forms (3CA/3CB-3CD, 10B & Audit PDFs)</span>
                </span>
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-4 pt-1 text-xs font-medium text-slate-700 dark:text-slate-300">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoFillOnOpen}
                  onChange={(e) => setAutoFillOnOpen(e.target.checked)}
                  className="h-4 w-4 accent-indigo-600"
                />
                Auto-fill PAN & Password on Login
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoSaveOnResult}
                  onChange={(e) => setAutoSaveOnResult(e.target.checked)}
                  className="h-4 w-4 accent-emerald-600"
                />
                Auto-save & convert fetched AY to Filed immediately
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoLogoutAfterSync}
                  onChange={(e) => setAutoLogoutAfterSync(e.target.checked)}
                  className="h-4 w-4 accent-indigo-600"
                />
                Clean Logout after extraction
              </label>
            </div>

            {/* Primary & Step Buttons */}
            <div className="flex flex-wrap items-center gap-2 pt-2">
              <button
                type="button"
                onClick={() => handleOpenItLogin(false)}
                className="h-10 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs shadow-sm flex items-center gap-2 cursor-pointer"
              >
                <FaIcon className="fas fa-rocket" />{' '}
                {stepProfile && !stepReturns && !stepAudit
                  ? 'Open IT Portal & Fetch Profile Only'
                  : !stepProfile && stepReturns && !stepAudit
                    ? `Open IT Portal & Fetch ITR (${targetAyChoice ? `AY ${targetAyChoice} / FY ${ayToFy(targetAyChoice)}` : 'All AYs'})`
                    : !stepProfile && !stepReturns && stepAudit
                      ? 'Open IT Portal & Fetch Audit Forms'
                      : 'Open IT Portal & Fetch Selected Steps'}
              </button>
              <button
                type="button"
                onClick={() => handleSyncActiveTab()}
                className="h-10 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs shadow-sm flex items-center gap-2 cursor-pointer"
              >
                <FaIcon className="fas fa-sync-alt" /> Already Logged In? Sync Open Tab
              </button>
              <button
                type="button"
                onClick={() => handleOpenItLogin(true)}
                className="h-10 px-3.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-bold text-xs border border-slate-200 dark:border-slate-700 cursor-pointer"
              >
                Reset Cookies & Open Login
              </button>
              <button
                type="button"
                onClick={handleLoadLastSync}
                className="h-10 px-3.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-bold text-xs border border-slate-200 dark:border-slate-700 cursor-pointer"
              >
                Load Last Sync
              </button>
            </div>
          </div>

          {/* Progress / Error / Saved Banner */}
          {syncState === 'working' && (
            <div className="p-3.5 rounded-2xl bg-indigo-50 dark:bg-indigo-950/50 border border-indigo-200 dark:border-indigo-800 flex items-center gap-3 text-indigo-800 dark:text-indigo-200 font-semibold text-xs">
              <span className="h-4 w-4 rounded-full border-2 border-indigo-600 border-t-transparent animate-spin shrink-0" />
              <span>{stageMessage || 'Working on Income Tax e-Portal...'}</span>
            </div>
          )}

          {errorText && (
            <div className="p-3.5 rounded-2xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 font-semibold text-xs">
              {errorText}
            </div>
          )}

          {appliedSummary && (
            <div className="p-3.5 rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200 font-bold text-xs flex items-center justify-between gap-2">
              <span>✅ {appliedSummary}</span>
            </div>
          )}

          {/* Review Extracted Results */}
          {normalized && (
            <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 space-y-4 bg-white dark:bg-slate-900">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
                  Extracted Income Tax Portal Data Review
                </h3>
                <button
                  type="button"
                  disabled={isApplying}
                  onClick={() => applyNormalizedToVault(normalized, selectedClient)}
                  className="h-9 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs shadow-sm cursor-pointer disabled:opacity-50"
                >
                  {isApplying ? 'Saving...' : 'Save & Apply to Vault (Convert AY -> Filed)'}
                </button>
              </div>

              {normalized.warnings.length > 0 && (
                <div className="p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-xs text-amber-800 dark:text-amber-300 space-y-1">
                  {normalized.warnings.map((w, idx) => (
                    <div key={idx}>• {w}</div>
                  ))}
                </div>
              )}

              {/* Profile summary fields */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                <div>
                  <label className="text-slate-500 font-bold">PAN</label>
                  <input
                    value={normalized.profile.pan}
                    onChange={(e) =>
                      setNormalized({ ...normalized, profile: { ...normalized.profile, pan: e.target.value.toUpperCase() } })
                    }
                    className="w-full h-9 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-mono font-bold mt-1"
                  />
                </div>
                <div>
                  <label className="text-slate-500 font-bold">Legal Name</label>
                  <input
                    value={normalized.profile.legalName}
                    onChange={(e) =>
                      setNormalized({ ...normalized, profile: { ...normalized.profile, legalName: e.target.value } })
                    }
                    className="w-full h-9 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-semibold mt-1"
                  />
                </div>
                <div>
                  <label className="text-slate-500 font-bold">Father Name</label>
                  <input
                    value={normalized.profile.fatherName}
                    onChange={(e) =>
                      setNormalized({ ...normalized, profile: { ...normalized.profile, fatherName: e.target.value } })
                    }
                    className="w-full h-9 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 mt-1"
                  />
                </div>
                <div>
                  <label className="text-slate-500 font-bold">DOB</label>
                  <input
                    value={normalized.profile.dob}
                    onChange={(e) =>
                      setNormalized({ ...normalized, profile: { ...normalized.profile, dob: e.target.value } })
                    }
                    className="w-full h-9 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 mt-1"
                  />
                </div>
                <div>
                  <label className="text-slate-500 font-bold">Mobile</label>
                  <input
                    value={normalized.profile.mobile}
                    onChange={(e) =>
                      setNormalized({ ...normalized, profile: { ...normalized.profile, mobile: e.target.value } })
                    }
                    className="w-full h-9 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-mono mt-1"
                  />
                </div>
                <div>
                  <label className="text-slate-500 font-bold">Email</label>
                  <input
                    value={normalized.profile.email}
                    onChange={(e) =>
                      setNormalized({ ...normalized, profile: { ...normalized.profile, email: e.target.value } })
                    }
                    className="w-full h-9 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 mt-1"
                  />
                </div>
                <div>
                  <label className="text-slate-500 font-bold">ITR Form Filed</label>
                  <input
                    value={normalized.profile.itrForm || 'N/A'}
                    onChange={(e) => {
                      const nextForm = e.target.value;
                      const inferred = inferNatureAndEmploymentFromItr(nextForm, '', normalized.profile.category);
                      setNormalized({
                        ...normalized,
                        profile: {
                          ...normalized.profile,
                          itrForm: nextForm,
                          natureOfWork: inferred.natureOfWork,
                          employmentType: inferred.employmentType,
                        },
                      });
                    }}
                    className="w-full h-9 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-bold mt-1"
                  />
                </div>
                <div>
                  <label className="text-slate-500 font-bold">Nature of Income</label>
                  <select
                    value={normalized.profile.natureOfWork || 'Salaried'}
                    onChange={(e) =>
                      setNormalized({
                        ...normalized,
                        profile: { ...normalized.profile, natureOfWork: e.target.value },
                      })
                    }
                    className="w-full h-9 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-bold mt-1"
                  >
                    <option value="Salaried">Salaried</option>
                    <option value="Business/Profession">Business/Profession</option>
                    <option value="Capital Gains">Capital Gains</option>
                    <option value="House Property">House Property</option>
                    <option value="Other Sources">Other Sources</option>
                  </select>
                </div>
                <div>
                  <label className="text-slate-500 font-bold">Employment Sector</label>
                  <select
                    value={normalized.profile.employmentType || 'Private'}
                    onChange={(e) =>
                      setNormalized({
                        ...normalized,
                        profile: { ...normalized.profile, employmentType: e.target.value },
                      })
                    }
                    className="w-full h-9 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-bold mt-1"
                  >
                    <option value="Private">Private</option>
                    <option value="Govt">Govt</option>
                    <option value="PSU">PSU</option>
                    <option value="Pensioner">Pensioner</option>
                    <option value="N/A">N/A</option>
                  </select>
                </div>
                <div>
                  <label className="text-slate-500 font-bold">Aadhaar-PAN Link Status</label>
                  <input
                    value={
                      [normalized.profile.aadhaarStatus || 'Unknown', normalized.profile.aadhaarNumber]
                        .filter(Boolean)
                        .join(' • ')
                    }
                    readOnly
                    className="w-full h-9 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-semibold mt-1"
                  />
                </div>
                <div>
                  <label className="text-slate-500 font-bold">Primary Refund Bank</label>
                  <input
                    value={
                      [
                        normalized.profile.bankDetails?.bankName,
                        normalized.profile.bankDetails?.accountNo,
                        normalized.profile.bankDetails?.ifsc,
                      ]
                        .filter(Boolean)
                        .join(' • ') || '—'
                    }
                    readOnly
                    className="w-full h-9 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-mono mt-1"
                  />
                </div>
              </div>

              {/* Filed ITRs (Auto-Converted -> Filed) */}
              {normalized.filedReturns.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-xs font-extrabold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                    Filed Returns Detected ({normalized.filedReturns.length}) — Automatically Converted to Filed
                  </div>
                  <div className="divide-y divide-slate-100 dark:divide-slate-800 rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden">
                    {normalized.filedReturns.map((row, idx) => (
                      <label
                        key={`${row.assessmentYear}-${idx}`}
                        className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-slate-50/70 dark:bg-slate-850 text-xs cursor-pointer"
                      >
                        <div className="flex items-center gap-2.5">
                          <input
                            type="checkbox"
                            checked={row.selected !== false}
                            onChange={(e) => {
                              const next = [...normalized.filedReturns];
                              next[idx] = { ...next[idx], selected: e.target.checked };
                              setNormalized({ ...normalized, filedReturns: next });
                            }}
                            className="h-4 w-4 accent-emerald-600"
                          />
                          <span className="font-extrabold text-slate-900 dark:text-white">AY {row.assessmentYear}</span>
                          <span className="px-2 py-0.5 rounded bg-indigo-100 dark:bg-indigo-900/50 text-indigo-700 dark:text-indigo-300 font-bold">
                            {row.itrForm}
                          </span>
                          <span className="font-mono text-slate-600 dark:text-slate-300">
                            Ack: {row.acknowledgementNo || '—'}
                          </span>
                          {row.filingDate && <span className="text-slate-500">({row.filingDate})</span>}
                        </div>
                        <span className="px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-900/60 text-emerald-800 dark:text-emerald-200 font-extrabold">
                          ✓ Mark Filed
                        </span>
                      </label>
                    ))}
                  </div>
                </div>
              )}

              {/* Filed Audit Forms */}
              {(normalized.filedForms.length > 0 || normalized.auditPdfDataUrl) && (
                <div className="space-y-1.5">
                  <div className="text-xs font-extrabold uppercase tracking-wider text-purple-700 dark:text-purple-400">
                    Filed Tax Audit & Financials ({normalized.filedForms.length || 1})
                  </div>
                  <div className="divide-y divide-slate-100 dark:divide-slate-800 rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden">
                    {normalized.filedForms.map((f, idx) => (
                      <div key={idx} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs">
                        <div className="flex items-center gap-2">
                          <span className="font-bold text-slate-900 dark:text-white">{f.formType}</span>
                          {f.fy && <span className="text-slate-500">FY {f.fy}</span>}
                          {f.acknowledgementNo && <span className="font-mono text-slate-500">Ack: {f.acknowledgementNo}</span>}
                        </div>
                        <span className="px-2 py-0.5 rounded bg-purple-100 dark:bg-purple-900/50 text-purple-700 dark:text-purple-300 font-bold">
                          Audit PDF Ready
                        </span>
                      </div>
                    ))}
                    {normalized.auditPdfFileName && (
                      <div className="px-3 py-2 text-xs text-slate-600 dark:text-slate-300">
                        📎 Downloaded Audit PDF: <strong>{normalized.auditPdfFileName}</strong>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <footer className="px-5 py-3.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-850 flex items-center justify-between gap-3 shrink-0">
          <span className="text-xs text-slate-500">
            Fetched AYs automatically convert to <strong>Filed</strong> and archive PDF receipts.
          </span>
          <button
            type="button"
            onClick={onClose}
            className="h-9 px-5 rounded-xl bg-slate-900 dark:bg-indigo-600 text-white text-xs font-bold cursor-pointer"
          >
            Close
          </button>
        </footer>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modalNode, document.body) : modalNode;
};

export default ITPortalSyncModal;
