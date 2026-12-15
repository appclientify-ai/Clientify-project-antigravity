import React from 'react';
import { InvoiceLineItem, InvoiceRecord } from '../types';

export interface InvoiceItemsTableProps {
  items?: InvoiceLineItem[];
  showQuantity?: boolean;
  previousDues?: InvoiceRecord[];
  getOutstandingBalance?: (inv: InvoiceRecord) => number;
  formatDate?: (dateStr: string) => string;
  fallbackAmount?: number;
  fallbackPeriod?: string;
  fallbackDescription?: string;
}

/**
 * Shared 8-column A4 Invoice / Payment Receipt items table.
 * Wraps long Period / Month strings (e.g. "April-2025 to March 2026") cleanly
 * inside their own cell boundaries so they never overlap into Service Description.
 */
export const InvoiceItemsTable: React.FC<InvoiceItemsTableProps> = ({
  items = [],
  showQuantity = true,
  previousDues = [],
  getOutstandingBalance,
  formatDate,
  fallbackAmount,
  fallbackPeriod = '2026-27',
  fallbackDescription = 'Statutory Compliance & Legal Advisory Fee',
}) => {
  const hasItems = items && items.length > 0;

  return (
    <div className="mt-3.5 sm:mt-4">
      <table className="w-full text-left border-collapse table-fixed">
        <thead>
          <tr className="border-t-2 border-b-2 border-slate-900 text-[10px] sm:text-[10.5px] font-black uppercase text-slate-900">
            <th className="py-2 px-1 w-[4%] text-center align-bottom">#</th>
            <th className="py-2 px-1.5 w-[11%] text-left align-bottom leading-tight">PERIOD / AY</th>
            <th className="py-2 px-1.5 w-[17%] text-left align-bottom leading-tight">MONTH / SPAN</th>
            <th className="py-2 px-2 w-[32%] text-left align-bottom leading-tight">DESCRIPTION OF COMPLIANCE SERVICE</th>
            <th className="py-2 px-1.5 w-[9%] text-center align-bottom leading-tight">HSN / SAC</th>
            <th className="py-2 px-1 w-[6%] text-center align-bottom">QTY</th>
            <th className="py-2 px-1.5 w-[10%] text-right align-bottom whitespace-nowrap">RATE (Rs.)</th>
            <th className="py-2 px-1.5 w-[11%] text-right align-bottom whitespace-nowrap">TOTAL (Rs.)</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100 text-[11px] sm:text-[11.5px] text-slate-800">
          {hasItems ? (
            items.map((item, i) => {
              const qty = showQuantity ? (item.quantity !== undefined ? item.quantity : 1) : 1;
              const itemTotal = (item.rate || 0) * qty;
              return (
                <tr key={item.id || i} className="hover:bg-slate-50/40">
                  <td className="py-2 px-1 text-center align-top font-medium text-slate-900">{i + 1}</td>
                  <td className="py-2 px-1.5 text-left align-top font-medium text-slate-800 whitespace-normal break-words overflow-hidden leading-snug">
                    {item.period || fallbackPeriod}
                  </td>
                  <td className="py-2 px-1.5 text-left align-top font-medium text-slate-800 whitespace-normal break-words overflow-hidden leading-snug">
                    {item.month || '-'}
                  </td>
                  <td className="py-2 px-2 text-left align-top font-medium text-slate-900 whitespace-normal break-words overflow-hidden leading-snug">
                    {item.description}
                  </td>
                  <td className="py-2 px-1.5 text-center align-top font-mono text-[10.5px] text-slate-600 whitespace-nowrap">
                    {item.hsn || '998231'}
                  </td>
                  <td className="py-2 px-1 text-center align-top font-medium text-slate-800 whitespace-nowrap">
                    {qty}
                  </td>
                  <td className="py-2 px-1.5 text-right align-top font-mono font-medium text-slate-800 whitespace-nowrap">
                    {(item.rate || 0).toLocaleString('en-IN')}
                  </td>
                  <td className="py-2 px-1.5 text-right align-top font-mono font-bold text-slate-900 whitespace-nowrap">
                    {itemTotal.toLocaleString('en-IN')}
                  </td>
                </tr>
              );
            })
          ) : fallbackAmount !== undefined ? (
            <tr className="hover:bg-slate-50/40">
              <td className="py-2 px-1 text-center align-top font-medium text-slate-900">1</td>
              <td className="py-2 px-1.5 text-left align-top font-medium text-slate-800 whitespace-normal break-words">
                {fallbackPeriod}
              </td>
              <td className="py-2 px-1.5 text-left align-top font-medium text-slate-800 whitespace-normal break-words">-</td>
              <td className="py-2 px-2 text-left align-top font-medium text-slate-900 whitespace-normal break-words leading-snug">
                {fallbackDescription}
              </td>
              <td className="py-2 px-1.5 text-center align-top font-mono text-[10.5px] text-slate-600 whitespace-nowrap">998231</td>
              <td className="py-2 px-1 text-center align-top font-medium text-slate-800 whitespace-nowrap">1</td>
              <td className="py-2 px-1.5 text-right align-top font-mono font-medium text-slate-800 whitespace-nowrap">
                {fallbackAmount.toLocaleString('en-IN')}
              </td>
              <td className="py-2 px-1.5 text-right align-top font-mono font-bold text-slate-900 whitespace-nowrap">
                {fallbackAmount.toLocaleString('en-IN')}
              </td>
            </tr>
          ) : null}

          {previousDues.map((prevInv) => {
            const outstanding = getOutstandingBalance
              ? getOutstandingBalance(prevInv)
              : Math.max(0, prevInv.balanceDue !== undefined ? prevInv.balanceDue : (prevInv.totalAmount || 0) - (prevInv.amountPaid || 0));
            if (outstanding <= 0) return null;
            const cleanPrevNo = (prevInv.invoiceNo || '').replace(/\/+/g, '/').replace(/^\//, 'INV/');
            const dateLabel = formatDate ? formatDate(prevInv.date) : prevInv.date;
            return (
              <tr key={`prev-${prevInv.id}`} className="bg-rose-50/40 border-t border-rose-200">
                <td className="py-1.5 px-1 text-center align-top font-bold text-rose-600">P</td>
                <td className="py-1.5 px-1.5 text-left align-top font-medium text-rose-700 whitespace-normal break-words">
                  {dateLabel}
                </td>
                <td className="py-1.5 px-1.5 text-left align-top font-medium text-rose-700">-</td>
                <td className="py-1.5 px-2 text-left align-top font-medium text-rose-800 leading-snug whitespace-normal break-words">
                  Previous Unpaid Dues &bull; Inv #{cleanPrevNo}
                </td>
                <td className="py-1.5 px-1.5 text-center align-top font-mono text-[10px] text-rose-600 whitespace-nowrap">-</td>
                <td className="py-1.5 px-1 text-center align-top font-medium text-rose-700 whitespace-nowrap">1</td>
                <td className="py-1.5 px-1.5 text-right align-top font-mono font-medium text-rose-700 whitespace-nowrap">
                  Rs. {outstanding.toLocaleString('en-IN')}
                </td>
                <td className="py-1.5 px-1.5 text-right align-top font-mono font-bold text-rose-700 whitespace-nowrap">
                  Rs. {outstanding.toLocaleString('en-IN')}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};

export default InvoiceItemsTable;
