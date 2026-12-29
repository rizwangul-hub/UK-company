import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isRentDueEmailingActive,
  isScheduleDueForNotice,
} from '../src/services/rentDueEmailEngine.js';
import { reminderRecipient } from '../src/services/rentReminderRecipient.js';

test('RENT DUE ENGINE: disabled by default when env is false or config is false', () => {
  assert.equal(isRentDueEmailingActive({}, {}), false);
  assert.equal(isRentDueEmailingActive({ rentDueEmailEnabled: false }, {}), false);
  assert.equal(
    isRentDueEmailingActive({ rentDueEmailEnabled: true }, { AUTO_RENT_DUE_EMAIL_ENABLED: 'false' }),
    false
  );
  // Rent toggle alone is not enough: the master alert system must also be started.
  assert.equal(
    isRentDueEmailingActive({ rentDueEmailEnabled: true }, { AUTO_RENT_DUE_EMAIL_ENABLED: 'true' }),
    false
  );
  assert.equal(
    isRentDueEmailingActive(
      { alertsSystemActive: true, rentDueEmailEnabled: true },
      { AUTO_RENT_DUE_EMAIL_ENABLED: 'true' }
    ),
    true
  );
  assert.equal(
    isRentDueEmailingActive(
      { alertsSystemActive: true, rentDueEmailEnabled: true },
      { AUTO_RENT_DUE_EMAIL_ENABLED: 'false' }
    ),
    false
  );
});

test('RENT DUE ENGINE: isScheduleDueForNotice only triggers on due date for unpaid, unsent schedules', () => {
  const now = new Date('2026-11-24T12:00:00.000Z');

  // Due today, unpaid, not yet sent -> true
  assert.equal(
    isScheduleDueForNotice(
      {
        dueDate: new Date('2026-11-24T00:00:00.000Z'),
        status: 'PENDING',
        expectedAmount: 1000,
        paidAmount: 0,
        outstandingAmount: 1000,
        dueNoticeSentAt: null,
      },
      now
    ),
    true
  );

  // Due in future -> false
  assert.equal(
    isScheduleDueForNotice(
      {
        dueDate: new Date('2026-11-28T00:00:00.000Z'),
        status: 'PENDING',
        expectedAmount: 1000,
        paidAmount: 0,
        outstandingAmount: 1000,
        dueNoticeSentAt: null,
      },
      now
    ),
    false
  );

  // Already paid -> false
  assert.equal(
    isScheduleDueForNotice(
      {
        dueDate: new Date('2026-11-24T00:00:00.000Z'),
        status: 'PAID',
        expectedAmount: 1000,
        paidAmount: 1000,
        outstandingAmount: 0,
        dueNoticeSentAt: null,
      },
      now
    ),
    false
  );

  // Already sent -> false (prevents duplicate emails)
  assert.equal(
    isScheduleDueForNotice(
      {
        dueDate: new Date('2026-11-24T00:00:00.000Z'),
        status: 'PENDING',
        expectedAmount: 1000,
        paidAmount: 0,
        outstandingAmount: 1000,
        dueNoticeSentAt: new Date('2026-11-24T08:00:00.000Z'),
      },
      now
    ),
    false
  );

  // Old historical schedule (> 7 days ago) -> false
  assert.equal(
    isScheduleDueForNotice(
      {
        dueDate: new Date('2026-10-01T00:00:00.000Z'),
        status: 'OVERDUE',
        expectedAmount: 1000,
        paidAmount: 0,
        outstandingAmount: 1000,
        dueNoticeSentAt: null,
      },
      now
    ),
    false
  );
});

test('RENT REMINDER: goes to the agent when an agent manages the letting, otherwise to the tenant', () => {
  const agent = { _id: 'a1', companyId: 'old-street', fullName: 'Test Lettings', email: 'agent@example.com', isArchived: false, properties: [] };
  const tenant = { fullName: 'Test Tenant', email: 'tenant@example.com' };
  const to = (lease, agents = [agent]) => reminderRecipient({ lease: { companyId: 'old-street', propertyId: 'p1', ...lease }, tenant, agents });

  assert.equal(to({}).email, 'tenant@example.com');
  assert.equal(to({ managedBy: 'AGENT', agentId: 'a1' }).email, 'agent@example.com');
  assert.equal(to({ managedBy: 'OWNER', agentCommission: 50 }).email, 'tenant@example.com');
  assert.equal(to({}, [{ ...agent, properties: [{ propertyId: 'p1' }] }]).email, 'agent@example.com');

  // Agent-managed but the agent is unknown, archived, without email or from another company: nobody is written to.
  for (const result of [
    to({ agentCommission: 50 }),
    to({ managedBy: 'AGENT', agentId: 'a1' }, [{ ...agent, isArchived: true }]),
    to({ managedBy: 'AGENT', agentId: 'a1' }, [{ ...agent, email: '' }]),
    to({ managedBy: 'AGENT', agentId: 'a1' }, [{ ...agent, companyId: 'homewards' }]),
  ]) {
    assert.equal(result.type, 'AGENT');
    assert.equal(result.email, '');
    assert.ok(result.problem);
  }
});
