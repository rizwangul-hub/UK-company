import { isCapitalHead } from '../utils/capitalHeads.js';
import Transaction from '../models/Transaction.js';
import Property from '../models/Property.js';
import MortgagePayment from '../models/MortgagePayment.js';
import RentSchedule from '../models/RentSchedule.js';
import PropertyDemand from '../models/PropertyDemand.js';
import { round2 } from './ledgerService.js';
import { accountLabel, gvSign } from './gvService.js';

/**
 * Known Balance Sheet / Liability / Loan entity names to prevent
 * loan drawdowns and principal movements from counting as revenue or operating expenses.
 */
const KNOWN_LOAN_IDENTIFIERS = [
  'loan',
  'director loan',
  'directors loan',
  'intra company loan',
  'inter company loan',
  'funding circle',
  'capital on tap',
  'camden cycles',
  'elite corporate',
  'savings',
  'remortgage',
  'borrowing',
  'drawdown',
];

// Whole words only: "loan" must not match a tenant called Sloan.
const LOAN_PATTERN = new RegExp(`\\b(${KNOWN_LOAN_IDENTIFIERS.join('|').replaceAll('loan', 'loans?')})\\b`, 'i');

const isCorporationTax = (tx) =>
  /corporation tax/i.test(`${tx.subHead || ''} | ${tx.categoryId?.name || ''}`)
  && !/^income$/i.test(String(tx.head || '').trim()) && tx.categoryId?.type !== 'INCOME';

/** The calendar month before, when the dates cover exactly one calendar month. */
const monthBefore = (start, end) => {
  const [y, m] = [start.getUTCFullYear(), start.getUTCMonth()];
  const isWholeMonth = start.getUTCDate() === 1 && end.getTime() === Date.UTC(y, m + 1, 1) - 1;
  return isWholeMonth ? [new Date(Date.UTC(y, m - 1, 1)), new Date(Date.UTC(y, m, 1) - 1)] : null;
};

/**
 * Classify any UK property financial transaction into its proper accounting category.
 *
 * Classifications:
 * - 'INCOME': Operating revenue (Rent collections, refunds, recharge recovery)
 * - 'OPERATING_EXPENSE': Revenue expense (Repairs, insurance, management, council tax, utilities)
 * - 'FINANCE_COST': Financing cost (Mortgage interest, loan interest, bank overdraft interest)
 * - 'CORPORATION_TAX': Company tax paid, shown below profit before tax
 * - 'EXCLUDED_TRANSFER': Internal bank/cash account transfer (Balance sheet cash movement)
 * - 'EXCLUDED_LOAN': Loan drawdown or principal repayment (Balance sheet liability)
 * - 'EXCLUDED_CAPITAL': Property purchase, legal acquisition cost, structural capex (Balance sheet asset)
 * - 'EXCLUDED_PRINCIPAL': Mortgage principal repayment component (Balance sheet liability reduction)
 * - 'EXCLUDED_EQUITY': Owner capital contribution or personal drawing
 * - 'NEEDS_REVIEW': Unclassified or ambiguous transactions flagged for manual review
 */
export function classifyTransaction(tx, mortgagePaymentMap = new Map()) {
  if (!['INCOME', 'EXPENSE'].includes(tx.gvKind)) return classifyEntry(tx, mortgagePaymentMap);
  // A JV entry belongs to its head. It can also take money off it, for example a cost moved from Repairs to Insurance.
  const result = classifyEntry({ ...tx, transactionType: tx.gvKind, direction: tx.gvKind === 'INCOME' ? 'IN' : 'OUT' }, mortgagePaymentMap);
  return { ...result, pnlAmount: gvSign(tx) * result.pnlAmount };
}

function classifyEntry(tx, mortgagePaymentMap) {
  // 1. Explicit Operator Override
  if (tx.accountingClassification) {
    const override = tx.accountingClassification.toUpperCase();
    if (override === 'INCOME') {
      return {
        classification: 'INCOME',
        subType: tx.subHead || tx.head || 'OPERATING_INCOME',
        isExcluded: false,
        isProfitLoss: true,
        reason: 'Operator manual override as Income',
        pnlAmount: round2(tx.amount),
      };
    }
    if (override === 'OPERATING_EXPENSE') {
      return {
        classification: 'OPERATING_EXPENSE',
        subType: tx.subHead || tx.head || 'OPERATING_EXPENSE',
        isExcluded: false,
        isProfitLoss: true,
        reason: 'Operator manual override as Operating Expense',
        pnlAmount: round2(tx.amount),
      };
    }
    if (override === 'FINANCE_COST') {
      return {
        classification: 'FINANCE_COST',
        subType: tx.subHead || tx.head || 'FINANCE_COST',
        isExcluded: false,
        isProfitLoss: true,
        reason: 'Operator manual override as Finance Cost',
        pnlAmount: round2(tx.amount),
      };
    }
    if (override.startsWith('EXCLUDED') || override === 'TRANSFER' || override === 'INTERNAL_TRANSFER' || override === 'CAPITAL_EXPENDITURE' || override === 'LIABILITY_LOAN' || override === 'OWNER_EQUITY') {
      return {
        classification: override,
        subType: tx.subHead || tx.head || 'BALANCE_SHEET_EXCLUSION',
        isExcluded: true,
        isProfitLoss: false,
        reason: 'Operator manual override excluded from P&L',
        pnlAmount: 0,
      };
    }
    if (override === 'NEEDS_REVIEW') {
      return {
        classification: 'NEEDS_REVIEW',
        subType: 'UNCLASSIFIED',
        isExcluded: true,
        isProfitLoss: false,
        reason: 'Marked for operator review',
        pnlAmount: 0,
      };
    }
  }

  // A tenant's deposit is owed back to the tenant, so it is never income or a cost.
  if (/\bdeposits? held\b/i.test(tx.subHeadId?.name || tx.subHead || tx.categoryId?.name || '')) {
    return {
      classification: 'EXCLUDED_FROM_PNL',
      subType: 'TENANT_DEPOSIT',
      isExcluded: true,
      isProfitLoss: false,
      reason: 'Tenant deposit held (owed back to the tenant)',
      pnlAmount: 0,
    };
  }

  // Capital and reserves are the owners' own share, so money put in or taken out is never income or a cost.
  if (!tx.counterAccountId && isCapitalHead(tx)) {
    return {
      classification: 'EXCLUDED_EQUITY',
      subType: tx.subHead || 'CAPITAL_AND_RESERVES',
      isExcluded: true,
      isProfitLoss: false,
      reason: 'Capital and reserves (Balance Sheet)',
      pnlAmount: 0,
    };
  }

  // 2. Internal Transfers between Bank/Cash Accounts
  if (
    tx.transactionType === 'TRANSFER' ||
    Boolean(tx.counterAccountId) ||
    tx.categoryId?.type === 'TRANSFER'
  ) {
    return {
      classification: 'EXCLUDED_TRANSFER',
      subType: 'INTERNAL_ACCOUNT_TRANSFER',
      isExcluded: true,
      isProfitLoss: false,
      reason: 'Internal transfer between company accounts (Balance Sheet liquidity movement)',
      pnlAmount: 0,
    };
  }

  const headLower = (tx.head || '').toLowerCase().trim();
  const subHeadLower = (tx.subHead || '').toLowerCase().trim();
  const narrationLower = (tx.narration || '').toLowerCase().trim();

  // 3. Balance Sheet Loan & Financing Liability Movements
  // Rent receipts and mortgage payments with a recorded split are already known,
  // so a word in the tenant's or lender's name must not turn them into a loan.
  const isKnownRent =
    tx.transactionType === 'INCOME' && (subHeadLower === 'rent' || Boolean(tx.categoryId?.isRentalHead));
  const hasMortgageSplit =
    tx.transactionType === 'MORTGAGE_PAYMENT' &&
    (mortgagePaymentMap.has(String(tx._id)) || mortgagePaymentMap.has(String(tx.voucherNo)));
  // Interest charged by a card or lender is a cost, although the lender's name is in the details.
  const isBankCharge = headLower === 'admin expenses' && subHeadLower === 'bank charges';
  const isLoanIdentified =
    headLower === 'loan' ||
    tx.categoryId?.type === 'LIABILITY_LOAN' ||
    (!isKnownRent && !hasMortgageSplit && (LOAN_PATTERN.test(subHeadLower) || (!isBankCharge && LOAN_PATTERN.test(narrationLower))));

  if (isLoanIdentified) {
    return {
      classification: 'EXCLUDED_LOAN',
      subType: tx.subHead || 'LOAN_MOVEMENT',
      isExcluded: true,
      isProfitLoss: false,
      reason: 'Loan proceeds received or loan principal repaid (Balance Sheet liability)',
      pnlAmount: 0,
    };
  }

  // 4. Balance Sheet Capital Expenditure & Asset Purchases
  const isCapexIdentified =
    headLower === 'property purchase' ||
    tx.transactionType === 'CAPITAL_ADJUSTMENT' ||
    tx.categoryId?.type === 'CAPITAL_EXPENDITURE' ||
    subHeadLower.includes('auction deposit') ||
    narrationLower.includes('auction deposit');

  if (isCapexIdentified) {
    return {
      classification: 'EXCLUDED_CAPITAL',
      subType: tx.subHead || 'PROPERTY_CAPEX',
      isExcluded: true,
      isProfitLoss: false,
      reason: 'Property purchase deposit or asset capitalisation (Balance Sheet asset value)',
      pnlAmount: 0,
    };
  }

  // 5. Drawings / Cash Floats / Security Deposits Return (e.g. Alsop Auction return)
  if (subHeadLower === 'alsop' || subHeadLower === 'cash withdrawal') {
    return {
      classification: 'EXCLUDED_FROM_PNL',
      subType: tx.subHead,
      isExcluded: true,
      isProfitLoss: false,
      reason: 'Auction deposit return or petty cash float movement (Excluded from P&L)',
      pnlAmount: 0,
    };
  }

  // 6. Mortgage Payments (Extract exact Interest vs Principal split)
  if (tx.transactionType === 'MORTGAGE_PAYMENT' || tx.mortgageId) {
    const linkedPayment =
      mortgagePaymentMap.get(String(tx._id)) ||
      mortgagePaymentMap.get(String(tx.voucherNo));

    if (linkedPayment) {
      const interestPart = round2(linkedPayment.interestAmount || 0);
      const principalPart = round2(linkedPayment.principalAmount || 0);
      const feePart = round2(linkedPayment.feeAmount || 0);

      return {
        classification: 'FINANCE_COST',
        subType: tx.subHead || 'MORTGAGE_INTEREST',
        isExcluded: false,
        isProfitLoss: true,
        reason: 'Mortgage payment interest component (P&L finance cost)',
        pnlAmount: interestPart,
        operatingFeeAmount: feePart,
        principalAmountExcluded: principalPart,
      };
    }

    // SPV Company mortgages without split records (e.g. direct bank imported statements)
    // SPV property company mortgages are interest-only facilities
    if (headLower === 'interest expenses' || tx.categoryId?.type === 'FINANCE_COST') {
      return {
        classification: 'FINANCE_COST',
        subType: tx.subHead || 'MORTGAGE_INTEREST',
        isExcluded: false,
        isProfitLoss: true,
        reason: 'Mortgage interest payment (Interest-only facility)',
        pnlAmount: round2(tx.amount),
      };
    }
  }

  // 7. Finance Costs (Interest Expenses)
  if (
    headLower === 'interest expenses' ||
    (tx.direction !== 'IN' && /^(mortgage |loan )?interest( expenses)?$/i.test(String(tx.subHead || '').trim())) ||
    tx.categoryId?.type === 'FINANCE_COST'
  ) {
    return {
      classification: 'FINANCE_COST',
      subType: tx.subHead || 'INTEREST_EXPENSE',
      isExcluded: false,
      isProfitLoss: true,
      reason: 'Finance cost / Property loan interest',
      pnlAmount: round2(tx.amount),
    };
  }

  // Corporation Tax is paid out of profit. It is not a running cost, so it has its own line below profit.
  if (isCorporationTax(tx)) {
    return {
      classification: 'CORPORATION_TAX',
      subType: tx.subHead || 'CORPORATION_TAX',
      isExcluded: false,
      isProfitLoss: true,
      reason: 'Corporation Tax, shown below profit before tax',
      pnlAmount: round2(tx.direction === 'IN' ? -tx.amount : tx.amount),
    };
  }

  // 8. Operating Income
  if (
    headLower === 'income' ||
    tx.categoryId?.type === 'INCOME' ||
    (tx.transactionType === 'INCOME' && tx.direction === 'IN')
  ) {
    const isRent =
      subHeadLower === 'rent' ||
      tx.categoryId?.isRentalHead ||
      Boolean(tx.propertyId);

    return {
      classification: 'INCOME',
      subType: isRent ? 'RENTAL_INCOME' : tx.subHead || 'OTHER_INCOME',
      isExcluded: false,
      isProfitLoss: true,
      reason: isRent ? 'Rental revenue' : 'Other operating business income',
      pnlAmount: round2(tx.amount),
    };
  }

  // 9. Operating Expenses (Admin Expenses)
  if (
    headLower === 'admin expenses' ||
    tx.categoryId?.type === 'OPERATING_EXPENSE' ||
    (tx.transactionType === 'EXPENSE' && tx.direction === 'OUT')
  ) {
    return {
      classification: 'OPERATING_EXPENSE',
      subType: tx.subHead || tx.categoryId?.name || 'ADMIN_EXPENSE',
      isExcluded: false,
      isProfitLoss: true,
      reason: 'General or property operating expense',
      pnlAmount: round2(tx.amount),
    };
  }

  // 10. Ambiguous or Uncategorized Transaction -> Flag for review
  return {
    classification: 'NEEDS_REVIEW',
    subType: 'UNCLASSIFIED',
    isExcluded: true,
    isProfitLoss: false,
    reason: 'Transaction lacks clear nominal head or contains conflicting direction and type',
    pnlAmount: 0,
  };
}

/**
 * Robust date parser supporting UK tax year (6 Apr - 5 Apr) and standard financial presets.
 * Also computes previous equivalent period for period-over-period comparison.
 */
export function parsePnLDateRange(datePreset = 'THIS_YEAR', startDate, endDate, taxYear) {
  const now = new Date();
  const curYear = now.getUTCFullYear();
  const curMonth = now.getUTCMonth(); // 0-indexed

  let periodStart = null;
  let periodEnd = null;
  let previousStart = null;
  let previousEnd = null;
  let periodLabel = '';
  let previousLabel = '';

  switch (datePreset) {
    case 'THIS_MONTH': {
      periodStart = new Date(Date.UTC(curYear, curMonth, 1, 0, 0, 0, 0));
      periodEnd = new Date(Date.UTC(curYear, curMonth + 1, 0, 23, 59, 59, 999));
      periodLabel = periodStart.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });

      // Previous Month
      previousStart = new Date(Date.UTC(curYear, curMonth - 1, 1, 0, 0, 0, 0));
      previousEnd = new Date(Date.UTC(curYear, curMonth, 0, 23, 59, 59, 999));
      previousLabel = previousStart.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
      break;
    }

    case 'LAST_MONTH': {
      periodStart = new Date(Date.UTC(curYear, curMonth - 1, 1, 0, 0, 0, 0));
      periodEnd = new Date(Date.UTC(curYear, curMonth, 0, 23, 59, 59, 999));
      periodLabel = periodStart.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });

      // Month before last
      previousStart = new Date(Date.UTC(curYear, curMonth - 2, 1, 0, 0, 0, 0));
      previousEnd = new Date(Date.UTC(curYear, curMonth - 1, 0, 23, 59, 59, 999));
      previousLabel = previousStart.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
      break;
    }

    case 'THIS_QUARTER': {
      const qNum = Math.floor(curMonth / 3);
      periodStart = new Date(Date.UTC(curYear, qNum * 3, 1, 0, 0, 0, 0));
      periodEnd = new Date(Date.UTC(curYear, (qNum + 1) * 3, 0, 23, 59, 59, 999));
      periodLabel = `Q${qNum + 1} ${curYear}`;

      // Previous Quarter
      const prevQYear = qNum === 0 ? curYear - 1 : curYear;
      const prevQNum = qNum === 0 ? 3 : qNum - 1;
      previousStart = new Date(Date.UTC(prevQYear, prevQNum * 3, 1, 0, 0, 0, 0));
      previousEnd = new Date(Date.UTC(prevQYear, (prevQNum + 1) * 3, 0, 23, 59, 59, 999));
      previousLabel = `Q${prevQNum + 1} ${prevQYear}`;
      break;
    }

    case 'THIS_YEAR': {
      periodStart = new Date(Date.UTC(curYear, 0, 1, 0, 0, 0, 0));
      periodEnd = new Date(Date.UTC(curYear, 11, 31, 23, 59, 59, 999));
      periodLabel = `Calendar Year ${curYear}`;

      // Previous Calendar Year
      previousStart = new Date(Date.UTC(curYear - 1, 0, 1, 0, 0, 0, 0));
      previousEnd = new Date(Date.UTC(curYear - 1, 11, 31, 23, 59, 59, 999));
      previousLabel = `Calendar Year ${curYear - 1}`;
      break;
    }

    case 'LAST_YEAR': {
      periodStart = new Date(Date.UTC(curYear - 1, 0, 1, 0, 0, 0, 0));
      periodEnd = new Date(Date.UTC(curYear - 1, 11, 31, 23, 59, 59, 999));
      periodLabel = `Calendar Year ${curYear - 1}`;

      previousStart = new Date(Date.UTC(curYear - 2, 0, 1, 0, 0, 0, 0));
      previousEnd = new Date(Date.UTC(curYear - 2, 11, 31, 23, 59, 59, 999));
      previousLabel = `Calendar Year ${curYear - 2}`;
      break;
    }

    case 'FINANCIAL_YEAR': {
      // Company Financial Year runs from 1 February to 31 January
      let startYear;
      if (taxYear && taxYear.includes('-')) {
        startYear = parseInt(taxYear.split('-')[0], 10);
      } else {
        // In January (month 0), the active 1 Feb – 31 Jan year started in the previous calendar year
        startYear = curMonth === 0 ? curYear - 1 : curYear;
      }

      periodStart = new Date(Date.UTC(startYear, 1, 1, 0, 0, 0, 0)); // 1 Feb
      periodEnd = new Date(Date.UTC(startYear + 1, 1, 0, 23, 59, 59, 999)); // 31 Jan
      periodLabel = `Financial Year ${startYear}/${startYear + 1} (1 Feb – 31 Jan)`;

      previousStart = new Date(Date.UTC(startYear - 1, 1, 1, 0, 0, 0, 0));
      previousEnd = new Date(Date.UTC(startYear, 1, 0, 23, 59, 59, 999));
      previousLabel = `Financial Year ${startYear - 1}/${startYear} (1 Feb – 31 Jan)`;
      break;
    }

    case 'UK_TAX_YEAR': {
      // Standard UK Tax Year runs from 6 April to 5 April
      let startYear;
      if (taxYear && taxYear.includes('-')) {
        startYear = parseInt(taxYear.split('-')[0], 10);
      } else {
        // If current date is before 6 April, tax year started last year
        startYear = curMonth < 3 || (curMonth === 3 && now.getUTCDate() < 6) ? curYear - 1 : curYear;
      }

      periodStart = new Date(Date.UTC(startYear, 3, 6, 0, 0, 0, 0)); // 6 April
      periodEnd = new Date(Date.UTC(startYear + 1, 3, 5, 23, 59, 59, 999)); // 5 April
      periodLabel = `UK Tax Year ${startYear}/${startYear + 1} (6 Apr – 5 Apr)`;

      previousStart = new Date(Date.UTC(startYear - 1, 3, 6, 0, 0, 0, 0));
      previousEnd = new Date(Date.UTC(startYear, 3, 5, 23, 59, 59, 999));
      previousLabel = `UK Tax Year ${startYear - 1}/${startYear} (6 Apr – 5 Apr)`;
      break;
    }

    case 'CUSTOM': {
      if (startDate) {
        periodStart = new Date(startDate);
        periodStart.setUTCHours(0, 0, 0, 0);
      }
      if (endDate) {
        periodEnd = new Date(endDate);
        periodEnd.setUTCHours(23, 59, 59, 999);
      }

      const sLabel = periodStart ? periodStart.toISOString().slice(0, 10) : 'Start';
      const eLabel = periodEnd ? periodEnd.toISOString().slice(0, 10) : 'Present';
      periodLabel = `Custom: ${sLabel} to ${eLabel}`;

      if (periodStart && periodEnd) {
        const durationMs = periodEnd.getTime() - periodStart.getTime();
        previousEnd = new Date(periodStart.getTime() - 1);
        previousStart = new Date(previousEnd.getTime() - durationMs);
        // Months differ in length, so December is compared with 1 to 30 November, not with 31 days.
        [previousStart, previousEnd] = monthBefore(periodStart, periodEnd) || [previousStart, previousEnd];
        previousLabel = `Preceding period (${previousStart.toISOString().slice(0, 10)} to ${previousEnd.toISOString().slice(0, 10)})`;
      }
      break;
    }

    case 'ALL':
    default: {
      periodStart = null;
      periodEnd = null;
      periodLabel = 'All Recorded Financial History';
      previousStart = null;
      previousEnd = null;
      previousLabel = 'N/A';
      break;
    }
  }

  return {
    periodStart,
    periodEnd,
    previousStart,
    previousEnd,
    periodLabel,
    previousLabel,
  };
}

/**
 * Core Profit and Loss Calculation Engine
 */
export async function calculateProfitAndLoss({
  companyId,
  propertyId = null,
  datePreset = 'THIS_YEAR',
  startDate = null,
  endDate = null,
  taxYear = null,
  includeComparison = true,
}) {
  if (!companyId) {
    throw new Error('companyId is required for Profit and Loss calculation');
  }

  const {
    periodStart,
    periodEnd,
    previousStart,
    previousEnd,
    periodLabel,
    previousLabel,
  } = parsePnLDateRange(datePreset, startDate, endDate, taxYear);

  // 1. Fetch properties, mortgage payments, primary transactions, and optional previous transactions in parallel
  const propertyFilter = { companyId, isActive: true };
  if (propertyId) {
    propertyFilter._id = propertyId;
  }

  const shouldCompare = Boolean(includeComparison && previousStart && previousEnd);
  const mortgagePaymentFilter = { companyId, status: { $ne: 'VOID' }, isDeleted: { $ne: true } };
  // Reach back over the comparison period too, so its mortgage payments are also split.
  const mortgageStart = shouldCompare ? previousStart : periodStart;
  if (mortgageStart && periodEnd) {
    mortgagePaymentFilter.paymentDate = { $gte: mortgageStart, $lte: periodEnd };
  } else if (mortgageStart) {
    mortgagePaymentFilter.paymentDate = { $gte: mortgageStart };
  } else if (periodEnd) {
    mortgagePaymentFilter.paymentDate = { $lte: periodEnd };
  }

  const txQuery = {
    companyId,
    status: 'POSTED',
    isDeleted: { $ne: true },
  };
  if (propertyId) {
    txQuery.propertyId = propertyId;
  }
  if (periodStart && periodEnd) {
    txQuery.transactionDate = { $gte: periodStart, $lte: periodEnd };
  } else if (periodStart) {
    txQuery.transactionDate = { $gte: periodStart };
  } else if (periodEnd) {
    txQuery.transactionDate = { $lte: periodEnd };
  }

  const prevTxQuery = shouldCompare
    ? {
        companyId,
        status: 'POSTED',
        isDeleted: { $ne: true },
        transactionDate: { $gte: previousStart, $lte: previousEnd },
        ...(propertyId ? { propertyId } : {}),
      }
    : null;

  const [properties, mortgagePayments, transactions, prevTransactions] = await Promise.all([
    Property.find(propertyFilter)
      .select('_id name title addressLine1 postcode purchasePrice currentValuation')
      .lean(),
    MortgagePayment.find(mortgagePaymentFilter)
      .select('transactionId paymentReference interestAmount principalAmount feeAmount totalAmountPaid')
      .lean(),
    Transaction.find(txQuery)
      .sort({ transactionDate: 1, createdAt: 1 })
      .populate('propertyId', 'name title addressLine1 postcode')
      .populate('categoryId', 'name type isRentalHead')
      .populate('accountId', 'name bankName accountType')
      .lean(),
    prevTxQuery
      ? Transaction.find(prevTxQuery)
          .select('amount direction gvKind transactionType voucherNo mortgageId head subHead narration accountingClassification transactionDate propertyId categoryId counterAccountId periodMonth')
          .populate('categoryId', 'name type isRentalHead')
          .lean()
      : Promise.resolve(null),
  ]);

  const propertyMap = new Map();
  properties.forEach((p) => {
    propertyMap.set(String(p._id), {
      _id: p._id,
      name: p.title || p.name || p.addressLine1 || 'Property',
      postcode: p.postcode || '',
    });
  });

  const mortgagePaymentMap = new Map();
  mortgagePayments.forEach((mp) => {
    if (mp.transactionId) {
      mortgagePaymentMap.set(String(mp.transactionId), mp);
    }
    if (mp.paymentReference) {
      mortgagePaymentMap.set(String(mp.paymentReference), mp);
    }
  });

  // 4. Process Classification & Categorized Buckets
  const incomeCategories = new Map();
  const operatingExpenseCategories = new Map();
  const financeCostCategories = new Map();
  const corporationTaxCategories = new Map();
  const excludedItems = new Map();
  const unclassifiedList = [];

  let totalIncome = 0;
  let totalOperatingExpenses = 0;
  let totalFinanceCosts = 0;
  let totalCorporationTax = 0;
  let totalExcluded = 0;

  // Monthly buckets for visual charts
  const monthlyBuckets = new Map();

  // Per-property buckets
  const propertyBuckets = new Map();
  properties.forEach((p) => {
    propertyBuckets.set(String(p._id), {
      propertyId: p._id,
      name: p.title || p.name || p.addressLine1,
      postcode: p.postcode || '',
      rentalIncome: 0,
      otherIncome: 0,
      totalIncome: 0,
      operatingExpenses: 0,
      financeCosts: 0,
      corporationTax: 0,
      totalExpenses: 0,
      netProfit: 0,
      isProfit: true,
      profitMargin: 0,
      transactionCount: 0,
    });
  });

  // Company unallocated bucket (for expenses not linked to a specific property)
  const companyUnallocated = {
    propertyId: null,
    name: 'Unallocated Company / Portfolio Operations',
    postcode: '',
    rentalIncome: 0,
    otherIncome: 0,
    totalIncome: 0,
    operatingExpenses: 0,
    financeCosts: 0,
    corporationTax: 0,
    totalExpenses: 0,
    netProfit: 0,
    isProfit: true,
    profitMargin: 0,
    transactionCount: 0,
  };

  // Helper to record monthly data
  const recordMonthly = (date, inc, opex, fin, tax = 0) => {
    if (!date) return;
    const d = new Date(date);
    const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    if (!monthlyBuckets.has(key)) {
      monthlyBuckets.set(key, {
        month: key,
        monthLabel: d.toLocaleDateString('en-GB', { month: 'short', year: 'numeric' }).replace('Sept', 'Sep'),
        year: d.getUTCFullYear(),
        monthNum: d.getUTCMonth() + 1,
        income: 0,
        operatingExpenses: 0,
        financeCosts: 0,
        corporationTax: 0,
        totalExpenses: 0,
        netProfit: 0,
        isProfit: true,
      });
    }
    const b = monthlyBuckets.get(key);
    b.income = round2(b.income + inc);
    b.operatingExpenses = round2(b.operatingExpenses + opex);
    b.financeCosts = round2(b.financeCosts + fin);
    b.corporationTax = round2(b.corporationTax + tax);
    b.totalExpenses = round2(b.operatingExpenses + b.financeCosts + b.corporationTax);
    const net = round2(b.income - b.totalExpenses);
    b.netProfit = net;
    b.isProfit = net >= 0;
  };

  // Process Transactions
  transactions.forEach((tx) => {
    const classification = classifyTransaction(tx, mortgagePaymentMap);
    const amount = round2(classification.pnlAmount);
    const propKey = tx.propertyId?._id ? String(tx.propertyId._id) : null;
    const propBucket = propKey && propertyBuckets.has(propKey)
      ? propertyBuckets.get(propKey)
      : companyUnallocated;

    const rowDetail = {
      _id: tx._id,
      date: tx.transactionDate,
      voucherNo: tx.voucherNo,
      narration: tx.narration,
      reference: tx.reference,
      head: tx.head || '',
      subHead: tx.subHead || '',
      categoryName: tx.categoryId?.name || tx.subHead || tx.head || tx.transactionType,
      accountName: accountLabel(tx),
      amount: round2(tx.amount),
      pnlAmount: amount, // the part counted in the profit and loss, for example only the interest of a mortgage payment
      direction: tx.direction,
      transactionType: tx.transactionType,
      propertyName: tx.propertyId?.name || tx.propertyId?.title || tx.propertyId?.addressLine1 || '-',
      propertyId: tx.propertyId?._id || null,
      classification: classification.classification,
      reason: classification.reason,
    };

    if (classification.classification === 'INCOME') {
      totalIncome = round2(totalIncome + amount);
      const catKey = tx.subHead || tx.categoryId?.name || 'General Income';
      if (!incomeCategories.has(catKey)) {
        incomeCategories.set(catKey, {
          category: catKey,
          head: tx.head || 'Income',
          total: 0,
          count: 0,
          transactions: [],
        });
      }
      const c = incomeCategories.get(catKey);
      c.total = round2(c.total + amount);
      c.count += 1;
      c.transactions.push(rowDetail);

      // Property aggregation
      if (classification.subType === 'RENTAL_INCOME') {
        propBucket.rentalIncome = round2(propBucket.rentalIncome + amount);
      } else {
        propBucket.otherIncome = round2(propBucket.otherIncome + amount);
      }
      propBucket.totalIncome = round2(propBucket.totalIncome + amount);
      propBucket.transactionCount += 1;

      // Monthly aggregation
      recordMonthly(tx.transactionDate, amount, 0, 0);
    } else if (classification.classification === 'OPERATING_EXPENSE') {
      totalOperatingExpenses = round2(totalOperatingExpenses + amount);
      const catKey = tx.subHead || tx.categoryId?.name || 'General Expense';
      if (!operatingExpenseCategories.has(catKey)) {
        operatingExpenseCategories.set(catKey, {
          category: catKey,
          head: tx.head || 'Admin Expenses',
          total: 0,
          count: 0,
          transactions: [],
        });
      }
      const c = operatingExpenseCategories.get(catKey);
      c.total = round2(c.total + amount);
      c.count += 1;
      c.transactions.push(rowDetail);

      propBucket.operatingExpenses = round2(propBucket.operatingExpenses + amount);
      propBucket.totalExpenses = round2(propBucket.totalExpenses + amount);
      propBucket.transactionCount += 1;

      recordMonthly(tx.transactionDate, 0, amount, 0);
    } else if (classification.classification === 'FINANCE_COST') {
      totalFinanceCosts = round2(totalFinanceCosts + amount);
      const catKey = tx.subHead || tx.propertyId?.name || 'Mortgage Interest';
      if (!financeCostCategories.has(catKey)) {
        financeCostCategories.set(catKey, {
          category: catKey,
          head: tx.head || 'Interest Expenses',
          total: 0,
          count: 0,
          transactions: [],
        });
      }
      const c = financeCostCategories.get(catKey);
      c.total = round2(c.total + amount);
      c.count += 1;
      c.transactions.push(rowDetail);

      // Also record fee component if split from mortgage payment
      if (classification.operatingFeeAmount && classification.operatingFeeAmount > 0) {
        const fee = classification.operatingFeeAmount;
        totalOperatingExpenses = round2(totalOperatingExpenses + fee);
        propBucket.operatingExpenses = round2(propBucket.operatingExpenses + fee);
        propBucket.totalExpenses = round2(propBucket.totalExpenses + fee);
        const feeKey = 'Mortgage Fees & Lender Charges';
        if (!operatingExpenseCategories.has(feeKey)) {
          operatingExpenseCategories.set(feeKey, {
            category: feeKey,
            head: 'Admin Expenses',
            total: 0,
            count: 0,
            transactions: [],
          });
        }
        const feeCategory = operatingExpenseCategories.get(feeKey);
        feeCategory.total = round2(feeCategory.total + fee);
        feeCategory.count += 1;
        feeCategory.transactions.push({ ...rowDetail, amount: fee, pnlAmount: fee });
      }

      // Also record principal component if split from mortgage payment (balance sheet liability reduction)
      if (classification.principalAmountExcluded && classification.principalAmountExcluded > 0) {
        totalExcluded = round2(totalExcluded + classification.principalAmountExcluded);
        const reasonKey = 'EXCLUDED_PRINCIPAL';
        if (!excludedItems.has(reasonKey)) {
          excludedItems.set(reasonKey, {
            classification: reasonKey,
            reason: 'Mortgage principal repayment component (Balance sheet liability reduction, excluded from P&L)',
            total: 0,
            count: 0,
            transactions: [],
          });
        }
        const e = excludedItems.get(reasonKey);
        e.total = round2(e.total + classification.principalAmountExcluded);
        e.count += 1;
        e.transactions.push({
          ...rowDetail,
          amount: classification.principalAmountExcluded,
          reason: 'Mortgage principal repayment',
        });
      }

      propBucket.financeCosts = round2(propBucket.financeCosts + amount);
      propBucket.totalExpenses = round2(propBucket.totalExpenses + amount);
      propBucket.transactionCount += 1;

      recordMonthly(tx.transactionDate, 0, classification.operatingFeeAmount || 0, amount);
    } else if (classification.classification === 'CORPORATION_TAX') {
      totalCorporationTax = round2(totalCorporationTax + amount);
      const catKey = tx.subHead || tx.categoryId?.name || 'Corporation Tax';
      if (!corporationTaxCategories.has(catKey)) {
        corporationTaxCategories.set(catKey, { category: catKey, head: tx.head || '', total: 0, count: 0, transactions: [] });
      }
      const c = corporationTaxCategories.get(catKey);
      c.total = round2(c.total + amount);
      c.count += 1;
      c.transactions.push(rowDetail);

      propBucket.corporationTax = round2(propBucket.corporationTax + amount);
      propBucket.totalExpenses = round2(propBucket.totalExpenses + amount);
      propBucket.transactionCount += 1;

      recordMonthly(tx.transactionDate, 0, 0, 0, amount);
    } else if (classification.classification === 'NEEDS_REVIEW') {
      unclassifiedList.push(rowDetail);
    } else {
      // Excluded from P&L (Balance Sheet loan, capital capex, principal repayment, transfer)
      totalExcluded = round2(totalExcluded + (tx.amount || 0));
      const reasonKey = classification.classification;
      if (!excludedItems.has(reasonKey)) {
        excludedItems.set(reasonKey, {
          classification: reasonKey,
          reason: classification.reason,
          total: 0,
          count: 0,
          transactions: [],
        });
      }
      const e = excludedItems.get(reasonKey);
      e.total = round2(e.total + tx.amount);
      e.count += 1;
      e.transactions.push(rowDetail);
    }
  });

  // Finalize Property Profitability Calculations
  const propertyProfitabilityList = Array.from(propertyBuckets.values()).map((p) => {
    const net = round2(p.totalIncome - p.totalExpenses);
    const isProf = net >= 0;
    const margin = p.totalIncome > 0 ? round2((net / p.totalIncome) * 100) : 0;
    return {
      ...p,
      netProfit: net,
      isProfit: isProf,
      profitMargin: margin,
    };
  });

  // Calculate Company Unallocated
  const unallocNet = round2(companyUnallocated.totalIncome - companyUnallocated.totalExpenses);
  companyUnallocated.netProfit = unallocNet;
  companyUnallocated.isProfit = unallocNet >= 0;
  companyUnallocated.profitMargin = companyUnallocated.totalIncome > 0 ? round2((unallocNet / companyUnallocated.totalIncome) * 100) : 0;

  // 5. Total Expenses & Net Profit Calculations
  const profitBeforeTax = round2(totalIncome - totalOperatingExpenses - totalFinanceCosts);
  const totalExpenses = round2(totalOperatingExpenses + totalFinanceCosts + totalCorporationTax);
  const netResult = round2(totalIncome - totalExpenses);
  const isProfit = netResult >= 0;
  const netProfit = isProfit ? netResult : 0;
  const netLoss = !isProfit ? Math.abs(netResult) : 0;
  const netProfitMargin = totalIncome > 0 ? round2((netResult / totalIncome) * 100) : 0;

  // 6. Comparative Calculation for Previous Period
  let comparison = null;
  if (prevTransactions) {
    try {

      let prevInc = 0;
      let prevOpex = 0;
      let prevFin = 0;
      let prevTax = 0;

      prevTransactions.forEach((tx) => {
        const cls = classifyTransaction(tx, mortgagePaymentMap);
        if (cls.classification === 'INCOME') {
          prevInc = round2(prevInc + cls.pnlAmount);
        } else if (cls.classification === 'OPERATING_EXPENSE') {
          prevOpex = round2(prevOpex + cls.pnlAmount);
        } else if (cls.classification === 'FINANCE_COST') {
          prevFin = round2(prevFin + cls.pnlAmount);
          prevOpex = round2(prevOpex + (cls.operatingFeeAmount || 0));
        } else if (cls.classification === 'CORPORATION_TAX') {
          prevTax = round2(prevTax + cls.pnlAmount);
        }
      });

      const prevExp = round2(prevOpex + prevFin + prevTax);
      const prevNet = round2(prevInc - prevExp);

      const incomeDelta = round2(totalIncome - prevInc);
      const incomeDeltaPct = prevInc > 0 ? round2((incomeDelta / prevInc) * 100) : 0;
      const expenseDelta = round2(totalExpenses - prevExp);
      const expenseDeltaPct = prevExp > 0 ? round2((expenseDelta / prevExp) * 100) : 0;
      const netDelta = round2(netResult - prevNet);
      const netDeltaPct = prevNet !== 0 ? round2((netDelta / Math.abs(prevNet)) * 100) : 0;

      comparison = {
        previousPeriodLabel: previousLabel,
        previousIncome: prevInc,
        previousOperatingExpenses: prevOpex,
        previousFinanceCosts: prevFin,
        previousTotalExpenses: prevExp,
        previousNetProfit: prevNet,
        incomeDelta,
        incomeDeltaPct,
        expenseDelta,
        expenseDeltaPct,
        netDelta,
        netDeltaPct,
      };
    } catch (err) {
      console.error('Error computing previous period P&L:', err);
    }
  }

  // 7. Sort Monthly Trends Chronologically
  const monthlyTrend = Array.from(monthlyBuckets.values()).sort((a, b) =>
    a.month.localeCompare(b.month)
  );

  // Compute Year-to-Date (YTD) running totals
  let runningYtdIncome = 0;
  let runningYtdExpenses = 0;
  let runningYtdNet = 0;

  monthlyTrend.forEach((m) => {
    runningYtdIncome = round2(runningYtdIncome + m.income);
    runningYtdExpenses = round2(runningYtdExpenses + m.totalExpenses);
    runningYtdNet = round2(runningYtdIncome - runningYtdExpenses);
    m.ytdIncome = runningYtdIncome;
    m.ytdExpenses = runningYtdExpenses;
    m.ytdNetProfit = runningYtdNet;
  });

  return {
    companyId,
    propertyId,
    basis: 'CASH',
    basisLabel: 'Cash Basis (Actual Inflows & Outflows)',
    datePreset,
    periodLabel,
    periodStart,
    periodEnd,
    summary: {
      totalIncome,
      operatingExpenses: totalOperatingExpenses,
      financeCosts: totalFinanceCosts,
      profitBeforeTax,
      corporationTax: totalCorporationTax,
      totalExpenses,
      netResult,
      netProfit,
      netLoss,
      isProfit,
      netProfitMargin,
      totalTransactions: transactions.length,
      unclassifiedCount: unclassifiedList.length,
      unclassifiedTotal: round2(unclassifiedList.reduce((sum, u) => sum + (u.amount || 0), 0)),
      totalExcluded,
    },
    comparison,
    breakdown: {
      income: Array.from(incomeCategories.values()).sort((a, b) => b.total - a.total),
      operatingExpenses: Array.from(operatingExpenseCategories.values()).sort((a, b) => b.total - a.total),
      financeCosts: Array.from(financeCostCategories.values()).sort((a, b) => b.total - a.total),
      corporationTax: Array.from(corporationTaxCategories.values()).sort((a, b) => b.total - a.total),
      excluded: Array.from(excludedItems.values()).sort((a, b) => b.total - a.total),
    },
    propertyProfitability: propertyProfitabilityList,
    companyUnallocated: companyUnallocated.transactionCount > 0 ? companyUnallocated : null,
    monthlyTrend,
    unclassifiedList,
  };
}

export default {
  classifyTransaction,
  parsePnLDateRange,
  calculateProfitAndLoss,
};
