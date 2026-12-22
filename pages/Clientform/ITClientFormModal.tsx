import React, { useState, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Client, NatureOfWork, ClientStatus, Stakeholder } from '../../types.ts';
import { api } from '../../services/api.ts';
import { ITAutoFetchPanel, ItAutoFetchApplyPayload } from '../../components/ITAutoFetchPanel';
import { inferItCategoryFromPan, inferNatureAndEmploymentFromItr } from '../../shared/itPortalParser';
import { saveSyncedItrReturnEntry } from '../../services/itMailSyncService';
import { toast } from 'sonner';

interface ITClientFormModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSave: (client: Client) => void;
  initialData?: Client | null;
  context?: 'it';
  initialAutoFetchOpen?: boolean;
}

const IT_FORM_TABS = [
  { id: 1, name: '1. PAN & Credentials', short: 'Credentials', icon: '🔑' },
  { id: 2, name: '2. Personal & Employment', short: 'Particulars', icon: '👤' },
  { id: 3, name: '3. Bank & Remarks', short: 'Bank & Notes', icon: '🏦' },
];

const ITClientFormModal: React.FC<ITClientFormModalProps> = ({ isOpen, onClose, onSave, initialData, initialAutoFetchOpen = false }) => {
  const queryClient = useQueryClient();
  const [activeTabStep, setActiveTabStep] = useState<number>(1);
  const [error, setError] = useState<string | null>(null);
  const [showPassword, setShowPassword] = useState(true);
  const [isDataLinked, setIsDataLinked] = useState(false);
  const [showAutoFetchPanel, setShowAutoFetchPanel] = useState(initialAutoFetchOpen);
  const [autoFetchMode, setAutoFetchMode] = useState<'file' | 'gmail' | 'portal'>(
    initialAutoFetchOpen ? 'portal' : 'file'
  );
  const [profileFetchTriggerKey, setProfileFetchTriggerKey] = useState(0);
  const [pendingFetchedReturn, setPendingFetchedReturn] = useState<{
    ay: string;
    filingDate?: string;
    ackNo?: string;
    itrForm?: string;
    refundStatus?: string;
    itrFile?: string;
    itrFileName?: string;
    multiAyRows?: Array<{
      assessmentYear: string;
      itrForm?: string;
      acknowledgementNo?: string;
      filingDate?: string;
      refundStatus?: string;
    }>;
  } | null>(null);

  const { data: existingClientsData } = useQuery({
    queryKey: ['clients'],
    queryFn: () => api.getClients(),
    staleTime: 1000 * 60 * 5,
    enabled: isOpen,
  });

  const existingClients = useMemo(() => existingClientsData || [], [existingClientsData]);

  const saveMutation = useMutation({
    mutationFn: (clientData: Partial<Client>) => api.saveClient(clientData),
    onSuccess: async (saved) => {
      if (pendingFetchedReturn) {
        try {
          if (pendingFetchedReturn.ay && (pendingFetchedReturn.itrFile || pendingFetchedReturn.ackNo || pendingFetchedReturn.filingDate)) {
            await saveSyncedItrReturnEntry({
              client: saved,
              ay: pendingFetchedReturn.ay,
              filingDate: pendingFetchedReturn.filingDate,
              ackNo: pendingFetchedReturn.ackNo,
              itrForm: pendingFetchedReturn.itrForm,
              refundStatus: (pendingFetchedReturn.refundStatus as any) || 'N/A',
              itrFile: pendingFetchedReturn.itrFile,
              itrFileName: pendingFetchedReturn.itrFileName,
              syncedFrom: 'pdf',
            });
          }
          if (Array.isArray(pendingFetchedReturn.multiAyRows) && pendingFetchedReturn.multiAyRows.length > 0) {
            for (const row of pendingFetchedReturn.multiAyRows) {
              if (!row.assessmentYear || row.assessmentYear === pendingFetchedReturn.ay) continue;
              await saveSyncedItrReturnEntry({
                client: saved,
                ay: row.assessmentYear,
                filingDate: row.filingDate,
                ackNo: row.acknowledgementNo,
                itrForm: row.itrForm,
                refundStatus: (row.refundStatus as any) || 'N/A',
                syncedFrom: 'portal',
              });
            }
          }
        } catch {
          // Client profile already saved even if ITR attachment sync warns
        }
      }
      queryClient.invalidateQueries({ queryKey: ['clients'] });
      queryClient.invalidateQueries({ queryKey: ['it_clients'] });
      queryClient.invalidateQueries({ queryKey: ['itr_filing_page_data'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard_summary'] });
      queryClient.invalidateQueries({ queryKey: ['nav_counts'] });
      toast.success(initialData ? 'IT Record Updated' : 'New IT Profile Created');
      onSave(saved);
      onClose();
    },
    onError: (err: any) => {
      setError(err.message || "Cloud vault synchronization failed.");
    }
  });

  const isSaving = saveMutation.isPending;

  const createItStakeholder = (designation?: string): Stakeholder => ({
    id: Math.random().toString(36).substr(2, 9),
    name: '',
    mobile: '',
    pan: '',
    email: '',
    dob: '',
    designation: designation || 'Partner'
  });

  const [formData, setFormData] = useState<Partial<Client>>({
    legalName: '',
    tradeName: '',
    mobile: '',
    email: '',
    address: '',
    status: 'Active',
    itProfile: {
      pan: '',
      username: '',
      password: '',
      category: 'Individual',
      fatherName: '',
      dob: '',
      aadhaarLinked: undefined,
      aadhaarStatus: 'Unknown',
      aadhaarNumber: '',
      natureOfWork: 'Salaried',
      employmentType: 'Private',
      businessName: '',
      itrFiled: 'ITR-1',
      stakeholders: []
    },
    bankDetails: { bankName: '', accountNo: '', ifsc: '' },
    remarks: ''
  });

  useEffect(() => {
    if (isOpen) {
      setActiveTabStep(1);
      setShowAutoFetchPanel(Boolean(initialAutoFetchOpen));
      setAutoFetchMode(initialAutoFetchOpen ? 'portal' : 'file');
      setProfileFetchTriggerKey(0);
      setPendingFetchedReturn(null);
      if (initialData) {
        setFormData({
          ...initialData,
          itProfile: {
            ...initialData.itProfile,
            pan: initialData.itProfile?.pan || initialData.pan || '',
            username: initialData.itProfile?.username || initialData.pan || '',
            category: initialData.itProfile?.category || 'Individual',
            stakeholders: initialData.itProfile?.stakeholders || initialData.gstProfile?.stakeholders || []
          }
        });
        setIsDataLinked(false);
      } else {
        resetForm();
      }
    }
  }, [isOpen, initialData]);

  // Handle ESC key to dismiss modal
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  const resetForm = () => {
    setFormData({
      legalName: '', 
      tradeName: '', 
      mobile: '', 
      email: '', 
      address: '',
      status: 'Active',
      itProfile: {
        pan: '', username: '', password: '', category: 'Individual',
        fatherName: '', dob: '', aadhaarLinked: undefined, aadhaarStatus: 'Unknown', aadhaarNumber: '',
        natureOfWork: 'Salaried',
        employmentType: 'Private', businessName: '', itrFiled: 'ITR-1',
        stakeholders: []
      },
      bankDetails: { bankName: '', accountNo: '', ifsc: '' },
      remarks: ''
    });
    setError(null);
    setIsDataLinked(false);
  };

  const addItStakeholder = () => {
    const defaultDesig = formData.itProfile?.category === 'Firm' ? 'Partner' :
                         formData.itProfile?.category === 'HUF' ? 'Karta' :
                         formData.itProfile?.category === 'Company' ? 'Director' : 'Member';
    setFormData(prev => ({
      ...prev,
      itProfile: {
        ...prev.itProfile!,
        stakeholders: [...(prev.itProfile?.stakeholders || []), createItStakeholder(defaultDesig)]
      }
    }));
  };

  const removeItStakeholder = (id: string) => {
    setFormData(prev => ({
      ...prev,
      itProfile: {
        ...prev.itProfile!,
        stakeholders: (prev.itProfile?.stakeholders || []).filter(s => s.id !== id)
      }
    }));
  };

  const handleItStakeholderChange = (idx: number, field: keyof Stakeholder, value: string) => {
    setFormData(prev => {
      const list = [...(prev.itProfile?.stakeholders || [])];
      if (list[idx]) {
        list[idx] = { ...list[idx], [field]: value };
      }
      return {
        ...prev,
        itProfile: {
          ...prev.itProfile!,
          stakeholders: list
        }
      };
    });
  };

  const handlePanChange = (val: string) => {
    const pan = val.trim().toUpperCase().slice(0, 10);
    setFormData(prev => ({
      ...prev,
      pan,
      itProfile: {
        ...prev.itProfile!,
        pan,
        username: pan,
        category: pan.length >= 4 && !initialData ? inferItCategoryFromPan(pan) : prev.itProfile?.category || 'Individual',
      }
    }));

    if (!initialData && pan.length === 10) {
      const match = existingClients.find(c => 
        (c.gstProfile?.pan === pan || c.gstProfile?.gstin?.substring(2, 12) === pan || c.itProfile?.pan === pan)
      );

      if (match) {
        const fetchedDob = match.dob || match.itProfile?.dob || match.gstProfile?.dob || '';
        const itCategory = match.itProfile?.category || (
          match.gstProfile?.constitution === 'Proprietorship' ? 'Individual' :
          match.gstProfile?.constitution === 'Partnership' ? 'Firm' :
          match.gstProfile?.constitution === 'Company' ? 'Company' :
          match.gstProfile?.constitution === 'HUF' ? 'HUF' :
          match.gstProfile?.constitution === 'Trust' ? 'Trust' : 'Individual'
        );

        const linkedStakeholders = match.itProfile?.stakeholders && match.itProfile.stakeholders.length > 0
          ? match.itProfile.stakeholders
          : match.gstProfile?.stakeholders || [];

        setFormData(prev => ({
          ...prev,
          id: match.id,
          legalName: match.legalName || prev.legalName || match.tradeName,
          tradeName: match.tradeName || prev.tradeName || match.legalName,
          mobile: match.mobile || prev.mobile,
          email: match.email || prev.email,
          address: match.address || prev.address,
          dob: fetchedDob || prev.dob,
          status: match.status || prev.status,
          bankDetails: match.bankDetails || prev.bankDetails,
          remarks: match.remarks || prev.remarks,
          gstProfile: match.gstProfile || prev.gstProfile,
          itProfile: {
            ...prev.itProfile,
            ...(match.itProfile || {}),
            pan,
            username: match.itProfile?.username || pan,
            category: itCategory,
            dob: fetchedDob || match.itProfile?.dob || prev.itProfile?.dob || '',
            businessName: match.tradeName || match.legalName || prev.itProfile?.businessName || '',
            stakeholders: linkedStakeholders
          }
        }));
        setIsDataLinked(true);
        toast.info("Auto-linked matching client records from Vault without overwriting!");
      } else {
        setIsDataLinked(false);
      }
    }
  };

  const mapWorkToOption = (rawWork: string): NatureOfWork | '' => {
    const clean = String(rawWork || '').trim();
    if (!clean) return '';
    if (clean === 'Business' || clean === 'Profession' || clean === 'Business/Profession') return 'Business/Profession';
    if (clean === 'Capital Gain' || clean === 'Capital Gains') return 'Capital Gains';
    if (clean === 'Salaried' || clean === 'House Property' || clean === 'Other Sources') return clean as NatureOfWork;
    return '';
  };

  const handleItrFormChange = (nextItr: string) => {
    setFormData(prev => {
      const cat = prev.itProfile?.category || 'Individual';
      const inferred = nextItr && nextItr !== 'N/A'
        ? inferNatureAndEmploymentFromItr(nextItr, '', cat)
        : null;
      return {
        ...prev,
        itProfile: {
          ...prev.itProfile!,
          itrFiled: nextItr as any,
          natureOfWork: (inferred?.natureOfWork as NatureOfWork) || prev.itProfile?.natureOfWork || 'Salaried',
          employmentType: (inferred?.employmentType as any) || prev.itProfile?.employmentType || 'Private',
        },
      };
    });
  };

  const handleApplyAutoFetch = ({ parsed, itrPdfDataUrl, itrPdfFileName }: ItAutoFetchApplyPayload) => {
    const fetchedPan = (parsed.pan || '').trim().toUpperCase();
    const rawItrForm = String(parsed.itrForm || parsed.filedReturns?.[0]?.itrForm || '').trim().toUpperCase();
    const validItr = ['ITR-1', 'ITR-2', 'ITR-3', 'ITR-4', 'ITR-5', 'ITR-6', 'ITR-7'].includes(rawItrForm)
      ? (rawItrForm as any)
      : undefined;
    const mappedWork = mapWorkToOption(String(parsed.natureOfWork || ''));
    const nextAadhaarStatus =
      parsed.aadhaarStatus ||
      (parsed.aadhaarLinked === true ? 'Linked' : parsed.aadhaarLinked === false ? 'Not Linked' : undefined);

    setFormData(prev => {
      const effectiveForm = validItr || prev.itProfile?.itrFiled || 'ITR-1';
      const effectiveCategory = parsed.category || prev.itProfile?.category || 'Individual';
      const inferredWork = inferNatureAndEmploymentFromItr(
        effectiveForm === 'N/A' ? '' : effectiveForm,
        '',
        effectiveCategory
      );
      return {
        ...prev,
        pan: fetchedPan || prev.pan,
        legalName: parsed.legalName || prev.legalName,
        tradeName: prev.tradeName || parsed.tradeName || parsed.legalName || '',
        mobile: parsed.mobile || prev.mobile,
        email: parsed.email || prev.email,
        address: parsed.address || prev.address,
        dob: parsed.dob || prev.dob,
        bankDetails:
          parsed.bankDetails?.accountNo || parsed.bankDetails?.bankName || parsed.bankDetails?.ifsc
            ? {
                bankName: parsed.bankDetails.bankName || prev.bankDetails?.bankName || '',
                accountNo: parsed.bankDetails.accountNo || prev.bankDetails?.accountNo || '',
                ifsc: parsed.bankDetails.ifsc || prev.bankDetails?.ifsc || '',
              }
            : prev.bankDetails,
        itProfile: {
          ...prev.itProfile!,
          pan: fetchedPan || prev.itProfile?.pan || '',
          username: prev.itProfile?.username || fetchedPan || '',
          category: effectiveCategory,
          fatherName: parsed.fatherName || prev.itProfile?.fatherName || '',
          dob: parsed.dob || prev.itProfile?.dob || '',
          aadhaarLinked:
            typeof parsed.aadhaarLinked === 'boolean' ? parsed.aadhaarLinked : prev.itProfile?.aadhaarLinked,
          aadhaarStatus: (nextAadhaarStatus as any) || prev.itProfile?.aadhaarStatus || 'Unknown',
          aadhaarNumber: parsed.aadhaarNumber || prev.itProfile?.aadhaarNumber || '',
          itrFiled: effectiveForm,
          natureOfWork: (mappedWork || inferredWork.natureOfWork || prev.itProfile?.natureOfWork || 'Salaried') as any,
          employmentType: ((parsed as any).employmentType || inferredWork.employmentType || prev.itProfile?.employmentType || 'Private') as any,
          businessName: parsed.tradeName || prev.itProfile?.businessName || parsed.legalName || '',
        },
      };
    });

    if (
      (parsed.assessmentYear && (itrPdfDataUrl || parsed.acknowledgementNo || parsed.filingDate)) ||
      (parsed.filedReturns && parsed.filedReturns.length > 0)
    ) {
      setPendingFetchedReturn({
        ay: parsed.assessmentYear || parsed.filedReturns?.[0]?.assessmentYear || '',
        filingDate: parsed.filingDate || parsed.filedReturns?.[0]?.filingDate,
        ackNo: parsed.acknowledgementNo || parsed.filedReturns?.[0]?.acknowledgementNo,
        itrForm: parsed.itrForm || parsed.filedReturns?.[0]?.itrForm,
        refundStatus: parsed.refundStatus || parsed.filedReturns?.[0]?.refundStatus,
        itrFile: itrPdfDataUrl,
        itrFileName: itrPdfFileName,
        multiAyRows: parsed.filedReturns,
      });
    }

    setIsDataLinked(true);
    setShowAutoFetchPanel(false);
    toast.success('Auto-filled Income Tax client profile! Review & click Save.');
  };

  const handleSave = () => {
    setError(null);
    const profile = formData.itProfile!;

    const panRegex = /[A-Z]{5}[0-9]{4}[A-Z]{1}/;
    if (!formData.legalName) return setError("Principal Legal Name is required.");
    if (!panRegex.test(profile.pan)) return setError("Invalid PAN format (e.g. ABCDE1234F).");
    if (formData.mobile && !/^\d{10}$/.test(formData.mobile)) return setError("Mobile must be 10 digits.");

    if (!initialData && existingClients.some(c => c.itProfile?.pan === profile.pan)) {
      return setError(`PAN ${profile.pan} is already archived in IT records.`);
    }
    if (initialData && existingClients.some(c => c.itProfile?.pan === profile.pan && c.id !== formData.id)) {
      return setError(`PAN ${profile.pan} is already archived in IT records.`);
    }

    const payload = { ...formData };
    if (formData.itProfile?.dob) {
      payload.dob = formData.itProfile.dob;
    } else if (formData.dob) {
      payload.dob = formData.dob;
      if (payload.itProfile) payload.itProfile.dob = formData.dob;
    }
    if (formData.itProfile?.stakeholders && payload.itProfile) {
      payload.itProfile.stakeholders = formData.itProfile.stakeholders;
    }

    saveMutation.mutate(payload);
  };

  if (!isOpen) return null;

  const modalContent = (
    <div 
      className="fixed inset-0 z-[999999] flex items-center justify-center bg-slate-950/80 backdrop-blur-md p-2 sm:p-4 md:p-6 overflow-hidden animate-in fade-in duration-200"
      onClick={onClose}
    >
      <div 
        onClick={e => e.stopPropagation()}
        className="w-full max-w-4xl bg-white dark:bg-slate-900 rounded-2xl sm:rounded-3xl shadow-2xl flex flex-col max-h-[90vh] sm:max-h-[88vh] overflow-hidden border border-slate-200 dark:border-slate-800 transition-all font-sans"
      >
        
        {/* Header */}
        <header className="px-4 sm:px-6 md:px-8 py-3.5 sm:py-4 bg-slate-900 dark:bg-slate-950 text-white flex items-center justify-between shrink-0 border-b border-slate-800 relative overflow-hidden">
          <div className="absolute top-0 right-0 w-72 h-72 bg-indigo-500/10 rounded-full blur-3xl pointer-events-none" />
          <div className="flex items-center gap-3 md:gap-4 relative z-10 min-w-0">
             <div className="h-10 w-10 md:h-11 md:w-11 rounded-2xl bg-indigo-600 flex items-center justify-center text-white font-black text-sm shadow-md shadow-indigo-600/30 shrink-0">
                IT
             </div>
             <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <h2 className="text-sm sm:text-base md:text-lg font-bold tracking-tight text-white truncate">
                    {initialData ? 'Edit Income Tax Profile' : 'Add New Income Tax Client'}
                  </h2>
                  {initialData && (
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className={`px-2 py-0.5 rounded-full text-[9px] font-bold uppercase tracking-wider ${
                        formData.status === 'Active' 
                          ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30' 
                          : formData.status === 'Litigation'
                          ? 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
                          : 'bg-slate-700/60 text-slate-300 border border-slate-600'
                      }`}>
                        {formData.status || 'Active'}
                      </span>
                      <span className="px-2 py-0.5 rounded-full bg-slate-800 text-slate-300 border border-slate-700 text-[9px] font-bold uppercase tracking-wider">
                        {formData.itProfile?.category || 'Individual'}
                      </span>
                    </div>
                  )}
                </div>
                <p className="text-[10px] font-medium text-indigo-300/90 tracking-wide mt-0.5 truncate">
                  {isDataLinked ? '✨ Auto-Linked from Vault Record' : (initialData ? 'Update assessee profile details & credentials below' : 'Income Tax Vault Registration')}
                </p>
             </div>
          </div>
          <button 
            type="button"
            onClick={onClose} 
            className="h-8 w-8 rounded-lg bg-white/10 hover:bg-white/20 text-slate-300 hover:text-white flex items-center justify-center transition-all cursor-pointer relative z-10 shrink-0 ml-2 active:scale-95 shadow-2xs"
            title="Close modal (Esc)"
          >
            <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </header>

        {/* Step Tabs */}
        <div className="bg-slate-50 dark:bg-slate-850 border-b border-slate-200 dark:border-slate-800 px-4 sm:px-6 md:px-8 py-2 flex items-center gap-2 overflow-x-auto no-scrollbar shrink-0">
          {IT_FORM_TABS.map(tab => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTabStep(tab.id)}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all flex items-center gap-2 whitespace-nowrap cursor-pointer ${
                activeTabStep === tab.id
                  ? 'bg-white dark:bg-slate-800 text-indigo-600 dark:text-indigo-400 shadow-xs border border-slate-200 dark:border-slate-700 ring-2 ring-indigo-500/10'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800/60'
              }`}
            >
              <span>{tab.icon}</span>
              <span className="hidden sm:inline">{tab.name}</span>
              <span className="sm:hidden">{tab.short}</span>
            </button>
          ))}
        </div>

        {/* Form Body - Scrollable with min-h-0 so it fits on screen */}
        <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar p-4 sm:p-6 space-y-4 sm:space-y-5">
          {error && (
            <div className="p-3 sm:p-3.5 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900/50 rounded-xl text-xs font-bold text-rose-600 dark:text-rose-400 text-center animate-in fade-in">
              ⚠️ {error}
            </div>
          )}

          {/* STEP 1: PAN & CREDENTIALS */}
          {activeTabStep === 1 && (
            <div className="space-y-4 animate-in fade-in duration-200">
              <div className="flex flex-wrap items-center justify-between gap-2 bg-indigo-50/70 dark:bg-indigo-950/30 border border-indigo-200/80 dark:border-indigo-800/60 px-3.5 py-2.5 rounded-2xl">
                <div className="text-[11px] font-semibold text-indigo-900 dark:text-indigo-200">
                  ⚡ Fetch taxpayer Profile directly from <strong>IT e-Portal</strong>, or import via <strong>ITR-V PDF / JSON / Gmail</strong>.
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      const cleanPanNow = (formData.itProfile?.pan || '').trim().toUpperCase();
                      setAutoFetchMode('portal');
                      setShowAutoFetchPanel(true);
                      if (cleanPanNow.length === 10) {
                        setProfileFetchTriggerKey(k => k + 1);
                      } else {
                        toast.info('Enter 10-digit PAN below (or click "Sync Open Tab (Profile)" if already logged in).');
                      }
                    }}
                    className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer shadow-xs shrink-0 flex items-center gap-1.5"
                    title="Auto-login to Income Tax e-Portal & fetch Profile details (Name, DOB, Father Name, Mobile, Email, Address & Bank)"
                  >
                    <span>👤</span>
                    <span>Fetch Profile (IT Portal)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAutoFetchMode('file');
                      setShowAutoFetchPanel(prev => !prev);
                    }}
                    className="px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold cursor-pointer shadow-xs shrink-0"
                  >
                    {showAutoFetchPanel ? 'Hide Fetch Panel' : '⚡ Import PDF / Gmail'}
                  </button>
                </div>
              </div>

              {showAutoFetchPanel && (
                <ITAutoFetchPanel
                  pan={formData.itProfile?.pan}
                  dob={formData.itProfile?.dob || formData.dob}
                  username={formData.itProfile?.username}
                  password={formData.itProfile?.password}
                  clients={existingClients}
                  defaultMode={autoFetchMode}
                  autoStartProfileFetchKey={profileFetchTriggerKey}
                  onApply={handleApplyAutoFetch}
                  onClose={() => setShowAutoFetchPanel(false)}
                />
              )}

              <div className="bg-slate-50 dark:bg-slate-800/40 p-4 sm:p-5 rounded-2xl border border-slate-200/80 dark:border-slate-800 space-y-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400 flex items-center gap-1.5">
                    <span>🔑</span>
                    <span>Taxpayer Identity & Credentials</span>
                  </h3>
                </div>
                
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3.5">
                  <div className="flex flex-col justify-end space-y-1">
                    <label className="text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400 tracking-wider">PAN Identity *</label>
                    <input 
                      className="w-full h-10 bg-indigo-50/60 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-800/60 px-3.5 py-2 rounded-xl font-mono font-bold uppercase tracking-wider text-indigo-700 dark:text-indigo-300 text-xs outline-none focus:ring-2 focus:ring-indigo-500/20" 
                      value={formData.itProfile?.pan || ''} 
                      onChange={e => handlePanChange(e.target.value)} 
                      placeholder="ABCDE1234F" 
                      maxLength={10}
                    />
                  </div>

                  <div className="flex flex-col justify-end space-y-1">
                    <label className="text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400 tracking-wider">e-Filing Password</label>
                    <div className="relative">
                      <input 
                        type={showPassword ? "text" : "password"} 
                        className="w-full h-10 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3.5 py-2 rounded-xl font-bold text-xs text-slate-900 dark:text-white outline-none focus:border-indigo-600 pr-10" 
                        value={formData.itProfile?.password || ''} 
                        onChange={e => setFormData({...formData, itProfile: {...formData.itProfile!, password: e.target.value}})} 
                        placeholder="••••••••" 
                      />
                      <button 
                        type="button" 
                        onClick={() => setShowPassword(!showPassword)} 
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-400 text-xs p-1 cursor-pointer"
                        title={showPassword ? 'Hide password' : 'Show password'}
                      >
                        {showPassword ? '🙈' : '👁️'}
                      </button>
                    </div>
                  </div>

                  <div className="flex flex-col justify-end space-y-1">
                    <label className="text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400 tracking-wider">Assessee Category</label>
                    <select 
                      className="w-full h-10 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 py-2 rounded-xl font-bold text-xs text-slate-900 dark:text-white outline-none focus:border-indigo-600" 
                      value={formData.itProfile?.category || 'Individual'} 
                      onChange={e => setFormData({...formData, itProfile: {...formData.itProfile!, category: e.target.value}})}
                    >
                      <option value="Individual">Individual</option>
                      <option value="HUF">HUF (Hindu Undivided Family)</option>
                      <option value="Firm">Partnership Firm / LLP</option>
                      <option value="Company">Company</option>
                      <option value="Trust">Trust / Association</option>
                    </select>
                  </div>
                </div>
              </div>

              <div className="bg-slate-50 dark:bg-slate-800/40 p-4 sm:p-5 rounded-2xl border border-slate-200/80 dark:border-slate-800 space-y-3.5">
                <h3 className="text-xs font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400 flex items-center gap-1.5">
                  <span>👤</span>
                  <span>Legal Entity Names & Particulars</span>
                </h3>

                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3.5">
                  <div className="flex flex-col justify-end space-y-1">
                    <label className="text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400 tracking-wider truncate" title="Legal Name (As per PAN)">Legal Name (PAN) *</label>
                    <input 
                      className="w-full h-10 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 py-2 rounded-xl font-bold text-xs text-slate-900 dark:text-white outline-none focus:border-indigo-600" 
                      value={formData.legalName || ''} 
                      onChange={e => setFormData({...formData, legalName: e.target.value})} 
                      placeholder="Name as printed on PAN" 
                    />
                  </div>

                  <div className="flex flex-col justify-end space-y-1">
                    <label className="text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400 tracking-wider truncate" title="Trade Name / Alias">Trade Name / Alias</label>
                    <input 
                      className="w-full h-10 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 py-2 rounded-xl font-bold text-xs text-slate-900 dark:text-white outline-none focus:border-indigo-600" 
                      value={formData.tradeName || ''} 
                      onChange={e => setFormData({...formData, tradeName: e.target.value})} 
                      placeholder="Business / Trading Name" 
                    />
                  </div>

                  <div className="flex flex-col justify-end space-y-1">
                    <label className="text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400 tracking-wider truncate" title="Date of Birth / Incorporation Date">DOB / Inc. Date</label>
                    <input 
                      type="date" 
                      className="w-full h-10 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 py-2 rounded-xl font-bold text-xs text-slate-900 dark:text-white outline-none uppercase focus:border-indigo-600" 
                      value={formData.itProfile?.dob || formData.dob || ''} 
                      onChange={e => {
                        const val = e.target.value;
                        setFormData(prev => ({
                          ...prev,
                          dob: val,
                          itProfile: {
                            ...prev.itProfile!,
                            dob: val
                          }
                        }));
                      }} 
                    />
                  </div>

                  <div className="flex flex-col justify-end space-y-1">
                    <label className="text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400 tracking-wider">Client Status</label>
                    <select 
                      className="w-full h-10 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 py-2 rounded-xl font-bold text-xs text-slate-900 dark:text-white outline-none focus:border-indigo-600" 
                      value={formData.status} 
                      onChange={e => setFormData({...formData, status: e.target.value as ClientStatus})}
                    >
                      <option value="Active">Active Client</option>
                      <option value="Litigation">Under Litigation</option>
                      <option value="Inactive">Inactive</option>
                    </select>
                  </div>
                </div>

                {/* Quick Snapshot of Father Name, Aadhaar Link, ITR Form, Income & Refund Bank right on Step 1 */}
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3 pt-2 border-t border-slate-200/70 dark:border-slate-700/70">
                  <div className="flex flex-col justify-end space-y-1">
                    <label className="text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400 tracking-wider">Father&apos;s Name</label>
                    <input
                      className="w-full h-9 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 py-1.5 rounded-xl font-bold text-xs text-slate-900 dark:text-white outline-none focus:border-indigo-600"
                      value={formData.itProfile?.fatherName || ''}
                      onChange={e => setFormData({ ...formData, itProfile: { ...formData.itProfile!, fatherName: e.target.value } })}
                      placeholder="Father's Full Name"
                    />
                  </div>
                  <div className="flex flex-col justify-end space-y-1">
                    <label className="text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400 tracking-wider">Aadhaar-PAN Link</label>
                    <select
                      className="w-full h-9 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 rounded-xl font-bold text-xs text-slate-900 dark:text-white outline-none focus:border-indigo-600"
                      value={
                        formData.itProfile?.aadhaarStatus ||
                        (formData.itProfile?.aadhaarLinked === true
                          ? 'Linked'
                          : formData.itProfile?.aadhaarLinked === false
                            ? 'Not Linked'
                            : 'Unknown')
                      }
                      onChange={e => {
                        const val = e.target.value as 'Linked' | 'Not Linked' | 'Pending' | 'Unknown';
                        setFormData({
                          ...formData,
                          itProfile: {
                            ...formData.itProfile!,
                            aadhaarStatus: val,
                            aadhaarLinked: val === 'Linked' ? true : val === 'Not Linked' ? false : undefined,
                          },
                        });
                      }}
                    >
                      <option value="Linked">✓ Linked with Aadhaar</option>
                      <option value="Not Linked">✕ Not Linked</option>
                      <option value="Pending">⏳ Pending Verification</option>
                      <option value="Unknown">Not Checked</option>
                    </select>
                  </div>
                  <div className="flex flex-col justify-end space-y-1">
                    <label className="text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400 tracking-wider">ITR Form Type</label>
                    <select
                      className="w-full h-9 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 rounded-xl font-bold text-xs text-slate-900 dark:text-white outline-none focus:border-indigo-600"
                      value={formData.itProfile?.itrFiled || 'ITR-1'}
                      onChange={e => handleItrFormChange(e.target.value)}
                    >
                      <option value="ITR-1">ITR-1 (Sahaj)</option>
                      <option value="ITR-2">ITR-2</option>
                      <option value="ITR-3">ITR-3</option>
                      <option value="ITR-4">ITR-4 (Sugam)</option>
                      <option value="ITR-5">ITR-5</option>
                      <option value="ITR-6">ITR-6</option>
                      <option value="ITR-7">ITR-7</option>
                      <option value="N/A">Not Applicable</option>
                    </select>
                  </div>
                  <div className="flex flex-col justify-end space-y-1">
                    <label className="text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400 tracking-wider">Nature of Income</label>
                    <select
                      className="w-full h-9 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 rounded-xl font-bold text-xs text-slate-900 dark:text-white outline-none focus:border-indigo-600"
                      value={formData.itProfile?.natureOfWork || 'Salaried'}
                      onChange={e => setFormData({ ...formData, itProfile: { ...formData.itProfile!, natureOfWork: e.target.value as NatureOfWork } })}
                    >
                      <option value="Salaried">Salaried Employee</option>
                      <option value="Business/Profession">Business / Profession</option>
                      <option value="Capital Gains">Capital Gains</option>
                      <option value="House Property">House Property</option>
                      <option value="Other Sources">Other Sources</option>
                    </select>
                  </div>
                  <div className="flex flex-col justify-end space-y-1">
                    <label className="text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400 tracking-wider">Employment Sector</label>
                    <select
                      className="w-full h-9 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 rounded-xl font-bold text-xs text-slate-900 dark:text-white outline-none focus:border-indigo-600"
                      value={formData.itProfile?.employmentType || 'Private'}
                      onChange={e => setFormData({ ...formData, itProfile: { ...formData.itProfile!, employmentType: e.target.value as any } })}
                    >
                      <option value="Private">Private Enterprise</option>
                      <option value="Govt">Government Sector</option>
                      <option value="PSU">Public Sector Unit (PSU)</option>
                      <option value="Pensioner">Pensioner</option>
                      <option value="N/A">Not Applicable</option>
                    </select>
                  </div>
                  <div className="flex flex-col justify-end space-y-1">
                    <label className="text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400 tracking-wider">Primary Refund Bank</label>
                    <button
                      type="button"
                      onClick={() => setActiveTabStep(3)}
                      className="w-full h-9 px-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-left text-[11px] font-semibold text-slate-700 dark:text-slate-200 truncate hover:border-indigo-500 cursor-pointer"
                      title={
                        [formData.bankDetails?.bankName, formData.bankDetails?.accountNo, formData.bankDetails?.ifsc]
                          .filter(Boolean)
                          .join(' • ') || 'Click to edit Bank Details (Step 3)'
                      }
                    >
                      {formData.bankDetails?.bankName || formData.bankDetails?.accountNo || formData.bankDetails?.ifsc
                        ? [formData.bankDetails?.bankName, formData.bankDetails?.accountNo, formData.bankDetails?.ifsc]
                            .filter(Boolean)
                            .join(' • ')
                        : 'Click for Step 3 Bank →'}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* STEP 2: PERSONAL & EMPLOYMENT */}
          {activeTabStep === 2 && (
            <div className="space-y-4 animate-in fade-in duration-200">
              <div className="bg-slate-50 dark:bg-slate-800/40 p-4 sm:p-5 rounded-2xl border border-slate-200/80 dark:border-slate-800 space-y-3.5">
                <h3 className="text-xs font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400 flex items-center gap-1.5">
                  <span>👤</span>
                  <span>Individual Particulars</span>
                </h3>
                
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3.5">
                  <div className="flex flex-col justify-end space-y-1">
                    <label className="text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400 tracking-wider">Father's Name</label>
                    <input 
                      className="w-full h-10 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 py-2 rounded-xl font-bold text-xs text-slate-900 dark:text-white outline-none focus:border-indigo-600" 
                      value={formData.itProfile?.fatherName || ''} 
                      onChange={e => setFormData({...formData, itProfile: {...formData.itProfile!, fatherName: e.target.value}})} 
                      placeholder="Father's Full Name" 
                    />
                  </div>

                  <div className="flex flex-col justify-end space-y-1">
                    <label className="text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400 tracking-wider">DOB / Incorporation Date</label>
                    <input 
                      type="date" 
                      className="w-full h-10 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 py-2 rounded-xl font-bold text-xs text-slate-900 dark:text-white outline-none uppercase" 
                      value={formData.itProfile?.dob || formData.dob || ''} 
                      onChange={e => {
                        const val = e.target.value;
                        setFormData(prev => ({
                          ...prev,
                          dob: val,
                          itProfile: {
                            ...prev.itProfile!,
                            dob: val
                          }
                        }));
                      }} 
                    />
                  </div>

                  <div className="flex flex-col justify-end space-y-1">
                    <label className="text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400 tracking-wider">Mobile Number</label>
                    <input 
                      className="w-full h-10 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 py-2 rounded-xl font-mono font-bold text-xs text-slate-900 dark:text-white outline-none focus:border-indigo-600" 
                      value={formData.mobile || ''} 
                      onChange={e => setFormData({...formData, mobile: e.target.value.replace(/\D/g, '').slice(0, 10)})} 
                      placeholder="10-digit Mobile" 
                    />
                  </div>

                  <div className="flex flex-col justify-end space-y-1">
                    <label className="text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400 tracking-wider">Email Address</label>
                    <input 
                      type="email" 
                      className="w-full h-10 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 py-2 rounded-xl font-bold text-xs text-slate-900 dark:text-white outline-none focus:border-indigo-600" 
                      value={formData.email || ''} 
                      onChange={e => setFormData({...formData, email: e.target.value})} 
                      placeholder="email@example.com" 
                    />
                  </div>

                  <div className="flex flex-col justify-end space-y-1 sm:col-span-2">
                    <label className="text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400 tracking-wider">Communication Address</label>
                    <input 
                      className="w-full h-10 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 py-2 rounded-xl font-bold text-xs text-slate-900 dark:text-white outline-none focus:border-indigo-600" 
                      value={formData.address || ''} 
                      onChange={e => setFormData({...formData, address: e.target.value})} 
                      placeholder="Full Address" 
                    />
                  </div>
                </div>
              </div>

              {/* Partner / Director / Member Stakeholders for Non-Individual entities */}
              {formData.itProfile?.category !== 'Individual' && (
                <div className="bg-slate-50 dark:bg-slate-800/40 p-4 sm:p-5 rounded-2xl border border-slate-200/80 dark:border-slate-800 space-y-3.5">
                  <div className="flex items-center justify-between">
                    <div>
                      <h3 className="text-xs font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400 flex items-center gap-1.5">
                        <span>👥</span>
                        <span>
                          {formData.itProfile?.category === 'Firm' ? 'Partners & Designated Partners (with DOB)' :
                           formData.itProfile?.category === 'HUF' ? 'HUF Karta & Members (with DOB)' :
                           formData.itProfile?.category === 'Company' ? 'Directors & Managing Persons (with DOB)' :
                           'Key Persons / Members (with DOB)'}
                        </span>
                      </h3>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                        Record each partner or member's personal Date of Birth to enable direct WhatsApp birthday greetings.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={addItStakeholder}
                      className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-semibold flex items-center gap-1 shadow-xs cursor-pointer active:scale-95"
                    >
                      <span>+ Add {formData.itProfile?.category === 'Firm' ? 'Partner' : formData.itProfile?.category === 'HUF' ? 'Member' : 'Director'}</span>
                    </button>
                  </div>

                  {(!formData.itProfile?.stakeholders || formData.itProfile.stakeholders.length === 0) ? (
                    <div className="p-4 rounded-xl border border-dashed border-slate-300 dark:border-slate-700 text-center space-y-2">
                      <p className="text-xs text-slate-400">
                        No individual {formData.itProfile?.category === 'Firm' ? 'partners' : formData.itProfile?.category === 'HUF' ? 'members' : 'directors'} added yet.
                      </p>
                      <button
                        type="button"
                        onClick={addItStakeholder}
                        className="text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
                      >
                        + Add first {formData.itProfile?.category === 'Firm' ? 'Partner' : formData.itProfile?.category === 'HUF' ? 'Member' : 'Director'}
                      </button>
                    </div>
                  ) : (
                    formData.itProfile.stakeholders.map((s, idx) => (
                      <div key={s.id || idx} className="bg-white dark:bg-slate-850 p-3.5 rounded-xl border border-slate-200 dark:border-slate-700 space-y-3">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-bold text-slate-700 dark:text-slate-200">
                            {s.designation || 'Member'} #{idx + 1}
                          </span>
                          <button
                            type="button"
                            onClick={() => removeItStakeholder(s.id)}
                            className="text-rose-500 hover:text-rose-600 text-xs font-semibold cursor-pointer"
                          >
                            Remove
                          </button>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-5 gap-3">
                          <div className="space-y-1">
                            <label className="text-[10px] font-bold uppercase text-slate-400">Full Name *</label>
                            <input
                              className="w-full h-9 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 px-2.5 rounded-lg text-xs font-medium"
                              value={s.name || ''}
                              onChange={e => handleItStakeholderChange(idx, 'name', e.target.value)}
                              placeholder="Partner / Member Name"
                            />
                          </div>
                          <div className="space-y-1">
                            <label className="text-[10px] font-bold uppercase text-slate-400">Designation</label>
                            <input
                              className="w-full h-9 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 px-2.5 rounded-lg text-xs font-medium"
                              value={s.designation || ''}
                              onChange={e => handleItStakeholderChange(idx, 'designation', e.target.value)}
                              placeholder="e.g. Partner, Director, Karta"
                            />
                          </div>
                          <div className="space-y-1">
                            <label className="text-[10px] font-bold uppercase text-slate-400">Mobile Number</label>
                            <input
                              type="tel"
                              className="w-full h-9 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 px-2.5 rounded-lg text-xs font-mono font-medium"
                              value={s.mobile || ''}
                              onChange={e => handleItStakeholderChange(idx, 'mobile', e.target.value.replace(/\D/g, '').slice(0, 10))}
                              placeholder="10-digit Mobile"
                              maxLength={10}
                            />
                          </div>
                          <div className="space-y-1">
                            <label className="text-[10px] font-bold uppercase text-slate-400">PAN Number</label>
                            <input
                              className="w-full h-9 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 px-2.5 rounded-lg text-xs font-mono font-bold uppercase"
                              value={s.pan || ''}
                              onChange={e => handleItStakeholderChange(idx, 'pan', e.target.value.toUpperCase().slice(0, 10))}
                              placeholder="ABCDE1234F"
                              maxLength={10}
                            />
                          </div>
                          <div className="space-y-1">
                            <label className="text-[10px] font-bold uppercase text-slate-400">Date of Birth (DOB) 🎂</label>
                            <input
                              type="date"
                              className="w-full h-9 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 px-2.5 rounded-lg text-xs font-medium"
                              value={s.dob || ''}
                              onChange={e => handleItStakeholderChange(idx, 'dob', e.target.value)}
                            />
                          </div>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              )}

              <div className="bg-slate-50 dark:bg-slate-800/40 p-4 sm:p-5 rounded-2xl border border-slate-200/80 dark:border-slate-800 space-y-3.5">
                <h3 className="text-xs font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400 flex items-center gap-1.5">
                  <span>💼</span>
                  <span>Nature of Income & Employment</span>
                </h3>

                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3.5">
                  <div className="flex flex-col justify-end space-y-1">
                    <label className="text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400 tracking-wider">Primary Income Source</label>
                    <select 
                      className="w-full h-10 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 py-2 rounded-xl font-bold text-xs text-slate-900 dark:text-white outline-none focus:border-indigo-600" 
                      value={formData.itProfile?.natureOfWork || 'Salaried'} 
                      onChange={e => setFormData({...formData, itProfile: {...formData.itProfile!, natureOfWork: e.target.value as NatureOfWork}})}
                    >
                      <option value="Salaried">Salaried Employee</option>
                      <option value="Business/Profession">Business / Profession</option>
                      <option value="Capital Gains">Capital Gains</option>
                      <option value="House Property">House Property</option>
                      <option value="Other Sources">Other Sources</option>
                    </select>
                  </div>

                  <div className="flex flex-col justify-end space-y-1">
                    <label className="text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400 tracking-wider">Employment Sector</label>
                    <select 
                      className="w-full h-10 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 py-2 rounded-xl font-bold text-xs text-slate-900 dark:text-white outline-none focus:border-indigo-600" 
                      value={formData.itProfile?.employmentType || 'Private'} 
                      onChange={e => setFormData({...formData, itProfile: {...formData.itProfile!, employmentType: e.target.value}})}
                    >
                      <option value="Private">Private Enterprise</option>
                      <option value="Govt">Government Sector</option>
                      <option value="PSU">Public Sector Unit (PSU)</option>
                      <option value="Pensioner">Pensioner</option>
                      <option value="N/A">Not Applicable</option>
                    </select>
                  </div>

                  <div className="flex flex-col justify-end space-y-1">
                    <label className="text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400 tracking-wider">Business Name</label>
                    <input 
                      className="w-full h-10 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 py-2 rounded-xl font-bold text-xs text-slate-900 dark:text-white outline-none focus:border-indigo-600" 
                      value={formData.itProfile?.businessName || ''} 
                      onChange={e => setFormData({...formData, itProfile: {...formData.itProfile!, businessName: e.target.value}})} 
                      placeholder="Business Name" 
                    />
                  </div>

                  <div className="flex flex-col justify-end space-y-1">
                    <label className="text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400 tracking-wider">ITR Form Filed *</label>
                    <select 
                      className="w-full h-10 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 py-2 rounded-xl font-bold text-xs text-slate-900 dark:text-white outline-none focus:border-indigo-600" 
                      value={formData.itProfile?.itrFiled || 'ITR-1'} 
                      onChange={e => handleItrFormChange(e.target.value)}
                    >
                      <option value="ITR-1">ITR-1 (Sahaj)</option>
                      <option value="ITR-2">ITR-2</option>
                      <option value="ITR-3">ITR-3</option>
                      <option value="ITR-4">ITR-4 (Sugam)</option>
                      <option value="ITR-5">ITR-5</option>
                      <option value="ITR-6">ITR-6</option>
                      <option value="ITR-7">ITR-7</option>
                      <option value="N/A">Not Applicable</option>
                    </select>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* STEP 3: BANK & REMARKS */}
          {activeTabStep === 3 && (
            <div className="space-y-4 animate-in fade-in duration-200">
              <div className="bg-slate-50 dark:bg-slate-800/40 p-4 sm:p-5 rounded-2xl border border-slate-200/80 dark:border-slate-800 space-y-3">
                <h3 className="text-xs font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400 flex items-center gap-2">
                  <span>🏦</span> Bank Account for Income Tax Refunds
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <input 
                    className="bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 p-2.5 rounded-xl text-xs font-bold uppercase text-slate-900 dark:text-white w-full outline-none focus:border-indigo-600" 
                    value={formData.bankDetails?.bankName || ''} 
                    onChange={e => setFormData({...formData, bankDetails: {...formData.bankDetails!, bankName: e.target.value}})} 
                    placeholder="Bank Name" 
                  />
                  <input 
                    className="bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 p-2.5 rounded-xl text-xs font-mono font-bold tracking-wider text-slate-900 dark:text-white w-full outline-none focus:border-indigo-600" 
                    value={formData.bankDetails?.accountNo || ''} 
                    onChange={e => setFormData({...formData, bankDetails: {...formData.bankDetails!, accountNo: e.target.value}})} 
                    placeholder="Account Number" 
                  />
                  <input 
                    className="bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 p-2.5 rounded-xl text-xs font-mono font-bold tracking-wider uppercase text-slate-900 dark:text-white w-full outline-none focus:border-indigo-600" 
                    value={formData.bankDetails?.ifsc || ''} 
                    onChange={e => setFormData({...formData, bankDetails: {...formData.bankDetails!, ifsc: e.target.value.toUpperCase()}})} 
                    placeholder="IFSC Code" 
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400 tracking-wider">Income Tax Vault Remarks & History</label>
                <textarea 
                  className="w-full h-24 bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700 rounded-xl p-3 font-medium text-xs text-slate-900 dark:text-white outline-none focus:border-indigo-600 transition-all resize-none" 
                  value={formData.remarks || ''} 
                  onChange={e => setFormData({...formData, remarks: e.target.value})} 
                  placeholder="Record internal client history, previous assessment notes, or filing instructions..." 
                />
              </div>
            </div>
          )}

        </div>

        {/* Footer */}
        <footer className="px-4 sm:px-6 md:px-8 py-3 sm:py-3.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/80 flex items-center justify-between shrink-0 gap-3">
          <div className="flex items-center gap-2">
            {activeTabStep > 1 && (
              <button 
                type="button" 
                onClick={() => setActiveTabStep(prev => prev - 1)} 
                className="px-3.5 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 rounded-xl font-bold text-xs uppercase tracking-wider hover:bg-slate-100 dark:hover:bg-slate-700 transition-all cursor-pointer"
              >
                ← Back
              </button>
            )}
            <button 
              type="button" 
              onClick={onClose} 
              className="px-3 py-2 text-slate-500 dark:text-slate-400 font-bold text-xs uppercase tracking-wider hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
            >
              Cancel
            </button>
          </div>

          <div className="flex items-center gap-2">
            {formData.legalName?.trim() && (formData.itProfile?.pan?.length === 10) && activeTabStep < 3 && (
              <button
                type="button"
                onClick={handleSave}
                disabled={isSaving}
                className="bg-emerald-600 text-white font-bold uppercase tracking-wider text-xs px-4 py-2 rounded-xl shadow-xs hover:bg-emerald-500 transition-all disabled:opacity-50 cursor-pointer"
              >
                {isSaving ? 'Saving...' : 'Save Now'}
              </button>
            )}
            {activeTabStep < 3 ? (
              <button 
                type="button" 
                onClick={() => setActiveTabStep(prev => prev + 1)} 
                className="px-5 py-2 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl font-bold text-xs uppercase tracking-wider shadow-sm transition-all flex items-center gap-1.5 cursor-pointer active:scale-95"
              >
                <span>Next Step</span>
                <span>→</span>
              </button>
            ) : (
              <button 
                type="button" 
                onClick={handleSave} 
                disabled={isSaving} 
                className="bg-emerald-600 text-white font-bold uppercase tracking-wider text-xs px-6 py-2 rounded-xl shadow-md hover:bg-emerald-500 transition-all disabled:opacity-50 flex items-center gap-2 cursor-pointer active:scale-95"
              >
                <span>{isSaving ? 'Saving Record...' : 'Save IT Profile'}</span>
              </button>
            )}
          </div>
        </footer>

      </div>
    </div>
  );

  if (typeof document !== 'undefined') {
    return createPortal(modalContent, document.body);
  }

  return modalContent;
};

export default ITClientFormModal;
