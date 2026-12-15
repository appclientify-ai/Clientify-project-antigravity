import React from 'react';
import { Client, LitigationCategory, LitigationRecord } from '../types';
import { api } from '../services/api';
import NoticeForm from '../pages/Clientform/NoticeForm';
import LitigationDetailModal from './LitigationDetailModal';
import GSTPortalLoginModal from './GSTPortalLoginModal';
import { LitigationDocumentModal } from './LitigationDocumentModal';

export async function saveLitigationByCategory(
  record: Partial<LitigationRecord>,
  fallbackCategory: LitigationCategory = 'Notice'
): Promise<LitigationRecord> {
  const cat = record.category || fallbackCategory;
  if (cat === 'Tribunal') return api.saveTribunalRecord({ ...record, category: 'Tribunal' });
  if (cat === 'HighCourt' || (cat as string) === 'High Court') {
    return api.saveHighCourtRecord({ ...record, category: 'HighCourt' });
  }
  return api.saveLitigationRecord({ ...record, category: cat });
}

interface LitigationStageModalsProps {
  category: LitigationCategory;
  targetCategory?: LitigationCategory;
  clients: Client[];
  viewingRecord: LitigationRecord | null;
  isViewModalOpen: boolean;
  onCloseViewModal: () => void;
  selectedRecord: Partial<LitigationRecord> | null;
  isFormModalOpen: boolean;
  isReissue?: boolean;
  onCloseFormModal: () => void;
  onEditRecord: (rec: LitigationRecord) => void;
  onSaveRecord: (data: Partial<LitigationRecord>) => Promise<void>;
  onDeleteRecord: (id: string) => Promise<void>;
  docModalRecord: LitigationRecord | null;
  setDocModalRecord: (rec: LitigationRecord | null) => void;
  isLoginBoxOpen: boolean;
  onCloseLoginBox: () => void;
  loginClient: Client | null;
  onRefresh: () => void;
}

/**
 * Shared modal host for Litigation stage pages (Detail View, GST Portal Login, Notice/Order Form, Drive PDF Vault).
 * Automatically routes Document Vault updates to Notice/Appeal, Tribunal, or High Court endpoints.
 */
export const LitigationStageModals: React.FC<LitigationStageModalsProps> = ({
  category,
  targetCategory,
  clients,
  viewingRecord,
  isViewModalOpen,
  onCloseViewModal,
  selectedRecord,
  isFormModalOpen,
  isReissue = false,
  onCloseFormModal,
  onEditRecord,
  onSaveRecord,
  onDeleteRecord,
  docModalRecord,
  setDocModalRecord,
  isLoginBoxOpen,
  onCloseLoginBox,
  loginClient,
  onRefresh,
}) => {
  return (
    <>
      <LitigationDetailModal
        isOpen={isViewModalOpen}
        onClose={onCloseViewModal}
        record={viewingRecord}
        clients={clients}
        onEdit={onEditRecord}
        onDataChange={onRefresh}
      />

      <GSTPortalLoginModal
        isOpen={isLoginBoxOpen}
        onClose={onCloseLoginBox}
        client={loginClient}
      />

      <NoticeForm
        isOpen={isFormModalOpen}
        onClose={onCloseFormModal}
        onSave={onSaveRecord}
        onDelete={onDeleteRecord}
        clients={clients}
        category={targetCategory || category}
        initialData={selectedRecord}
        isReissue={isReissue}
      />

      <LitigationDocumentModal
        isOpen={Boolean(docModalRecord)}
        onClose={() => setDocModalRecord(null)}
        record={docModalRecord}
        client={clients.find(c => c.id === docModalRecord?.clientId) || null}
        category={category}
        onUpdateDocument={async (targetRecord, patch) => {
          const updated = { ...targetRecord, ...patch };
          await saveLitigationByCategory(updated, category);
          setDocModalRecord(updated);
          onRefresh();
        }}
      />
    </>
  );
};

export default LitigationStageModals;
