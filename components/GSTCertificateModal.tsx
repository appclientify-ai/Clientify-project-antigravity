import React, { useRef, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Client, GSTProfile } from '../types';
import {
  archiveCertificateToGoogleVault,
  dataUrlToBlob,
  downloadCertificateFromDrive,
  getGoogleDriveAccessToken,
  sendCertificateEmailViaGmail,
} from '../services/googleWorkspace';
import { toast } from 'sonner';

interface GSTCertificateModalProps {
  isOpen: boolean;
  onClose: () => void;
  client: Client | null;
  onUpdateCertificate?: (certificateBase64: string, fileName: string, cloudMeta?: Partial<GSTProfile>) => void | Promise<void>;
}

export const GSTCertificateModal: React.FC<GSTCertificateModalProps> = ({
  isOpen,
  onClose,
  client,
  onUpdateCertificate,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [driveDataUrl, setDriveDataUrl] = useState<string>('');
  const [isLoadingDrivePdf, setIsLoadingDrivePdf] = useState(false);
  const [isSyncingCloud, setIsSyncingCloud] = useState(false);
  const [isSendingEmail, setIsSendingEmail] = useState(false);
  const [showEmailPrompt, setShowEmailPrompt] = useState(false);
  const [recipientEmail, setRecipientEmail] = useState('');

  // Close on ESC
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  useEffect(() => {
    if (!isOpen || !client) {
      setDriveDataUrl('');
      setShowEmailPrompt(false);
      return;
    }

    const defaultEmail = client.email || client.gstProfile?.stakeholders?.find(s => s.email)?.email || '';
    setRecipientEmail(defaultEmail);

    const gst = client.gstProfile;
    if (gst && !gst.gstCertificate && gst.gstCertificateDriveId) {
      setIsLoadingDrivePdf(true);
      downloadCertificateFromDrive(gst.gstCertificateDriveId)
        .then(url => setDriveDataUrl(url))
        .catch(() => {
          // User can retry manually or open the saved Drive link directly
        })
        .finally(() => setIsLoadingDrivePdf(false));
    }
  }, [isOpen, client]);

  if (!isOpen || !client || !client.gstProfile) return null;

  const gst = client.gstProfile;
  const gstin = gst.gstin || 'No GSTIN';
  const tradeName = client.tradeName || client.legalName || 'Client';
  const effectiveCertData = gst.gstCertificate || driveDataUrl;
  const hasCertificate = Boolean(effectiveCertData);
  const isPdf =
    hasCertificate &&
    (effectiveCertData.startsWith('data:application/pdf') || gst.gstCertificateName?.toLowerCase().endsWith('.pdf'));

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    if (file.size > 15 * 1024 * 1024) {
      toast.error('Certificate file size must be under 15MB');
      return;
    }

    const reader = new FileReader();
    reader.onload = async (event) => {
      const base64 = event.target?.result as string;
      if (!base64 || !onUpdateCertificate) return;

      let cloudMeta: Partial<GSTProfile> | undefined;
      if (getGoogleDriveAccessToken()) {
        setIsSyncingCloud(true);
        try {
          const archived = await archiveCertificateToGoogleVault({
            dataUrl: base64,
            fileName: file.name,
            gstin,
            clientName: tradeName,
          });
          cloudMeta = {
            ...(archived.driveId ? { gstCertificateDriveId: archived.driveId } : {}),
            ...(archived.driveUrl ? { gstCertificateDriveUrl: archived.driveUrl } : {}),
            ...(archived.gmailId ? { gstCertificateGmailId: archived.gmailId } : {}),
            ...(archived.gmailUrl ? { gstCertificateGmailUrl: archived.gmailUrl } : {}),
            ...(archived.gmailAccount ? { gstCertificateGmailAccount: archived.gmailAccount } : {}),
            ...(archived.savedAt ? { gstCertificateSavedAt: archived.savedAt } : {}),
          };
          if (archived.warnings.length > 0 && !archived.driveUrl && !archived.gmailUrl) {
            toast.warning(archived.warnings[0]);
          }
        } catch {
          // App vault save continues normally
        } finally {
          setIsSyncingCloud(false);
        }
      }

      await onUpdateCertificate(base64, file.name, cloudMeta);
      toast.success(`Attached official GST Certificate: ${file.name}`);
    };
    reader.readAsDataURL(file);
  };

  const handleSyncExistingToGoogle = async () => {
    const certData = await resolveCertificateDataUrl();
    if (!certData || !onUpdateCertificate) return;

    setIsSyncingCloud(true);
    try {
      const fileName = gst.gstCertificateName || `GST_Certificate_${gstin}.pdf`;
      const archived = await archiveCertificateToGoogleVault({
        dataUrl: certData,
        fileName,
        gstin,
        clientName: tradeName,
      });

      if (!archived.driveUrl && !archived.gmailUrl) {
        toast.warning(archived.warnings[0] || 'Connect Gmail in Settings > Gmail & Drive Vault first.');
        return;
      }

      await onUpdateCertificate(certData, fileName, {
        gstCertificateDriveId: archived.driveId,
        gstCertificateDriveUrl: archived.driveUrl,
        gstCertificateGmailId: archived.gmailId,
        gstCertificateGmailUrl: archived.gmailUrl,
        gstCertificateGmailAccount: archived.gmailAccount,
        gstCertificateSavedAt: archived.savedAt,
      });
      toast.success('Synced Certificate PDF to Gmail / Google Drive!');
    } catch (err: any) {
      toast.error(err?.message || 'Failed to sync certificate to Google.');
    } finally {
      setIsSyncingCloud(false);
    }
  };

  const resolveCertificateDataUrl = async (): Promise<string | null> => {
    if (effectiveCertData) return effectiveCertData;
    if (gst.gstCertificateDriveId) {
      setIsLoadingDrivePdf(true);
      try {
        const fetched = await downloadCertificateFromDrive(gst.gstCertificateDriveId);
        setDriveDataUrl(fetched);
        return fetched;
      } catch (err: any) {
        toast.error(err?.message || 'Unable to pull PDF from Google Drive link.');
        return null;
      } finally {
        setIsLoadingDrivePdf(false);
      }
    }
    return null;
  };

  const handleDownloadPDF = async () => {
    const dataUrl = await resolveCertificateDataUrl();
    if (!dataUrl) {
      toast.error('No GST Certificate uploaded yet.');
      return;
    }
    try {
      const blob = dataUrlToBlob(dataUrl);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = gst.gstCertificateName || `GST_Certificate_${gstin}.pdf`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      toast.success('Downloaded GST Certificate PDF');
    } catch {
      const link = document.createElement('a');
      link.href = dataUrl;
      link.download = gst.gstCertificateName || `GST_Certificate_${gstin}.pdf`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      toast.success('Downloaded GST Certificate PDF');
    }
  };

  const handleShareCertificate = async () => {
    const dataUrl = await resolveCertificateDataUrl();
    if (!dataUrl) {
      toast.error('Please upload the GST Certificate PDF first.');
      return;
    }

    const cleanPhone = (client.mobile || '').replace(/\D/g, '');
    const phoneParam = cleanPhone.length >= 10 ? (cleanPhone.length === 10 ? `91${cleanPhone}` : cleanPhone) : '';
    const driveLine = gst.gstCertificateDriveUrl ? `\nDrive Link: ${gst.gstCertificateDriveUrl}` : '';
    const shareMsg = `*FORM GST REG-06 REGISTRATION CERTIFICATE*\nEntity: ${tradeName}\nGSTIN: ${gstin}${driveLine}\n\n[GST Certificate PDF is downloaded/attached from Clientify Vault.]`;
    const whatsappUrl = phoneParam
      ? `https://api.whatsapp.com/send?phone=${phoneParam}&text=${encodeURIComponent(shareMsg)}`
      : `https://api.whatsapp.com/send?text=${encodeURIComponent(shareMsg)}`;

    await handleDownloadPDF();

    const isMobileDevice = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
    if (isMobileDevice && navigator.share && typeof navigator.canShare === 'function') {
      try {
        const blob = dataUrlToBlob(dataUrl);
        const fileName = gst.gstCertificateName || `GST_Certificate_${gstin}.pdf`;
        const file = new File([blob], fileName, { type: blob.type || 'application/pdf' });

        if (navigator.canShare({ files: [file] })) {
          await navigator.share({
            title: `GST Certificate - ${tradeName}`,
            text: `Official Form GST REG-06 Certificate for ${tradeName} (GSTIN: ${gstin})`,
            files: [file],
          });
          toast.success('GST Certificate PDF shared!');
          return;
        }
      } catch (err: any) {
        if (err.name === 'AbortError') return;
      }
    }

    window.open(whatsappUrl, '_blank');
    toast.info('Certificate PDF downloaded! Attach it in WhatsApp chat.');
  };

  const handleSendEmailPdf = async () => {
    const to = recipientEmail.trim();
    if (!to) {
      toast.error('Please enter a recipient email address.');
      return;
    }
    const dataUrl = await resolveCertificateDataUrl();
    if (!dataUrl) {
      toast.error('No certificate file found to send.');
      return;
    }

    setIsSendingEmail(true);
    try {
      const blob = dataUrlToBlob(dataUrl);
      const fileName = gst.gstCertificateName || `GST_Certificate_${gstin}.pdf`;
      await sendCertificateEmailViaGmail({
        toEmail: to,
        subject: `Form GST REG-06 Certificate - ${tradeName} (${gstin})`,
        bodyText: `Dear ${tradeName},\n\nPlease find attached your official Form GST REG-06 Registration Certificate (GSTIN: ${gstin}).\n\nRegards,\nSent via Clientify Practice Vault`,
        fileName,
        blob,
      });
      setShowEmailPrompt(false);
      toast.success(`GST Certificate PDF sent via Gmail to ${to}!`);
    } catch (err: any) {
      toast.error(err?.message || 'Unable to send email via Gmail. Ensure Gmail is connected in Settings.');
    } finally {
      setIsSendingEmail(false);
    }
  };

  const handlePrint = async () => {
    const dataUrl = await resolveCertificateDataUrl();
    if (!dataUrl) {
      toast.error('No GST Certificate uploaded yet. Please upload the PDF or image first.');
      return;
    }

    try {
      const blob = dataUrlToBlob(dataUrl);
      const blobUrl = URL.createObjectURL(blob);

      if (isPdf) {
        const isMobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
        if (isMobile) {
          const win = window.open(blobUrl, '_blank');
          if (!win) await handleDownloadPDF();
          return;
        }

        const iframe = document.createElement('iframe');
        iframe.style.position = 'fixed';
        iframe.style.right = '0';
        iframe.style.bottom = '0';
        iframe.style.width = '0';
        iframe.style.height = '0';
        iframe.style.border = '0';
        iframe.src = blobUrl;
        document.body.appendChild(iframe);

        let printTriggered = false;
        iframe.onload = () => {
          setTimeout(() => {
            try {
              iframe.contentWindow?.focus();
              iframe.contentWindow?.print();
              printTriggered = true;
            } catch {
              const win = window.open(blobUrl, '_blank');
              if (win) {
                win.focus();
                printTriggered = true;
              }
            }
          }, 300);
        };

        setTimeout(() => {
          if (!printTriggered) {
            const win = window.open(blobUrl, '_blank');
            if (win) win.focus();
          }
          setTimeout(() => {
            if (document.body.contains(iframe)) {
              document.body.removeChild(iframe);
            }
            URL.revokeObjectURL(blobUrl);
          }, 30000);
        }, 1500);

        toast.info('Opening GST Certificate print dialog...');
        return;
      }

      const printWindow = window.open('about:blank', '_blank', 'width=900,height=1000');
      if (printWindow) {
        printWindow.document.write(`
          <!DOCTYPE html>
          <html>
          <head>
            <title>GST Certificate - ${tradeName}</title>
            <style>
              @page { size: A4 portrait; margin: 8mm; }
              body { margin: 0; display: flex; justify-content: center; align-items: center; min-height: 100vh; background: #fff; }
              img { max-width: 100%; max-height: 100%; object-fit: contain; }
            </style>
          </head>
          <body>
            <img src="${blobUrl}" alt="GST Certificate" onload="window.focus(); window.print();" />
          </body>
          </html>
        `);
        printWindow.document.close();
      }
    } catch {
      await handleDownloadPDF();
    }
  };

  const handleRemoveCertificate = () => {
    if (confirm(`Remove uploaded GST Certificate for "${tradeName}"?`)) {
      if (onUpdateCertificate) {
        onUpdateCertificate('', '', {
          gstCertificateDriveId: undefined,
          gstCertificateDriveUrl: undefined,
          gstCertificateGmailId: undefined,
          gstCertificateGmailUrl: undefined,
          gstCertificateGmailAccount: undefined,
          gstCertificateSavedAt: undefined,
        });
        setDriveDataUrl('');
        toast.success('GST Certificate removed from vault.');
      }
    }
  };

  const modalContent = (
    <div
      className="fixed inset-0 z-[999999] flex items-center justify-center p-3 sm:p-5 bg-slate-950/80 backdrop-blur-md animate-in fade-in duration-200"
      onClick={onClose}
    >
      <div
        onClick={e => e.stopPropagation()}
        className="bg-white dark:bg-slate-900 w-full max-w-4xl max-h-[92vh] rounded-[2rem] shadow-2xl flex flex-col overflow-hidden border border-slate-200 dark:border-slate-800 transition-all"
      >
        {/* Hidden File Input */}
        <input
          type="file"
          ref={fileInputRef}
          onChange={handleFileUpload}
          accept=".pdf,image/*"
          className="hidden"
        />

        {/* Modal Header */}
        <header className="px-5 py-3.5 sm:px-6 sm:py-4 bg-slate-900 dark:bg-slate-950 text-white flex flex-wrap items-center justify-between gap-3 shrink-0 border-b border-slate-800">
          <div className="flex items-center gap-3 min-w-0">
            <div className="h-10 w-10 rounded-xl bg-indigo-600 flex items-center justify-center text-white text-lg font-black shadow-md shrink-0">
              📜
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-sm sm:text-base font-bold tracking-tight truncate text-white">
                  Form GST REG-06 Certificate
                </h3>
                <span className="px-2 py-0.5 rounded-full bg-indigo-500/20 text-indigo-300 border border-indigo-500/30 text-[10px] font-mono font-bold">
                  {gstin}
                </span>
              </div>
              <p className="text-[11px] text-slate-400 font-medium truncate">
                {tradeName} {gst.gstCertificateName ? `• ${gst.gstCertificateName}` : ''}
                {gst.gstCertificateGmailAccount ? ` • Linked: ${gst.gstCertificateGmailAccount}` : ''}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap ml-auto">
            {(hasCertificate || gst.gstCertificateDriveId) ? (
              <>
                <button
                  type="button"
                  onClick={handleDownloadPDF}
                  className="px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold tracking-wider transition-all flex items-center gap-1.5 shadow-md cursor-pointer active:scale-95"
                  title="Download Certificate PDF"
                >
                  <span>⬇ Download PDF</span>
                </button>

                <button
                  type="button"
                  onClick={handleShareCertificate}
                  className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold tracking-wider transition-all flex items-center gap-1.5 shadow-md cursor-pointer active:scale-95"
                  title="Share Official Certificate PDF"
                >
                  <span>📤 Share PDF</span>
                </button>

                <button
                  type="button"
                  onClick={() => setShowEmailPrompt(prev => !prev)}
                  className="px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold tracking-wider transition-all flex items-center gap-1.5 shadow-md cursor-pointer active:scale-95"
                  title="Email Certificate PDF via Connected Gmail"
                >
                  <span>✉️ Email PDF</span>
                </button>

                {!gst.gstCertificateDriveUrl && (
                  <button
                    type="button"
                    disabled={isSyncingCloud}
                    onClick={handleSyncExistingToGoogle}
                    className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-emerald-300 text-xs font-semibold transition-all border border-slate-700 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                    title="Save PDF to Connected Gmail & Google Drive"
                  >
                    <span>{isSyncingCloud ? 'Syncing...' : '☁️ Save to Gmail/Drive'}</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={handlePrint}
                  className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-white text-xs font-semibold tracking-wider transition-all border border-slate-700 hidden sm:flex items-center gap-1.5 cursor-pointer active:scale-95"
                  title="Print Certificate"
                >
                  <span>🖨 Print</span>
                </button>

                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white text-xs font-semibold transition-all border border-slate-700 flex items-center gap-1.5 cursor-pointer"
                  title="Upload Replacement PDF"
                >
                  <span>📎</span>
                  <span className="hidden sm:inline">Replace</span>
                </button>

                <button
                  type="button"
                  onClick={handleRemoveCertificate}
                  className="h-8 w-8 rounded-xl bg-rose-950/40 hover:bg-rose-900/60 border border-rose-800/60 text-rose-400 hover:text-rose-300 flex items-center justify-center transition-colors text-xs cursor-pointer"
                  title="Delete Certificate"
                >
                  🗑️
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="px-3.5 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold tracking-wider transition-all flex items-center gap-1.5 shadow-md cursor-pointer active:scale-95"
              >
                <span>📤</span>
                <span>Upload PDF</span>
              </button>
            )}

            <button
              type="button"
              onClick={onClose}
              className="h-8 w-8 rounded-lg bg-white/10 hover:bg-white/20 text-slate-300 hover:text-white flex items-center justify-center transition-all cursor-pointer shrink-0 ml-1 active:scale-95 shadow-2xs"
              title="Close (Esc)"
            >
              <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>
        </header>

        {/* Cloud Links & Direct Email Bar */}
        {(gst.gstCertificateDriveUrl || gst.gstCertificateGmailUrl || showEmailPrompt) && (
          <div className="px-5 py-2.5 bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              {gst.gstCertificateDriveUrl && (
                <a
                  href={gst.gstCertificateDriveUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="px-2.5 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 font-semibold hover:underline"
                >
                  📂 Open Saved Drive PDF Link ↗
                </a>
              )}
              {gst.gstCertificateGmailUrl && (
                <a
                  href={gst.gstCertificateGmailUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="px-2.5 py-1 rounded-lg bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300 font-semibold hover:underline"
                >
                  ✉️ Open Saved Gmail Copy ↗
                </a>
              )}
            </div>

            {showEmailPrompt && (
              <div className="flex items-center gap-2 ml-auto">
                <input
                  type="email"
                  value={recipientEmail}
                  onChange={e => setRecipientEmail(e.target.value)}
                  placeholder="client@email.com"
                  className="h-8 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-white outline-none w-52"
                />
                <button
                  type="button"
                  disabled={isSendingEmail || !recipientEmail.trim()}
                  onClick={handleSendEmailPdf}
                  className="h-8 px-3 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-bold cursor-pointer"
                >
                  {isSendingEmail ? 'Sending...' : 'Send PDF'}
                </button>
              </div>
            )}
          </div>
        )}

        {/* Certificate Display Area */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6 bg-slate-100 dark:bg-slate-950/80 flex flex-col justify-center items-center no-scrollbar min-h-[350px]">
          {isLoadingDrivePdf ? (
            <div className="p-8 text-center space-y-2">
              <div className="text-sm font-bold text-indigo-600 animate-pulse">
                Fetching Certificate PDF from Linked Google Drive...
              </div>
              <p className="text-xs text-slate-500">Wait a moment while the linked file loads securely.</p>
            </div>
          ) : hasCertificate ? (
            <div className="w-full h-full flex-1 flex flex-col items-center justify-center min-h-[500px]">
              {isPdf ? (
                <div className="w-full h-full flex-1 flex flex-col min-h-[500px] rounded-2xl overflow-hidden shadow-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                  <object
                    data={effectiveCertData}
                    type="application/pdf"
                    className="w-full h-full flex-1 min-h-[500px] rounded-2xl"
                  >
                    <iframe
                      src={effectiveCertData}
                      className="w-full h-full flex-1 min-h-[500px] border-0 rounded-2xl"
                      title="GST Certificate PDF"
                    >
                      <div className="p-8 text-center space-y-3">
                        <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">
                          Your browser does not support inline PDF viewing.
                        </p>
                        <button
                          type="button"
                          onClick={handleDownloadPDF}
                          className="px-4 py-2 bg-indigo-600 text-white rounded-xl text-xs font-bold"
                        >
                          Download PDF Document
                        </button>
                      </div>
                    </iframe>
                  </object>
                </div>
              ) : (
                <div className="p-2 sm:p-4 bg-white dark:bg-slate-900 rounded-2xl shadow-lg border border-slate-200 dark:border-slate-800 flex justify-center max-h-[75vh] overflow-auto">
                  <img
                    src={effectiveCertData}
                    alt={`GST Certificate - ${tradeName}`}
                    className="max-w-full max-h-[70vh] object-contain rounded-xl"
                  />
                </div>
              )}
            </div>
          ) : (
            <div className="max-w-md w-full bg-white dark:bg-slate-900 rounded-3xl p-8 border border-slate-200 dark:border-slate-800 shadow-xl text-center space-y-4 animate-in zoom-in-95 duration-200">
              <div className="h-16 w-16 mx-auto rounded-3xl bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-100 dark:border-indigo-900/60 flex items-center justify-center text-3xl shadow-sm">
                📄
              </div>
              <div className="space-y-1.5">
                <h4 className="text-base font-bold text-slate-900 dark:text-slate-100">
                  {gst.gstCertificateDriveUrl ? 'Certificate Stored on Google Drive' : 'No GST Certificate Uploaded'}
                </h4>
                <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                  {gst.gstCertificateDriveUrl
                    ? `Click Download PDF or Share PDF above to pull the linked PDF from Google Drive (${gst.gstCertificateGmailAccount || 'Linked Account'}).`
                    : `Upload the official Government Form GST REG-06 Registration Certificate for ${tradeName}.`}
                </p>
              </div>

              <div className="pt-2 flex flex-col gap-2">
                {gst.gstCertificateDriveId && (
                  <button
                    type="button"
                    onClick={resolveCertificateDataUrl}
                    className="w-full py-2.5 px-5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-2xl font-bold text-xs uppercase tracking-wider transition-all shadow-sm cursor-pointer"
                  >
                    ☁️ Load PDF from Linked Google Drive
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="w-full py-3 px-5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-2xl font-bold text-xs uppercase tracking-wider transition-all shadow-lg shadow-indigo-600/25 flex items-center justify-center gap-2 cursor-pointer"
                >
                  <span>Upload Official GST Certificate (PDF)</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );

  if (typeof document !== 'undefined') {
    return createPortal(modalContent, document.body);
  }

  return modalContent;
};

export default GSTCertificateModal;
