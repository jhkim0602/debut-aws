export type UserAccountStatus = 'ACTIVE' | 'INACTIVE' | 'DELETED';

export interface UsersStatusPort {
  getStatus(subject: string): Promise<UserAccountStatus>;
}

export const USERS_STATUS_PORT = 'UsersStatusPort';
