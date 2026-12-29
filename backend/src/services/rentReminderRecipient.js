import Agent from '../models/Agent.js';
import TenancyAgreement from '../models/TenancyAgreement.js';

/**
 * Who gets the rent reminder for a lease: the agent when an agent manages it, otherwise the tenant.
 *
 * The choice saved on the lease comes first. With no choice saved, a lease counts as agent-managed
 * when its property is linked to an agent or an agent fee is taken from the rent.
 */

const idOf = (ref) => (ref ? String(ref._id ?? ref) : '');
const validEmail = (email) => {
  const value = String(email || '').trim();
  return value.includes('@') ? value : '';
};

export const reminderRecipient = ({ lease = null, tenant = null, propertyId = null, companyId = '', agents = [] }) => {
  const choice = lease?.managedBy || '';
  const active = agents.filter((a) => !a.isArchived && a.companyId === (companyId || lease?.companyId));
  const place = idOf(propertyId || lease?.propertyId);
  const agent = choice === 'OWNER' ? null
    : active.find((a) => idOf(a) === idOf(lease?.agentId))
      || active.find((a) => (a.properties || []).some((p) => idOf(p.propertyId) === place))
      || null;

  if (choice !== 'OWNER' && (choice === 'AGENT' || agent || lease?.agentCommission > 0)) {
    const email = validEmail(agent?.email);
    // The tenant is never written to in the agent's place.
    const problem = !agent ? 'No agent chosen' : email ? '' : 'Agent has no email address';
    return { type: 'AGENT', name: agent?.fullName || '', email, problem };
  }
  const email = validEmail(tenant?.email);
  return { type: 'TENANT', name: tenant?.fullName || '', email, problem: email ? '' : 'Tenant has no email address' };
};

/** The reminder recipient of each rent bill (tenantId populated), as Map(bill id -> recipient). */
export const recipientsForBills = async (bills) => {
  const companyIds = [...new Set(bills.map((b) => b.companyId))];
  if (!companyIds.length) return new Map();
  const [agents, leases] = await Promise.all([
    Agent.find({ companyId: { $in: companyIds }, isArchived: false }).lean(),
    TenancyAgreement.find({ companyId: { $in: companyIds } }).sort({ startDate: -1 }).lean(),
  ]);
  const leaseOf = (bill) => leases.find((l) => idOf(l) === idOf(bill.agreementId))
    || leases.find((l) => l.companyId === bill.companyId && l.status === 'ACTIVE' && idOf(l.tenantId) === idOf(bill.tenantId)
      && idOf(l.propertyId) === idOf(bill.propertyId) && idOf(l.unitId) === idOf(bill.unitId));

  return new Map(bills.map((bill) => [idOf(bill), reminderRecipient({
    lease: leaseOf(bill), tenant: bill.tenantId, propertyId: bill.propertyId, companyId: bill.companyId, agents,
  })]));
};
