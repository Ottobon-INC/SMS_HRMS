import * as advanceService from '../lib/services/advance-service';
import type { AdminCreateAdvanceInput, UpdateAdvancePaymentInput } from '../lib/services/advance-service';
import { AdvanceType, RepaymentTimeline } from '../types';

export function useAdvances(isLocalMode: boolean, loadData: () => Promise<void>) {
  const submitAdvance = async (
    empId: string,
    amount: number,
    reason: string,
    repaymentMonths: RepaymentTimeline = 1,
    type: AdvanceType = 'salary'
  ) => {
    if (isLocalMode) {
      alert("Advance requests require an online database connection.");
      return;
    }
    await advanceService.submitAdvanceRequest(empId, amount, reason, repaymentMonths, type);
    await loadData();
  };

  const approveAdvance = async (
    requestId: string,
    repaymentMonths?: RepaymentTimeline,
    adminNote?: string,
    emiStartMonth?: string
  ) => {
    if (isLocalMode) {
      alert("Advance approvals require an online database connection.");
      return;
    }
    await advanceService.approveAdvance(requestId, repaymentMonths, adminNote, emiStartMonth);
    await loadData();
  };

  const rejectAdvance = async (requestId: string, adminNote?: string) => {
    if (isLocalMode) {
      alert("Advance rejections require an online database connection.");
      return;
    }
    await advanceService.rejectAdvance(requestId, adminNote);
    await loadData();
  };

  const createAdminAdvance = async (input: AdminCreateAdvanceInput) => {
    if (isLocalMode) {
      alert("Advance creation requires an online database connection.");
      return;
    }
    await advanceService.createAdminAdvance(input);
    await loadData();
  };

  const updateAdvancePayment = async (requestId: string, updates: UpdateAdvancePaymentInput) => {
    if (isLocalMode) {
      alert("Advance updates require an online database connection.");
      return;
    }
    await advanceService.updateAdvancePayment(requestId, updates);
    await loadData();
  };

  const deleteAdvance = async (requestId: string) => {
    if (isLocalMode) {
      alert("Advance deletions require an online database connection.");
      return;
    }
    await advanceService.deleteAdvance(requestId);
    await loadData();
  };

  return {
    submitAdvance,
    approveAdvance,
    rejectAdvance,
    createAdminAdvance,
    updateAdvancePayment,
    deleteAdvance
  };
}
