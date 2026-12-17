import React from 'react';
import type { LucideIcon } from 'lucide-react';
import {
  Calculator,
  Calendar,
  CalendarPlus,
  CheckCheck,
  CheckCircle2,
  CloudDownload,
  CloudUpload,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileText,
  FileUp,
  FolderOpen,
  Gavel,
  HardDrive,
  History,
  Inbox,
  KeyRound,
  Layers,
  Loader2,
  Mail,
  MailOpen,
  MessageCircle,
  Printer,
  ReceiptIndianRupee,
  RefreshCw,
  Reply,
  Rocket,
  Send,
  Settings,
  Share2,
  Trash2,
  Upload,
  UserCheck,
  Wand2,
  X,
  Zap,
} from 'lucide-react';

const FA_ICON_MAP: Record<string, LucideIcon> = {
  'fa-bolt': Zap,
  'fa-calculator': Calculator,
  'fa-calendar-alt': Calendar,
  'fa-calendar-plus': CalendarPlus,
  'fa-check-circle': CheckCircle2,
  'fa-check-double': CheckCheck,
  'fa-circle-notch': Loader2,
  'fa-cloud-download-alt': CloudDownload,
  'fa-cloud-upload-alt': CloudUpload,
  'fa-cog': Settings,
  'fa-copy': Copy,
  'fa-download': Download,
  'fa-envelope': Mail,
  'fa-envelope-open-text': MailOpen,
  'fa-external-link-alt': ExternalLink,
  'fa-eye': Eye,
  'fa-eye-slash': EyeOff,
  'fa-file-alt': FileText,
  'fa-file-invoice-dollar': ReceiptIndianRupee,
  'fa-file-pdf': FileText,
  'fa-file-upload': FileUp,
  'fa-folder-open': FolderOpen,
  'fa-gavel': Gavel,
  'fa-google-drive': HardDrive,
  'fa-history': History,
  'fa-inbox': Inbox,
  'fa-key': KeyRound,
  'fa-layer-group': Layers,
  'fa-magic': Wand2,
  'fa-paper-plane': Send,
  'fa-print': Printer,
  'fa-reply': Reply,
  'fa-rocket': Rocket,
  'fa-share-alt': Share2,
  'fa-sync-alt': RefreshCw,
  'fa-times': X,
  'fa-trash-alt': Trash2,
  'fa-upload': Upload,
  'fa-user-check': UserCheck,
  'fa-whatsapp': MessageCircle,
};

export interface FaIconProps {
  className?: string;
  name?: string;
  strokeWidth?: number;
}

/**
 * Renders crisp local `lucide-react` SVG icons anywhere legacy `<i className="fa...">` tags were used,
 * preventing blank colored boxes when Font Awesome CSS is absent.
 */
export const FaIcon: React.FC<FaIconProps> = ({ className = '', name, strokeWidth = 2.2 }) => {
  const tokens = `${name || ''} ${className}`.split(/\s+/).filter(Boolean);
  let IconComponent: LucideIcon = FileText;
  let spin = false;
  const passthroughClasses: string[] = [];

  for (const token of tokens) {
    if (token === 'fa-spin') {
      spin = true;
      continue;
    }
    if (token === 'fas' || token === 'far' || token === 'fab' || token === 'fa') {
      continue;
    }
    if (FA_ICON_MAP[token]) {
      IconComponent = FA_ICON_MAP[token];
      continue;
    }
    if (token.startsWith('fa-')) {
      continue;
    }
    passthroughClasses.push(token);
  }

  const finalClassName = [
    'inline-block shrink-0 align-middle',
    spin ? 'animate-spin' : '',
    ...passthroughClasses,
  ]
    .filter(Boolean)
    .join(' ');

  return <IconComponent size="1em" strokeWidth={strokeWidth} className={finalClassName} aria-hidden="true" />;
};

export default FaIcon;
