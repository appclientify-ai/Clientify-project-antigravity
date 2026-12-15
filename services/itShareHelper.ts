import { toast } from 'sonner';
import { downloadCertificateFromDrive } from './googleWorkspace';
import { openWhatsAppShare } from './litigationImportHelper';

export interface ShareItDocParams {
  title: string;
  summaryText: string;
  phone?: string;
  dataUrl?: string;
  driveId?: string;
  driveUrl?: string;
  fileName?: string;
  /** Prefer WhatsApp link directly instead of OS Web Share sheet when false */
  preferNativeFileShare?: boolean;
}

function triggerBlobDownload(href: string, fileName: string): void {
  const a = document.createElement('a');
  a.href = href;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

/**
 * Converts a Financial Year label (e.g. "2025-26") into its corresponding Assessment Year ("2026-27").
 */
export function fyToAy(fy: string): string {
  const m = String(fy || '').trim().match(/^(\d{4})/);
  if (!m) return fy || '2026-27';
  const startY = Number(m[1]) + 1;
  const endTwo = String(startY + 1).slice(-2);
  return `${startY}-${endTwo}`;
}

/**
 * Shares an Income Tax document (Filed ITR, Computation, Audited Balance Sheet,
 * or Form 3CA/3CD Tax Audit Report) via native OS PDF file sharing when available,
 * falling back to downloading the stored PDF + opening WhatsApp with summary & Drive link.
 */
export async function shareItDocument(params: ShareItDocParams): Promise<void> {
  let finalDataUrl = params.dataUrl;

  if (!finalDataUrl && params.driveId) {
    try {
      finalDataUrl = await downloadCertificateFromDrive(params.driveId);
    } catch {
      // Fallback to Drive webViewLink or summary text if Drive token is not active
    }
  }

  const lines = [params.summaryText.trim()];
  if (params.driveUrl) {
    lines.push(`*Google Drive PDF:* ${params.driveUrl}`);
  }
  const whatsappText = lines.filter(Boolean).join('\n\n');
  const safeName = params.fileName || 'Clientify_IT_Document.pdf';

  if (finalDataUrl && params.preferNativeFileShare !== false && typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    try {
      const resp = await fetch(finalDataUrl);
      const blob = await resp.blob();
      const file = new File([blob], safeName, { type: blob.type || 'application/pdf' });
      const navAny = navigator as Navigator & { canShare?: (data: ShareData) => boolean };
      if (!navAny.canShare || navAny.canShare({ files: [file] })) {
        await navigator.share({
          title: params.title,
          text: whatsappText,
          files: [file],
        });
        toast.success(`${params.title} shared!`);
        return;
      }
    } catch (err: any) {
      if (err?.name === 'AbortError') return;
      // Fall through to download + WhatsApp fallback below
    }
  }

  if (finalDataUrl) {
    triggerBlobDownload(finalDataUrl, safeName);
    openWhatsAppShare(whatsappText, params.phone);
    toast.success(`${safeName} downloaded & WhatsApp opened — attach file if not linked via Drive.`);
    return;
  }

  if (params.driveUrl) {
    openWhatsAppShare(whatsappText, params.phone);
    toast.success(`WhatsApp opened with ${params.title} Drive link.`);
    return;
  }

  openWhatsAppShare(whatsappText, params.phone);
  toast.info(`Shared ${params.title} summary on WhatsApp (upload PDF first to attach file).`);
}
