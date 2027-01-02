/**
 * Capital and reserves are the owners' share of the company, not money it owes to anybody.
 * A head belongs here by its type (OWNER_EQUITY, "Capital and Reserves" on screen) or, where it was
 * made under another head, by its own name: "Reserves b/f (not a loan)", "Share capital".
 */
const NAMED = /^\s*((opening |capital and |revaluation |other )?reserves?(?! fund)|(called up )?share capital|(opening )?capital and reserves|retained (profits?|earnings)|owner'?s?'? (equity|capital))\b/i;

export const isCapitalHead = (tx) => {
  if ([tx.subHeadId, tx.categoryId, tx.headId].some((head) => head?.type === 'OWNER_EQUITY')) return true;
  const name = tx.subHeadId?.name || tx.subHead || tx.categoryId?.name || tx.headId?.name || tx.head || '';
  // A cost such as "Reserve Fund" on a service charge stays a cost.
  const type = tx.subHeadId?.type || tx.categoryId?.type || '';
  return NAMED.test(name) && !['OPERATING_EXPENSE', 'INCOME', 'FINANCE_COST'].includes(type);
};
