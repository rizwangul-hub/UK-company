/**
 * A credit card is money the company owes, not money it has: its balance goes below zero as it is used
 * and comes back to zero when the bill is paid. So it never counts in the bank and cash totals.
 */
export const isCard = (account) => account?.accountType === 'CARD';

const total = (accounts) => Math.round(accounts.reduce((sum, a) => sum + (a.currentBalance || 0), 0) * 100) / 100 || 0;

/** Money in the bank and cash accounts. */
export const moneyHeld = (accounts) => total(accounts.filter((a) => !isCard(a)));

/** Money owed on the credit cards, as a positive figure. */
export const cardOwed = (accounts) => -total(accounts.filter(isCard)) || 0;

export const accountTypeName = (account) => ({ CARD: 'Credit card', CASH: 'Cash' }[account?.accountType] || 'Bank');
