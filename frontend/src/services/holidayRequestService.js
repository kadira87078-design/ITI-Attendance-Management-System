import { callFunction } from './api';

// Holiday requests are a trusted-backend workflow (Firestore
// `holiday_requests`): TEACHER/STUDENT submit and view only their own;
// only PRINCIPAL approves/rejects; ADMIN has no access. The backend and
// Firestore rules enforce this — these calls simply surface its errors.
export const holidayRequestService = {
  async submitHolidayRequest({ fromDate, toDate, reason, tradeId }) {
    return callFunction('submitHolidayRequest', {
      fromDate,
      toDate,
      reason,
      ...(tradeId ? { tradeId } : {}),
    });
  },

  async listHolidayRequests(status) {
    const data = await callFunction('listHolidayRequests', status ? { status } : {});
    return data.requests || [];
  },

  async decideHolidayRequest(requestId, decision, remark) {
    return callFunction('decideHolidayRequest', {
      requestId,
      decision,
      ...(remark ? { remark } : {}),
    });
  },
};
