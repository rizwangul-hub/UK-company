import { getCompanyById } from './companies.js';

/** Who signs the emails to tenants and agents. */
export const MANAGER = {
  name: 'Frank Cole',
  title: 'Manager',
  phone: '02079934979',
  mobile: '07387434230',
};

/** The landlord company an email is sent for; Old Street when none is given. */
export const landlordName = (companyId) => getCompanyById(companyId || 'old-street')?.legalName || 'Old Street Holdings Ltd';

export const senderName = (companyId) => `${MANAGER.name}, ${landlordName(companyId)}`;
