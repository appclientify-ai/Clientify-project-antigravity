import React from 'react';
import { Client } from '../types';

interface InlinePasswordCellProps {
  client: Client;
  isEditing: boolean;
  draftPassword: string;
  onDraftChange: (value: string) => void;
  onStartEdit: () => void;
  onCommitEdit: () => void;
  onPortalLogin?: (client: Client) => void;
}

/**
 * Shared inline-editable GST portal password table cell for GST return tables.
 * Displays the password in plain monospace text and allows 1-click GST portal launch.
 */
export const InlinePasswordCell: React.FC<InlinePasswordCellProps> = ({
  client,
  isEditing,
  draftPassword,
  onDraftChange,
  onStartEdit,
  onCommitEdit,
  onPortalLogin,
}) => {
  return (
    <td className="px-3 py-2.5 min-w-[115px] whitespace-nowrap">
      <div className="flex items-center gap-1.5 group/pass whitespace-nowrap">
        {isEditing ? (
          <input
            autoFocus
            value={draftPassword}
            onChange={e => onDraftChange(e.target.value)}
            onBlur={onCommitEdit}
            onKeyDown={e => e.key === 'Enter' && onCommitEdit()}
            className="bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 rounded-lg px-2 h-7 text-xs font-mono w-24 outline-none text-slate-900 dark:text-white focus:ring-1 focus:ring-indigo-500"
          />
        ) : (
          <>
            <span className="font-mono text-xs font-medium text-indigo-600 dark:text-indigo-400 truncate">
              {client.gstProfile?.password || '---'}
            </span>
            <button
              type="button"
              onClick={onStartEdit}
              className="p-1 text-slate-400 hover:text-amber-600 dark:hover:text-amber-400 opacity-0 group-hover/pass:opacity-100 transition-all shrink-0 cursor-pointer"
              title="Edit Password"
            >
              <svg className="h-3 w-3" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2.5}
                  d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z"
                />
              </svg>
            </button>
            {(client.gstProfile?.username || client.gstProfile?.gstin) && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  if (onPortalLogin) {
                    onPortalLogin(client);
                  } else {
                    navigator.clipboard.writeText(client.gstProfile?.username || client.gstProfile?.gstin || '');
                    window.open('https://services.gst.gov.in/services/login', '_blank');
                  }
                }}
                className="p-1 text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-400 opacity-75 group-hover/pass:opacity-100 transition-all shrink-0 cursor-pointer"
                title="GST Portal Login (Manual / Auto)"
              >
                <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M11 16l-4-4m0 0l4-4m-4 4h14m-5 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1"
                  />
                </svg>
              </button>
            )}
          </>
        )}
      </div>
    </td>
  );
};

export default InlinePasswordCell;
