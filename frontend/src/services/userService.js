import { callFunction, toBackendStatus } from './api';

export const userService = {
  async setEnabled(userUid, enabled, status) {
    const backendStatus = toBackendStatus(status || (enabled ? 'Active' : 'Inactive'));
    return callFunction('enableDisableUser', {
      userUid,
      status: backendStatus,
      enable: Boolean(enabled)
    });
  },

  async enable(userUid) {
    return this.setEnabled(userUid, true, 'ACTIVE');
  },

  async disable(userUid) {
    return this.setEnabled(userUid, false, 'INACTIVE');
  }
};
