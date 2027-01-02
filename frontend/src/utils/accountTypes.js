import { formatGBP } from './formatters.js';

/** A credit card is saved with a minus balance when money is owed on it. On screen the amount owed is shown as a plain figure. */
export const isCard = (account) => account?.accountType === 'CARD';

const total = (accounts) => accounts.reduce((sum, a) => sum + (a.currentBalance || 0), 0);

/** Money in the bank and cash accounts, without the credit cards. */
export const moneyHeld = (accounts) => total(accounts.filter((a) => !isCard(a)));

/** Money owed on the credit cards. */
export const cardOwed = (accounts) => -total(accounts.filter(isCard)) || 0;

export const accountTypeName = (account) => ({ CARD: 'Credit card', CASH: 'Cash' }[account?.accountType] || 'Bank');

/** "£500.00" for a bank or cash account, "£500.00 owed" for a credit card. */
export const balanceText = (account) => {
  const balance = account?.currentBalance || 0;
  if (!isCard(account)) return formatGBP(balance);
  return balance > 0 ? `${formatGBP(balance)} in credit` : `${formatGBP(-balance || 0)} owed`;
};

/** Turns the figure typed in an account form into the saved balance, and back again. */
export const signedBalance = (accountType, value) => (accountType === 'CARD' ? -(Number(value) || 0) : Number(value)) || 0;
