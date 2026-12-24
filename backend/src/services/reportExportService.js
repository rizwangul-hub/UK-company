import mongoose from 'mongoose';
import ExcelJS from 'exceljs';
import { friendlyText, plainLabel, shortMonth, writeReportWorkbook, configureReportSheet, gbpNumberFormat, renderReportPdf, reportColors, styleReportBand, styleReportRows } from './reportPresentation.js';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import Transaction from '../models/Transaction.js';
import Account from '../models/Account.js';
import Category from '../models/Category.js';
import Property from '../models/Property.js';
import Unit from '../models/Unit.js';
import Tenant from '../models/Tenant.js';
import Mortgage from '../models/Mortgage.js';
import MortgagePayment from '../models/MortgagePayment.js';
import RentSchedule from '../models/RentSchedule.js';
import RentPayment from '../models/RentPayment.js';
import { accountMovement, round2 } from './ledgerService.js';
import { rentTransactionCondition, unitTransactionCondition } from './ledgerScopes.js';
import { buildAllTenantsLedger, buildPropertyRentLedger, buildTenantLedger } from './rentAccountService.js';
import { renderTenantStatementExcel, renderTenantStatementPdf } from './tenantStatementService.js';
import { escapeRegex } from '../utils/queryHelpers.js';
import { getCompanyById, normalizeCompanyId } from '../config/companies.js';
import { createOfficialLandlordWorkbook } from '../scripts/generateLandlordReportFile.js';
import { buildLandlordStatementData } from './landlordStatementService.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const LOGO_PATH = path.resolve(__dirname, '../assets/logo.png');

/**
 * Resolve dynamic high-resolution company logo
 */
export const getCompanyLogoPath = (companyId) => {
  if (!companyId) return LOGO_PATH;
  const normalized = normalizeCompanyId(companyId);
  const logoMap = {
    'old-street': path.resolve(__dirname, '../assets/logos/OldStreetLogo.png'),
    'best-standard': path.resolve(__dirname, '../assets/logos/BestStandardLogo.png'),
    'sk-hamilton': path.resolve(__dirname, '../assets/logos/SKLogo.png'),
    'homewards': path.resolve(__dirname, '../assets/logos/HomeWardsLogo.png'),
    'mile-end-road': path.resolve(__dirname, '../assets/logos/MileEndLogo.png'),
    'global-standard': path.resolve(__dirname, '../assets/logos/GlobalStandardLogo.png'),
  };
  const targetPath = logoMap[normalized];
  if (targetPath && fs.existsSync(targetPath)) {
    return targetPath;
  }
  return LOGO_PATH;
};

/**
 * Format standard UK date string (DD/MM/YYYY)
 */
export const formatUKDate = (date) => {
  if (!date) return '-';
  const d = new Date(date);
  if (isNaN(d.getTime())) return '-';
  // UTC, because dates are stored at UTC midnight; local time could show the day before or after.
  const day = String(d.getUTCDate()).padStart(2, '0');
  const month = String(d.getUTCMonth() + 1).padStart(2, '0');
  const year = d.getUTCFullYear();
  return `${day}/${month}/${year}`;
};

/**
 * Format monetary amount into GBP string
 */
export const formatGBP = (amount) => {
  const val = Number(amount) || 0;
  if (val < 0) {
    return `-£${Math.abs(val).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  return `£${val.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};

/**
 * Sanitize strings to prevent CSV/Excel formula injection
 */
export const sanitizeCell = (val) => {
  if (val === null || val === undefined) return '';
  const str = String(val).trim();
  if (str === '-') return str; // empty-value placeholder, not a formula
  if (/^[=+\-@\t\r]/.test(str)) {
    return `'${str}`;
  }
  return str;
};

/**
 * Parse date presets or custom start/end dates
 */
export const parseReportingDateRange = (datePreset, startDate, endDate) => {
  const now = new Date();
  let periodStart = null;
  let periodEnd = null;

  switch (datePreset) {
    case 'TODAY': {
      periodStart = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0));
      periodEnd = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999));
      break;
    }
    case 'THIS_WEEK': {
      const day = now.getDay();
      const diff = now.getDate() - day + (day === 0 ? -6 : 1);
      periodStart = new Date(Date.UTC(now.getFullYear(), now.getMonth(), diff, 0, 0, 0));
      periodEnd = new Date();
      break;
    }
    case 'THIS_MONTH': {
      periodStart = new Date(Date.UTC(now.getFullYear(), now.getMonth(), 1, 0, 0, 0));
      periodEnd = new Date(Date.UTC(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999));
      break;
    }
    case 'PREVIOUS_MONTH': {
      periodStart = new Date(Date.UTC(now.getFullYear(), now.getMonth() - 1, 1, 0, 0, 0));
      periodEnd = new Date(Date.UTC(now.getFullYear(), now.getMonth(), 0, 23, 59, 59, 999));
      break;
    }
    case 'THIS_TAX_YEAR':
    case 'CURRENT_FINANCIAL_YEAR': {
      // Standard UK Personal Tax Year: 6 April to 5 April
      const currYear = now.getMonth() >= 3 && (now.getMonth() > 3 || now.getDate() >= 6)
        ? now.getFullYear()
        : now.getFullYear() - 1;
      periodStart = new Date(Date.UTC(currYear, 3, 6, 0, 0, 0));
      periodEnd = new Date(Date.UTC(currYear + 1, 3, 5, 23, 59, 59, 999));
      break;
    }
    case 'CUSTOM': {
      if (startDate) periodStart = new Date(startDate);
      if (endDate) {
        periodEnd = new Date(endDate);
        // UTC, like every other preset, so the server's own time zone cannot cut off the last day.
        periodEnd.setUTCHours(23, 59, 59, 999);
      }
      break;
    }
    case 'ALL':
    default: {
      periodStart = null;
      periodEnd = null;
      break;
    }
  }

  return { periodStart, periodEnd };
};

const notFound = (what) => Object.assign(new Error(`${what} was not found in this company.`), { status: 404 });

/**
 * Core Authoritative Ledger Report Compiler
 * Retrieves and calculates comprehensive ledger data across any scope and filters.
 */
export const buildLedgerReportData = async (filters = {}) => {
  const {
    companyId,
    scope = 'COMPLETE',
    entityId,
    propertyId,
    unitId,
    tenantId,
    mortgageId,
    accountId,
    categoryId,
    transactionType,
    datePreset = 'THIS_MONTH',
    startDate,
    endDate,
    minAmount,
    maxAmount,
    search,
    voucherNo,
    reference,
    status = 'POSTED',
    selectedIds = [],
    includeUnits = true,
  } = filters;

  if (!companyId) {
    throw new Error('companyId is strictly required to compile ledger report data.');
  }

  const companyConfig = getCompanyById(companyId);
  const companyName = companyConfig ? companyConfig.name.toUpperCase() : 'PIXX TECHNOLOGIES UK PROPERTY FINANCE LTD';
  const companyLegalName = companyConfig?.legalName || companyName;
  const companyRegNo = companyConfig?.registrationNo || 'UK-08492014';
  const companyJurisdiction = companyConfig?.jurisdiction || 'England & Wales';

  const { periodStart, periodEnd } = parseReportingDateRange(datePreset, startDate, endDate);

  // Generate unique report reference
  const randomSuffix = Math.floor(1000 + Math.random() * 9000);
  const now = new Date();
  const dateTag = now.toISOString().slice(0, 10).replace(/-/g, '');
  const reportRef = `PIXX-UK-${dateTag}-${randomSuffix}`;

  if (scope === 'TENANT' || scope === 'PROPERTY_RENT') {
    const base = {
      companyId, companyName, companyLegalName, companyRegNo, companyJurisdiction,
      reportRef, scope, datePreset, periodStart, periodEnd, generatedAt: now,
    };
    return buildTenantReportData(base, entityId || tenantId);
  }

  let reportTitle = `${companyName} Financial Ledger`;
  let scopeDescription = 'Complete General Ledger';
  let entityDetails = null;
  let isLiquidity = false;
  let isMortgage = false;
  let openingBalance = 0;

  // Base Transaction Query
  const query = {};
  if (companyId) query.companyId = companyId;
  if (status && status !== 'ALL') {
    query.status = status;
  } else {
    query.status = 'POSTED';
    query.isDeleted = { $ne: true };
  }

  // If specific records selected
  if (Array.isArray(selectedIds) && selectedIds.length > 0) {
    query._id = { $in: selectedIds };
  }

  // 1. Resolve Scope & Target Entity
  switch (scope) {
    case 'ACCOUNT_HEAD': {
      const targetCatId = entityId || categoryId;
      if (targetCatId && targetCatId !== 'ALL_EXPENSES' && targetCatId !== 'ALL_INCOME' && mongoose.Types.ObjectId.isValid(targetCatId)) {
        const catQuery = { _id: targetCatId };
        if (companyId) catQuery.companyId = companyId;
        const cat = await Category.findOne(catQuery).lean();
        if (cat) {
          query.categoryId = cat._id;
          reportTitle = `Account Head: ${cat.name}`;
          scopeDescription = `Category Code: ${cat.code || 'N/A'} · Type: ${cat.type} · Tax Deductible: ${cat.isAllowableTaxDeduction ? 'Yes' : 'No'}`;
          entityDetails = cat;
        } else {
          throw notFound('The selected account head');
        }
      } else if (targetCatId === 'ALL_EXPENSES') {
        query.transactionType = 'EXPENSE';
        reportTitle = 'All Expenses';
        scopeDescription = 'All Nominal Expense Categories Combined';
      } else if (targetCatId === 'ALL_INCOME') {
        query.transactionType = 'INCOME';
        reportTitle = 'All Income';
        scopeDescription = 'All Rental & Sundry Revenue Heads Combined';
      }
      break;
    }

    case 'PROPERTY': {
      const targetPropId = entityId || propertyId;
      if (targetPropId && mongoose.Types.ObjectId.isValid(targetPropId)) {
        const propQuery = { _id: targetPropId };
        if (companyId) propQuery.companyId = companyId;
        const prop = await Property.findOne(propQuery).lean();
        if (prop) {
          query.propertyId = prop._id;
          reportTitle = `Property Ledger: ${prop.name}`;
          scopeDescription = `${prop.addressLine1 || ''}, ${prop.city || 'London'} ${prop.postcode || ''} · Valuation: ${formatGBP(prop.currentValuation || prop.purchasePrice)}`;
          entityDetails = prop;
        } else {
          // The ledger screen also lists units under their property.
          const unit = await Unit.findOne({ _id: targetPropId, companyId }).populate('propertyId', 'name postcode').lean();
          if (!unit) throw notFound('The selected property');
          query.$and = [await unitTransactionCondition(companyId, unit)];
          reportTitle = `Property Ledger: ${unit.unitName}`;
          scopeDescription = `Property: ${unit.propertyId?.name || 'Asset'} (${unit.propertyId?.postcode || ''}) · Target Rent: ${formatGBP(unit.targetRent)}/mo`;
          entityDetails = unit;
        }
      }
      if (unitId && mongoose.Types.ObjectId.isValid(unitId)) {
        query.unitId = unitId;
      }
      break;
    }

    case 'UNIT': {
      const targetUnitId = entityId || unitId;
      if (targetUnitId && mongoose.Types.ObjectId.isValid(targetUnitId)) {
        const unitQuery = { _id: targetUnitId };
        if (companyId) unitQuery.companyId = companyId;
        const unit = await Unit.findOne(unitQuery).populate('propertyId', 'name postcode addressLine1').lean();
        if (unit) {
          query.unitId = unit._id;
          reportTitle = `Unit Ledger: ${unit.unitName}`;
          scopeDescription = `Property: ${unit.propertyId?.name || 'Asset'} (${unit.propertyId?.postcode || ''}) · Target Rent: ${formatGBP(unit.targetRent)}/mo · Status: ${unit.status}`;
          entityDetails = unit;
        } else {
          throw notFound('The selected unit');
        }
      }
      break;
    }

    case 'MORTGAGE': {
      isMortgage = true;
      const targetMtgId = entityId || mortgageId;
      if (targetMtgId && mongoose.Types.ObjectId.isValid(targetMtgId)) {
        const mtgQuery = { _id: targetMtgId };
        if (companyId) mtgQuery.companyId = companyId;
        const mtg = await Mortgage.findOne(mtgQuery).populate('propertyId', 'name postcode').lean();
        if (mtg) {
          query.mortgageId = mtg._id;
          reportTitle = `Mortgage: ${mtg.lenderName} (${mtg.accountReference})`;
          scopeDescription = `Property: ${mtg.propertyId?.name || 'Secured Asset'} · Rate: ${mtg.interestRate}% · Principal Debt: ${formatGBP(mtg.outstandingPrincipalBalance)}`;
          entityDetails = mtg;
        } else {
          throw notFound('The selected mortgage');
        }
      }
      break;
    }

    case 'BANK':
    case 'CASH': {
      isLiquidity = true;
      const targetAccId = entityId || accountId;
      let acc = null;
      if (targetAccId && mongoose.Types.ObjectId.isValid(targetAccId)) {
        const accQuery = { _id: targetAccId };
        if (companyId) accQuery.companyId = companyId;
        acc = await Account.findOne(accQuery).lean();
      } else {
        const accQuery = { accountType: scope, isActive: true };
        if (companyId) accQuery.companyId = companyId;
        acc = await Account.findOne(accQuery).lean();
      }

      if (!acc && targetAccId) throw notFound('The selected account');
      if (!acc) query._id = null; // no such account yet: an empty report, not the whole ledger
      if (acc) {
        query.$or = [{ accountId: acc._id }, { counterAccountId: acc._id }];
        reportTitle = `${acc.accountType === 'CASH' ? 'Cash' : 'Bank'} Statement: ${acc.name}`;
        scopeDescription = `${acc.bankName || 'UK Bank Account'} · Sort Code: ${acc.sortCode || 'N/A'} · Account No: ${acc.accountNumber || 'N/A'}`;
        entityDetails = acc;

        // Calculate authoritative opening balance before periodStart
        let calcOpening = acc.openingBalance || 0;
        if (periodStart) {
          const priorQuery = {
            status: 'POSTED',
            isDeleted: { $ne: true },
            $or: [{ accountId: acc._id }, { counterAccountId: acc._id }],
            transactionDate: { $lt: periodStart },
          };
          if (companyId) priorQuery.companyId = companyId;
          const priorTxs = await Transaction.find(priorQuery).lean();

          calcOpening += priorTxs.reduce((sum, tx) => sum + accountMovement(tx, acc._id), 0);
        }
        openingBalance = round2(calcOpening);
      }
      break;
    }

    case 'RENT': {
      query.transactionType = 'INCOME';
      query.$and = [await rentTransactionCondition(companyId)];
      reportTitle = 'Rent Received';
      scopeDescription = 'Dedicated Tenancy Rent Payments and Collections Log';
      break;
    }

    case 'OTHER_INCOME': {
      query.transactionType = 'INCOME';
      if (entityId === 'ALL_INCOME') {
        reportTitle = 'All Income';
        scopeDescription = 'Rent and other income combined';
      } else if (entityId && mongoose.Types.ObjectId.isValid(entityId)) {
        const incomeHead = await Category.findOne({ _id: entityId, companyId }).lean();
        if (!incomeHead) throw notFound('The selected income head');
        query.categoryId = incomeHead._id;
        reportTitle = `Income: ${incomeHead.name}`;
        scopeDescription = `Category Code: ${incomeHead.code || 'N/A'}`;
      } else {
        query.$nor = [await rentTransactionCondition(companyId)];
        reportTitle = 'Other Income';
        scopeDescription = 'Parking, Utility Recharges & Ancillary Income';
      }
      break;
    }

    case 'TRANSACTION_TYPE': {
      if (transactionType) {
        query.transactionType = transactionType;
        reportTitle = `${plainLabel(transactionType)} Transactions`;
        scopeDescription = 'All accounts and properties';
      }
      break;
    }

    case 'HEAD':
    case 'SUB_HEAD': {
      const headName = filters.head || (scope === 'HEAD' ? entityId : null);
      const subHeadName = filters.subHead || (scope === 'SUB_HEAD' ? entityId : null);
      if (headName && headName !== 'ALL_HEADS') {
        query.head = new RegExp(`^${escapeRegex(headName.trim())}$`, 'i');
      }
      if (subHeadName && subHeadName !== 'ALL_SUBHEADS') {
        query.subHead = new RegExp(`^${escapeRegex(subHeadName.trim())}$`, 'i');
      }
      reportTitle = subHeadName
        ? `Sub Head Ledger: ${subHeadName} (${headName || 'All Heads'})`
        : headName
        ? `Head Ledger: ${headName}`
        : 'Heads & Sub Heads Consolidated Ledger';
      scopeDescription = 'Categorized UK Nominal Ledger';
      break;
    }

    case 'COMPLETE':
    default: {
      reportTitle = 'Complete Ledger';
      scopeDescription = 'All transactions across every account and property';
      break;
    }
  }

  // 2. Apply Date Boundaries
  if (periodStart && periodEnd) {
    query.transactionDate = { $gte: periodStart, $lte: periodEnd };
  } else if (periodStart) {
    query.transactionDate = { $gte: periodStart };
  } else if (periodEnd) {
    query.transactionDate = { $lte: periodEnd };
  }

  // True bank/cash balance after every transaction, worked out before any search or amount filter.
  const balanceAfter = new Map();
  let accountClosingBalance = openingBalance;
  if (isLiquidity && entityDetails) {
    const allTxs = await Transaction.find({
      companyId,
      status: 'POSTED',
      isDeleted: { $ne: true },
      $or: query.$or,
      ...(query.transactionDate && { transactionDate: query.transactionDate }),
    })
      .sort({ transactionDate: 1, createdAt: 1, _id: 1 })
      .select('accountId counterAccountId direction amount')
      .lean();
    for (const tx of allTxs) {
      accountClosingBalance = round2(accountClosingBalance + accountMovement(tx, entityDetails._id));
      balanceAfter.set(String(tx._id), accountClosingBalance);
    }
  }

  // A mortgage report runs on the debt: worked back from today's real balance.
  if (scope === 'MORTGAGE' && entityDetails) {
    const payments = await MortgagePayment.find({
      companyId,
      mortgageId: entityDetails._id,
      status: { $ne: 'VOID' },
      isDeleted: { $ne: true },
      ...(periodStart && { paymentDate: { $gte: periodStart } }),
    })
      .sort({ paymentDate: 1, createdAt: 1 })
      .select('transactionId principalAmount paymentDate')
      .lean();
    openingBalance = round2(
      (entityDetails.outstandingPrincipalBalance || 0) + payments.reduce((sum, p) => sum + (p.principalAmount || 0), 0)
    );
    accountClosingBalance = openingBalance;
    for (const p of payments) {
      if (periodEnd && new Date(p.paymentDate) > periodEnd) break;
      accountClosingBalance = round2(accountClosingBalance - (p.principalAmount || 0));
      balanceAfter.set(String(p.transactionId), accountClosingBalance);
    }
  }
  const isMortgageDebt = scope === 'MORTGAGE' && Boolean(entityDetails);

  // 3. Apply Specific Subsidiary Filters
  if (transactionType && scope !== 'TRANSACTION_TYPE') query.transactionType = transactionType;
  if (propertyId && scope !== 'PROPERTY') query.propertyId = propertyId;
  if (unitId && scope !== 'UNIT') query.unitId = unitId;
  if (tenantId) query.tenantId = tenantId;
  if (mortgageId && scope !== 'MORTGAGE') query.mortgageId = mortgageId;
  if (categoryId && scope !== 'ACCOUNT_HEAD') query.categoryId = categoryId;
  if (accountId && scope !== 'BANK' && scope !== 'CASH') {
    query.$or = [{ accountId }, { counterAccountId: accountId }];
  }

  // Escape user text so characters like "(" or "+" search literally instead of crashing the report.
  if (voucherNo) query.voucherNo = new RegExp(escapeRegex(String(voucherNo).trim()), 'i');
  if (reference) query.reference = new RegExp(escapeRegex(String(reference).trim()), 'i');

  if (minAmount !== undefined && minAmount !== '' && !isNaN(Number(minAmount))) {
    query.amount = query.amount || {};
    query.amount.$gte = Number(minAmount);
  }
  if (maxAmount !== undefined && maxAmount !== '' && !isNaN(Number(maxAmount))) {
    query.amount = query.amount || {};
    query.amount.$lte = Number(maxAmount);
  }

  if (search && String(search).trim()) {
    const sRegex = new RegExp(escapeRegex(String(search).trim()), 'i');
    query.$and = query.$and || [];
    query.$and.push({
      $or: [{ voucherNo: sRegex }, { narration: sRegex }, { reference: sRegex }],
    });
  }

  // 4. Query All Eligible Transactions (No truncation)
  const rawTransactions = await Transaction.find(query)
    .sort({ transactionDate: 1, createdAt: 1, _id: 1 })
    .populate('accountId', 'name bankName accountType sortCode accountNumber')
    .populate('counterAccountId', 'name bankName accountType sortCode accountNumber')
    .populate('categoryId', 'name type code isRentalHead isAllowableTaxDeduction')
    .populate('headId', 'name type code')
    .populate('subHeadId', 'name type code')
    .populate('propertyId', 'name postcode addressLine1 city')
    .populate('unitId', 'unitName unitType')
    .populate('mortgageId', 'lenderName accountReference outstandingPrincipalBalance')
    .lean();

  // Interest / principal / fee split for mortgage payments lives on MortgagePayment.
  const mortgageTxIds = rawTransactions
    .filter((tx) => tx.transactionType === 'MORTGAGE_PAYMENT')
    .map((tx) => tx._id);
  const mortgageSplitByTx = new Map();
  if (mortgageTxIds.length > 0) {
    const splits = await MortgagePayment.find({
      companyId,
      transactionId: { $in: mortgageTxIds },
      status: { $ne: 'VOID' },
      isDeleted: { $ne: true },
    })
      .select('transactionId interestAmount principalAmount feeAmount')
      .lean();
    for (const s of splits) mortgageSplitByTx.set(String(s.transactionId), s);
  }

  // 5. Authoritatively Process Rows & Running Balances
  let runningBalance = openingBalance;
  let totalMoneyIn = 0;
  let totalMoneyOut = 0;
  let totalIncome = 0;
  let totalOperatingExpenses = 0;
  let totalMortgageInterest = 0;
  let totalMortgagePrincipal = 0;
  let totalMortgageFees = 0;

  const categoryMap = new Map();
  const propertyMap = new Map();
  const monthlyMap = new Map();
  const yearlyMap = new Map();

  const entries = rawTransactions.map((tx) => {
    let isInflow = false;
    let isOutflow = false;

    if (isLiquidity && entityDetails) {
      isInflow = accountMovement(tx, entityDetails._id) > 0;
      isOutflow = !isInflow;
    } else if (tx.transactionType === 'TRANSFER' && scope !== 'TRANSACTION_TYPE') {
      // Money moved between the company's own accounts is neither received nor spent.
      isInflow = false;
      isOutflow = false;
    } else {
      isInflow = tx.direction === 'IN' || tx.transactionType === 'INCOME';
      isOutflow = tx.direction === 'OUT' || tx.transactionType === 'EXPENSE' || tx.transactionType === 'MORTGAGE_PAYMENT';
    }

    const moneyIn = isInflow ? tx.amount : 0;
    const moneyOut = isOutflow ? tx.amount : 0;

    totalMoneyIn += moneyIn;
    totalMoneyOut += moneyOut;

    // Running balance computation
    runningBalance = balanceAfter.get(String(tx._id)) ?? round2(runningBalance + moneyIn - moneyOut);

    // Segregate internal transfers vs revenue & operating costs
    const isTransfer = tx.transactionType === 'TRANSFER';
    if (!isTransfer) {
      if (tx.transactionType === 'INCOME') {
        totalIncome += tx.amount;
      } else if (tx.transactionType === 'EXPENSE') {
        totalOperatingExpenses += tx.amount;
      }
    }

    // Mortgage specific component breakdown if attached
    let interestComponent = 0;
    let principalComponent = 0;
    let feeComponent = 0;
    if (tx.transactionType === 'MORTGAGE_PAYMENT') {
      const split = mortgageSplitByTx.get(String(tx._id));
      if (split) {
        interestComponent = split.interestAmount || 0;
        principalComponent = split.principalAmount || 0;
        feeComponent = split.feeAmount || 0;
      } else {
        // No split recorded: treat the whole payment as capital (previous behaviour).
        principalComponent = tx.amount;
      }
      totalMortgageInterest += interestComponent;
      totalMortgagePrincipal += principalComponent;
      totalMortgageFees += feeComponent;
    }

    // Track Category / Nominal Head summary
    const headName = tx.head || tx.headId?.name || (isTransfer ? 'Internal Transfer' : tx.categoryId?.name || tx.transactionType || 'Unclassified');
    const subHeadName = tx.subHead || tx.subHeadId?.name || '';
    // A mortgage payment holds interest, capital and fees, so it is not all "interest".
    const fullCatName = tx.transactionType === 'MORTGAGE_PAYMENT' ? 'Mortgage payments' : headName && subHeadName ? `${headName} · ${subHeadName}` : headName;
    const catType = tx.categoryId?.type || (isTransfer ? 'TRANSFER' : tx.transactionType);

    if (!categoryMap.has(fullCatName)) {
      categoryMap.set(fullCatName, {
        name: fullCatName,
        head: headName,
        subHead: subHeadName,
        type: catType,
        count: 0,
        total: 0,
        moneyIn: 0,
        moneyOut: 0,
      });
    }
    const catStat = categoryMap.get(fullCatName);
    catStat.count += 1;
    catStat.total = round2(catStat.total + tx.amount);
    catStat.moneyIn = round2(catStat.moneyIn + moneyIn);
    catStat.moneyOut = round2(catStat.moneyOut + moneyOut);

    // Track Property & Unit summary
    if (tx.propertyId?.name) {
      const propName = tx.propertyId.name;
      const unitName = tx.unitId?.unitName || '';
      const mapKey = unitName && unitName !== propName ? `${propName} — ${unitName}` : propName;
      if (!propertyMap.has(mapKey)) {
        propertyMap.set(mapKey, {
          name: propName,
          unitName: unitName && unitName !== propName ? unitName : '',
          postcode: tx.propertyId.postcode || '',
          income: 0,
          expense: 0,
          net: 0,
          count: 0,
        });
      }
      const propStat = propertyMap.get(mapKey);
      propStat.count += 1;
      if (isInflow) propStat.income = round2(propStat.income + tx.amount);
      if (isOutflow) propStat.expense = round2(propStat.expense + tx.amount);
      propStat.net = round2(propStat.income - propStat.expense);
    }

    // Track Monthly and Yearly Cashflow
    // Cash flow belongs to the month the money moved, not the month the rent was for.
    let mKey = '';
    if (tx.transactionDate) {
      try {
        mKey = new Date(tx.transactionDate).toISOString().slice(0, 7);
      } catch {
        mKey = 'Unknown';
      }
    } else {
      mKey = 'Unknown';
    }

    const yKey = mKey !== 'Unknown' ? mKey.slice(0, 4) : 'Unknown';

    if (!monthlyMap.has(mKey)) {
      const monthLabel = shortMonth(mKey);
      monthlyMap.set(mKey, {
        month: mKey,
        monthLabel,
        count: 0,
        moneyIn: 0,
        moneyOut: 0,
        net: 0,
      });
    }
    const mStat = monthlyMap.get(mKey);
    mStat.count += 1;
    mStat.moneyIn = round2(mStat.moneyIn + moneyIn);
    mStat.moneyOut = round2(mStat.moneyOut + moneyOut);
    mStat.net = round2(mStat.moneyIn - mStat.moneyOut);

    if (!yearlyMap.has(yKey)) {
      yearlyMap.set(yKey, {
        year: yKey,
        count: 0,
        moneyIn: 0,
        moneyOut: 0,
        net: 0,
      });
    }
    const yStat = yearlyMap.get(yKey);
    yStat.count += 1;
    yStat.moneyIn = round2(yStat.moneyIn + moneyIn);
    yStat.moneyOut = round2(yStat.moneyOut + moneyOut);
    yStat.net = round2(yStat.moneyIn - yStat.moneyOut);

    return {
      _id: tx._id,
      date: tx.transactionDate,
      periodMonth: tx.periodMonth || '-',
      voucherNo: tx.voucherNo,
      reference: tx.reference || '-',
      narration: isTransfer && !isInflow && !isOutflow
        ? `${tx.narration} (${formatGBP(tx.amount)} between own accounts)`
        : tx.narration,
      transactionType: tx.transactionType,
      head: tx.head || tx.headId?.name || '',
      subHead: tx.subHead || tx.subHeadId?.name || '',
      categoryName: fullCatName || tx.categoryId?.name || tx.transactionType || 'Unclassified',
      categoryCode: tx.categoryId?.code || '-',
      categoryType: catType,
      propertyName: tx.propertyId?.name || '-',
      propertyPostcode: tx.propertyId?.postcode || '',
      unitName: tx.unitId?.unitName || '-',
      tenantName: tx.tenantId?.fullName || '-',
      accountName: tx.accountId?.name || '-',
      counterAccountName: tx.counterAccountId?.name || '-',
      direction: tx.direction,
      amount: round2(tx.amount),
      moneyIn: round2(moneyIn),
      moneyOut: round2(moneyOut),
      interestComponent: round2(interestComponent),
      principalComponent: round2(principalComponent),
      feeComponent: round2(feeComponent),
      runningBalance: round2(runningBalance),
      status: tx.status,
    };
  });

  const closingBalance = isLiquidity || isMortgageDebt ? accountClosingBalance : round2(runningBalance);
  const netCashMovement = round2(totalMoneyIn - totalMoneyOut);

  // Format date range label
  let periodLabel = 'All Recorded History';
  if (periodStart && periodEnd) {
    periodLabel = `${formatUKDate(periodStart)} – ${formatUKDate(periodEnd)}`;
  } else if (periodStart) {
    periodLabel = `From ${formatUKDate(periodStart)}`;
  } else if (periodEnd) {
    periodLabel = `Up to ${formatUKDate(periodEnd)}`;
  }
  if (isLiquidity && entries.length < balanceAfter.size) periodLabel += ' (filtered rows)';

  return {
    companyId,
    companyName,
    companyLegalName,
    companyRegNo,
    companyJurisdiction,
    reportRef,
    reportTitle,
    scope,
    scopeDescription,
    periodLabel,
    datePreset,
    periodStart,
    periodEnd,
    entityDetails,
    isLiquidity,
    isMortgage,
    isMortgageDebt,
    generatedAt: now,
    summary: {
      transactionCount: entries.length,
      openingBalance: round2(openingBalance),
      totalMoneyIn: round2(totalMoneyIn),
      totalMoneyOut: round2(totalMoneyOut),
      totalIncome: round2(totalIncome),
      totalOperatingExpenses: round2(totalOperatingExpenses),
      totalMortgageInterest: round2(totalMortgageInterest),
      totalMortgagePrincipal: round2(totalMortgagePrincipal),
      totalMortgageFees: round2(totalMortgageFees),
      netCashMovement,
      closingBalance,
    },
    categoryBreakdown: Array.from(categoryMap.values()).sort((a, b) => b.total - a.total),
    propertyBreakdown: Array.from(propertyMap.values()).sort((a, b) => b.income - a.income),
    monthlyBreakdown: Array.from(monthlyMap.values()).sort((a, b) => a.month.localeCompare(b.month)),
    yearlyBreakdown: Array.from(yearlyMap.values()).sort((a, b) => a.year.localeCompare(b.year)),
    entries,
  };
};

/** Report data for one tenant: rent charged, rent received and what is still owed. */
const buildTenantReportData = async (base, requestedTenantId) => {
  const { companyId, periodStart, periodEnd } = base;
  const forProperty = base.scope === 'PROPERTY_RENT';
  const propertyLedger = forProperty ? await buildPropertyRentLedger({ companyId, entityId: requestedTenantId, periodStart, periodEnd }) : null;
  if (forProperty && !propertyLedger) throw notFound('The selected property');
  const allTenants = !forProperty && requestedTenantId === 'ALL_TENANTS';
  const tenant = allTenants || forProperty ? null : requestedTenantId && mongoose.Types.ObjectId.isValid(requestedTenantId)
    ? await Tenant.findOne({ _id: requestedTenantId, companyId }).lean()
    : await Tenant.findOne({ companyId, isActive: true }).lean();
  if (!tenant && requestedTenantId && !allTenants && !forProperty) throw notFound('The selected tenant');

  const ledger = propertyLedger || (allTenants
    ? await buildAllTenantsLedger({ companyId, periodStart, periodEnd })
    : tenant
    ? await buildTenantLedger({ companyId, tenant, periodStart, periodEnd })
    : { entries: [], openingBalance: 0, closingBalance: 0, totalCharged: 0, totalReceived: 0 });

  const entries = ledger.entries.map((row) => ({
    _id: row._id,
    date: row.date,
    periodMonth: row.billingMonth || '-',
    voucherNo: row.voucherNo,
    reference: '-',
    narration: row.detail,
    description: row.description || row.detail,
    payee: row.payee || '',
    transactionType: row.transactionType,
    head: '',
    subHead: '',
    categoryName: row.categoryName,
    categoryCode: '-',
    categoryType: 'RENT',
    propertyName: row.propertyName,
    propertyPostcode: '',
    unitName: row.unitName,
    tenantName: row.payee || tenant?.fullName || row.tenantName || '-',
    accountName: row.accountName,
    counterAccountName: '-',
    direction: row.received > 0 ? 'IN' : 'OUT',
    amount: row.received || row.charged,
    moneyIn: row.received,
    moneyOut: row.charged,
    interestComponent: 0,
    principalComponent: 0,
    feeComponent: 0,
    runningBalance: row.runningBalance,
    status: 'POSTED',
  }));

  const groupBy = (keyOf) => {
    const groups = new Map();
    for (const e of entries) {
      const key = keyOf(e);
      const g = groups.get(key) || { key, count: 0, moneyIn: 0, moneyOut: 0 };
      g.count += 1;
      g.moneyIn = round2(g.moneyIn + e.moneyIn);
      g.moneyOut = round2(g.moneyOut + e.moneyOut);
      groups.set(key, g);
    }
    return [...groups.values()];
  };

  return {
    ...base,
    reportTitle: forProperty ? `Statement of Account: ${ledger.name}` : allTenants ? 'All Tenants: Rent Accounts' : tenant ? `Statement of Account: ${tenant.fullName}` : 'Tenant Rent Ledger',
    scopeDescription: forProperty ? 'Rent due, rent received and the balance' : allTenants ? 'Rent due, rent received and the balance each tenant still owes' : tenant ? `Email: ${tenant.email || 'N/A'} · Phone: ${tenant.phone || 'N/A'}` : 'No tenants added yet',
    periodLabel: periodStart || periodEnd
      ? `${periodStart ? formatUKDate(periodStart) : 'Start'} – ${periodEnd ? formatUKDate(periodEnd) : 'Today'}`
      : 'All Recorded History',
    entityDetails: tenant,
    statement: ledger.statement || null, // one tenant or property gets the Holdings layout
    isLiquidity: true, // has a brought-forward and a closing balance
    isMortgage: false,
    labels: {
      opening: 'Owed at start',
      moneyIn: ledger.totalCommission ? 'Credits' : 'Rent received',
      moneyInNote: ledger.totalCommission ? 'Rent received and agent commission' : 'Paid by the tenant',
      moneyOut: 'Rent charged',
      closing: 'Balance owed',
    },
    summary: {
      transactionCount: entries.length,
      openingBalance: ledger.openingBalance,
      totalMoneyIn: ledger.totalReceived,
      totalMoneyOut: ledger.totalCharged,
      totalIncome: ledger.totalReceived,
      totalOperatingExpenses: 0,
      totalMortgageInterest: 0,
      totalMortgagePrincipal: 0,
      totalMortgageFees: 0,
      netCashMovement: ledger.totalReceived,
      closingBalance: ledger.closingBalance,
    },
    categoryBreakdown: groupBy((e) => e.categoryName).map((g) => ({
      name: g.key, head: g.key, subHead: '', type: 'RENT', count: g.count,
      total: round2(g.moneyIn + g.moneyOut), moneyIn: g.moneyIn, moneyOut: g.moneyOut,
    })),
    propertyBreakdown: [],
    monthlyBreakdown: groupBy((e) => new Date(e.date).toISOString().slice(0, 7))
      .sort((a, b) => a.key.localeCompare(b.key))
      .map((g) => ({
        month: g.key,
        monthLabel: shortMonth(g.key),
        count: g.count, moneyIn: g.moneyIn, moneyOut: g.moneyOut, net: round2(g.moneyIn - g.moneyOut),
      })),
    yearlyBreakdown: [],
    entries,
  };
};

/**
 * Generate Real, High-Quality Corporate Excel (.xlsx) Report using ExcelJS
 * Designed to mirror the executive visual prestige and styling of the official PDF export.
 */
export const generateExcelReport = async (reportData) => {
  if (reportData.statement) return renderTenantStatementExcel(reportData, getCompanyLogoPath(reportData.companyId));
  const activeCompName = reportData.companyLegalName || reportData.companyName || 'PixxTechnologies UK Property Finance';
  const labels = reportData.labels;
  // A reference that only repeats the voucher number says nothing new.
  const ownReference = (tx) => (tx.reference && tx.reference !== tx.voucherNo ? tx.reference : '-');
  const isDebt = Boolean(reportData.isMortgageDebt);
  // Only a bank account, a tenant or one mortgage has a real opening balance.
  const hasBalance = reportData.isLiquidity !== false || isDebt;
  const workbook = new ExcelJS.Workbook();
  workbook.creator = activeCompName;
  workbook.lastModifiedBy = `${activeCompName} Reporting Engine`;
  workbook.created = new Date();
  workbook.modified = new Date();

  // High-Contrast Executive Palette (NO BLACK BACKGROUNDS)
  const brandRoyal = reportColors.blue;
  const brandHeaderFill = reportColors.tealLight;
  const brandSectionFill = reportColors.blueLight;
  const brandHeaderDarkText = reportColors.navy;
  const brandIndigo = reportColors.teal;
  const brandEmerald = reportColors.green;
  const brandRose = reportColors.red;
  const brandLightGray = reportColors.stripe;
  const borderLight = reportColors.border;
  const borderMedium = reportColors.border;

  // Embed Official Company Logo if available
  const logoPath = getCompanyLogoPath(reportData.companyId);
  let logoImageId = null;
  let logoSize = { width: 140, height: 46 };
  if (fs.existsSync(logoPath)) {
    try {
      // PNG files hold their real width and height at bytes 16-23: keep the logo's shape.
      const png = fs.readFileSync(logoPath);
      const [width, height] = [png.readUInt32BE(16), png.readUInt32BE(20)];
      const scale = Math.min(140 / width, 66 / height);
      if (scale > 0 && Number.isFinite(scale)) logoSize = { width: Math.round(width * scale), height: Math.round(height * scale) };
      logoImageId = workbook.addImage({
        filename: logoPath,
        extension: 'png',
      });
    } catch {
      logoImageId = null;
    }
  }

  // Card outline & background styling helper
  const applyCardBox = (sheet, startCol, endCol, startRow, endRow, bgColor, borderColor) => {
    for (let r = startRow; r <= endRow; r++) {
      for (let c = startCol; c <= endCol; c++) {
        const cell = sheet.getCell(r, c);
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: bgColor } };
        cell.border = {
          top: { style: r === startRow ? 'medium' : 'thin', color: { argb: r === startRow ? borderColor : borderLight } },
          bottom: { style: r === endRow ? 'medium' : 'thin', color: { argb: r === endRow ? borderColor : borderLight } },
          left: { style: c === startCol ? 'medium' : 'thin', color: { argb: c === startCol ? borderColor : borderLight } },
          right: { style: c === endCol ? 'medium' : 'thin', color: { argb: c === endCol ? borderColor : borderLight } },
        };
      }
    }
  };

  // -------------------------------------------------------------------------
  // WORKSHEET 1: Executive Summary & Dashboard
  // -------------------------------------------------------------------------
  const summarySheet = workbook.addWorksheet('Report Summary', {
    views: [{ showGridLines: true }],
  });

  // Balanced column widths
  summarySheet.columns = [
    { width: 22 }, // A
    { width: 22 }, // B
    { width: 22 }, // C
    { width: 22 }, // D
    { width: 22 }, // E
    { width: 22 }, // F
    { width: 24 }, // G
    { width: 24 }, // H
  ];

  // Embed Logo at top left
  if (logoImageId !== null) {
    summarySheet.addImage(logoImageId, {
      tl: { col: 0.15, row: 0.15 },
      ext: logoSize,
    });
  }

  // Header Title & Address (Cols C to F)
  summarySheet.mergeCells('C1:F1');
  const h1 = summarySheet.getCell('C1');
  h1.value = activeCompName;
  h1.font = { name: 'Segoe UI', size: 14, bold: true, color: { argb: 'FF' + brandHeaderDarkText } };
  h1.alignment = { vertical: 'middle', horizontal: 'left' };

  summarySheet.mergeCells('C2:F2');
  const h2 = summarySheet.getCell('C2');
  h2.value = `UK registration: ${reportData.companyRegNo || 'N/A'} | GBP (£)`;
  h2.font = { name: 'Segoe UI', size: 8.5, color: { argb: 'FF64748B' } };
  h2.alignment = { vertical: 'middle', horizontal: 'left' };

  summarySheet.mergeCells('C3:F3');
  const h3 = summarySheet.getCell('C3');
  h3.value = reportData.reportTitle || 'Ledger';
  h3.font = { name: 'Segoe UI', size: 10.5, bold: true, color: { argb: 'FF' + brandIndigo } };
  h3.alignment = { vertical: 'middle', horizontal: 'left' };

  // Top Right Audit Metadata Pill (Cols G to H)
  summarySheet.mergeCells('G1:H1');
  const m1 = summarySheet.getCell('G1');
  m1.value = `Reference: ${reportData.reportRef}`;
  m1.font = { name: 'Segoe UI', size: 9, bold: true, color: { argb: 'FF' + brandHeaderDarkText } };
  m1.alignment = { vertical: 'middle', horizontal: 'right' };

  summarySheet.mergeCells('G2:H2');
  const m2 = summarySheet.getCell('G2');
  m2.value = `Period: ${reportData.periodLabel}`;
  m2.font = { name: 'Segoe UI', size: 8.5, bold: true, color: { argb: 'FF475569' } };
  m2.alignment = { vertical: 'middle', horizontal: 'right' };

  summarySheet.mergeCells('G3:H3');
  const m3 = summarySheet.getCell('G3');
  m3.value = `Generated: ${formatUKDate(reportData.generatedAt)}`;
  m3.font = { name: 'Segoe UI', size: 8, color: { argb: 'FF64748B' } };
  m3.alignment = { vertical: 'middle', horizontal: 'right' };

  // Header Divider
  summarySheet.getRow(1).height = 20;
  summarySheet.getRow(2).height = 18;
  summarySheet.getRow(3).height = 20;
  summarySheet.getRow(4).height = 8;
  for (let c = 1; c <= 8; c++) {
    summarySheet.getCell(4, c).border = {
      bottom: { style: 'medium', color: { argb: 'FFCBD5E1' } },
    };
  }

  summarySheet.getRow(5).height = 10; // Spacing

  // -------------------------------------------------------------------------
  // 4 Executive KPI Cards (Rows 6 to 8) - Matching PDF Design
  // -------------------------------------------------------------------------
  summarySheet.getRow(6).height = 18;
  summarySheet.getRow(7).height = 28;
  summarySheet.getRow(8).height = 16;

  // Card 1: OPENING BALANCE (B/F) - Slate Card
  summarySheet.mergeCells('A6:B6');
  summarySheet.getCell('A6').value = labels?.opening?.toUpperCase() || (isDebt ? 'DEBT AT START' : hasBalance ? 'OPENING BALANCE' : 'TRANSACTIONS');
  summarySheet.getCell('A6').font = { name: 'Segoe UI', size: 8.5, bold: true, color: { argb: 'FF475569' } };
  summarySheet.getCell('A6').alignment = { vertical: 'middle', horizontal: 'center' };

  summarySheet.mergeCells('A7:B7');
  summarySheet.getCell('A7').value = hasBalance ? reportData.summary.openingBalance : reportData.summary.transactionCount;
  summarySheet.getCell('A7').numFmt = hasBalance ? gbpNumberFormat : '#,##0';
  summarySheet.getCell('A7').font = { name: 'Segoe UI', size: 15, bold: true, color: { argb: 'FF0F172A' } };
  summarySheet.getCell('A7').alignment = { vertical: 'middle', horizontal: 'center' };

  summarySheet.mergeCells('A8:B8');
  summarySheet.getCell('A8').value = hasBalance ? 'Brought forward' : 'In this report';
  summarySheet.getCell('A8').font = { name: 'Segoe UI', size: 7.5, italic: true, color: { argb: 'FF64748B' } };
  summarySheet.getCell('A8').alignment = { vertical: 'middle', horizontal: 'center' };

  applyCardBox(summarySheet, 1, 2, 6, 8, 'FFF8FAFC', 'FFCBD5E1');

  // Card 2: TOTAL RECEIPTS (IN) - Emerald Card
  summarySheet.mergeCells('C6:D6');
  summarySheet.getCell('C6').value = labels ? labels.moneyIn.toUpperCase() : isDebt ? 'CAPITAL REPAID' : 'MONEY IN';
  summarySheet.getCell('C6').font = { name: 'Segoe UI', size: 8.5, bold: true, color: { argb: 'FF065F46' } };
  summarySheet.getCell('C6').alignment = { vertical: 'middle', horizontal: 'center' };

  summarySheet.mergeCells('C7:D7');
  summarySheet.getCell('C7').value = isDebt ? reportData.summary.totalMortgagePrincipal : reportData.summary.totalMoneyIn;
  summarySheet.getCell('C7').numFmt = '"£"#,##0.00;[Red]-"£"#,##0.00;"£"0.00';
  summarySheet.getCell('C7').font = { name: 'Segoe UI', size: 15, bold: true, color: { argb: 'FF059669' } };
  summarySheet.getCell('C7').alignment = { vertical: 'middle', horizontal: 'center' };

  summarySheet.mergeCells('C8:D8');
  summarySheet.getCell('C8').value = labels ? labels.moneyInNote : isDebt ? 'Taken off the debt' : 'Received';
  summarySheet.getCell('C8').font = { name: 'Segoe UI', size: 7.5, italic: true, color: { argb: 'FF047857' } };
  summarySheet.getCell('C8').alignment = { vertical: 'middle', horizontal: 'center' };

  applyCardBox(summarySheet, 3, 4, 6, 8, 'FFECFDF5', 'FFA7F3D0');

  // Card 3: TOTAL PAYMENTS (OUT) - Rose Card
  summarySheet.mergeCells('E6:F6');
  summarySheet.getCell('E6').value = labels ? labels.moneyOut.toUpperCase() : isDebt ? 'TOTAL PAID' : 'MONEY OUT';
  summarySheet.getCell('E6').font = { name: 'Segoe UI', size: 8.5, bold: true, color: { argb: 'FF9F1239' } };
  summarySheet.getCell('E6').alignment = { vertical: 'middle', horizontal: 'center' };

  summarySheet.mergeCells('E7:F7');
  summarySheet.getCell('E7').value = reportData.summary.totalMoneyOut;
  summarySheet.getCell('E7').numFmt = '"£"#,##0.00;[Red]-"£"#,##0.00;"£"0.00';
  summarySheet.getCell('E7').font = { name: 'Segoe UI', size: 15, bold: true, color: { argb: 'FFE11D48' } };
  summarySheet.getCell('E7').alignment = { vertical: 'middle', horizontal: 'center' };

  summarySheet.mergeCells('E8:F8');
  summarySheet.getCell('E8').value = labels ? 'Billed to the tenant' : isDebt ? 'Interest, capital and fees' : 'Paid';
  summarySheet.getCell('E8').font = { name: 'Segoe UI', size: 7.5, italic: true, color: { argb: 'FFBE123C' } };
  summarySheet.getCell('E8').alignment = { vertical: 'middle', horizontal: 'center' };

  applyCardBox(summarySheet, 5, 6, 6, 8, 'FFFFF1F2', 'FFFECDD3');

  // Card 4: CLOSING BALANCE (C/F) or NET CASH MOVEMENT - Indigo Card
  const isLiq = reportData.isLiquidity !== false;
  summarySheet.mergeCells('G6:H6');
  summarySheet.getCell('G6').value = labels ? labels.closing.toUpperCase() : isDebt ? 'DEBT LEFT' : isLiq ? 'CLOSING BALANCE' : 'NET MOVEMENT';
  summarySheet.getCell('G6').font = { name: 'Segoe UI', size: 8.5, bold: true, color: { argb: 'FF3730A3' } };
  summarySheet.getCell('G6').alignment = { vertical: 'middle', horizontal: 'center' };

  summarySheet.mergeCells('G7:H7');
  summarySheet.getCell('G7').value = isLiq || isDebt ? reportData.summary.closingBalance : reportData.summary.netCashMovement;
  summarySheet.getCell('G7').numFmt = '"£"#,##0.00;[Red]-"£"#,##0.00;"£"0.00';
  summarySheet.getCell('G7').font = { name: 'Segoe UI', size: 15, bold: true, color: { argb: 'FF4338CA' } };
  summarySheet.getCell('G7').alignment = { vertical: 'middle', horizontal: 'center' };

  summarySheet.mergeCells('G8:H8');
  summarySheet.getCell('G8').value = isDebt ? 'After these payments' : isLiq ? 'At the end of the period' : 'Money in less money out';
  summarySheet.getCell('G8').font = { name: 'Segoe UI', size: 7.5, italic: true, color: { argb: 'FF4F46E5' } };
  summarySheet.getCell('G8').alignment = { vertical: 'middle', horizontal: 'center' };

  applyCardBox(summarySheet, 7, 8, 6, 8, 'FFEEF2FF', 'FFC7D2FE');

  summarySheet.getRow(9).height = 10; // Spacing

  // -------------------------------------------------------------------------
  // Secondary Performance Metrics Bar (Rows 10-11)
  // -------------------------------------------------------------------------
  summarySheet.mergeCells('A10:B10');
  summarySheet.getCell('A10').value = isDebt ? 'Interest paid' : 'Income';
  summarySheet.getCell('A10').font = { name: 'Segoe UI', size: 8.5, bold: true, color: { argb: 'FF475569' } };
  summarySheet.mergeCells('A11:B11');
  summarySheet.getCell('A11').value = isDebt ? reportData.summary.totalMortgageInterest : reportData.summary.totalIncome;
  summarySheet.getCell('A11').numFmt = '"£"#,##0.00;[Red]-"£"#,##0.00;"£"0.00';
  summarySheet.getCell('A11').font = { name: 'Segoe UI', size: 11, bold: true, color: { argb: 'FF059669' } };

  summarySheet.mergeCells('C10:D10');
  summarySheet.getCell('C10').value = isDebt ? 'Capital repaid' : 'Running costs (with lender fees)';
  summarySheet.getCell('C10').font = { name: 'Segoe UI', size: 8.5, bold: true, color: { argb: 'FF475569' } };
  summarySheet.mergeCells('C11:D11');
  summarySheet.getCell('C11').value = isDebt
    ? reportData.summary.totalMortgagePrincipal
    : round2(reportData.summary.totalOperatingExpenses + reportData.summary.totalMortgageFees);
  summarySheet.getCell('C11').numFmt = '"£"#,##0.00;[Red]-"£"#,##0.00;"£"0.00';
  summarySheet.getCell('C11').font = { name: 'Segoe UI', size: 11, bold: true, color: { argb: 'FFE11D48' } };

  summarySheet.mergeCells('E10:F10');
  summarySheet.getCell('E10').value = isDebt ? 'Lender fees' : 'Mortgage interest and capital';
  summarySheet.getCell('E10').font = { name: 'Segoe UI', size: 8.5, bold: true, color: { argb: 'FF475569' } };
  summarySheet.mergeCells('E11:F11');
  summarySheet.getCell('E11').value = isDebt
    ? reportData.summary.totalMortgageFees
    : round2(reportData.summary.totalMortgageInterest + reportData.summary.totalMortgagePrincipal);
  summarySheet.getCell('E11').numFmt = '"£"#,##0.00;[Red]-"£"#,##0.00;"£"0.00';
  summarySheet.getCell('E11').font = { name: 'Segoe UI', size: 11, bold: true, color: { argb: 'FF4338CA' } };

  summarySheet.mergeCells('G10:H10');
  summarySheet.getCell('G10').value = 'Transactions';
  summarySheet.getCell('G10').font = { name: 'Segoe UI', size: 8.5, bold: true, color: { argb: 'FF475569' } };
  summarySheet.mergeCells('G11:H11');
  summarySheet.getCell('G11').value = reportData.summary.transactionCount;
  summarySheet.getCell('G11').font = { name: 'Segoe UI', size: 11, bold: true, color: { argb: 'FF0F172A' } };

  for (let r = 10; r <= 11; r++) {
    summarySheet.getRow(r).height = 18;
    for (let c = 1; c <= 8; c++) {
      summarySheet.getCell(r, c).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
      summarySheet.getCell(r, c).border = {
        top: { style: 'thin', color: { argb: borderLight } },
        bottom: { style: 'thin', color: { argb: borderLight } },
        left: { style: 'thin', color: { argb: borderLight } },
        right: { style: 'thin', color: { argb: borderLight } },
      };
    }
  }

  for (const column of ['A', 'C', 'E', 'G']) {
    for (const row of [10, 11]) summarySheet.getCell(`${column}${row}`).alignment = { vertical: 'middle', horizontal: 'center' };
  }

  summarySheet.getRow(12).height = 14; // Spacing

  let nextRow = 13;

  // -------------------------------------------------------------------------
  // NEW: Monthly Cashflow & Transaction Volume Summary Table (NO BLACK BACKGROUND)
  // -------------------------------------------------------------------------
  if (reportData.monthlyBreakdown && reportData.monthlyBreakdown.length > 0) {
    summarySheet.mergeCells(`A${nextRow}:H${nextRow}`);
    const secM = summarySheet.getCell(`A${nextRow}`);
    secM.value = 'MONTH BY MONTH';
    secM.font = { name: 'Segoe UI', size: 9.5, bold: true, color: { argb: 'FF' + brandRoyal } };
    secM.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + brandSectionFill } };
    secM.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
    summarySheet.getRow(nextRow).height = 24;
    nextRow++;

    // Table Header
    summarySheet.mergeCells(`A${nextRow}:B${nextRow}`);
    summarySheet.getCell(`A${nextRow}`).value = 'Month';
    summarySheet.mergeCells(`C${nextRow}:D${nextRow}`);
    summarySheet.getCell(`C${nextRow}`).value = labels ? `${labels.moneyIn} (£)` : 'Money In (£)';
    summarySheet.mergeCells(`E${nextRow}:F${nextRow}`);
    summarySheet.getCell(`E${nextRow}`).value = labels ? `${labels.moneyOut} (£)` : 'Money Out (£)';
    summarySheet.getCell(`G${nextRow}`).value = 'Net Movement (£)';
    summarySheet.getCell(`H${nextRow}`).value = 'Transactions';

    summarySheet.getRow(nextRow).height = 22;
    for (let c = 1; c <= 8; c++) {
      const cell = summarySheet.getCell(nextRow, c);
      cell.font = { name: 'Segoe UI', size: 9, bold: true, color: { argb: 'FF' + brandHeaderDarkText } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + brandHeaderFill } };
      cell.border = {
        top: { style: 'medium', color: { argb: 'FF' + borderMedium } },
        bottom: { style: 'medium', color: { argb: 'FF' + borderMedium } },
      };
      cell.alignment = {
        vertical: 'middle',
        horizontal: c === 8 ? 'center' : c >= 3 ? 'right' : 'left',
      };
    }
    nextRow++;

    const mStartRow = nextRow;
    reportData.monthlyBreakdown.forEach((mb, idx) => {
      const isEven = idx % 2 === 0;
      summarySheet.mergeCells(`A${nextRow}:B${nextRow}`);
      summarySheet.getCell(`A${nextRow}`).value = mb.monthLabel || mb.month;
      summarySheet.mergeCells(`C${nextRow}:D${nextRow}`);
      summarySheet.getCell(`C${nextRow}`).value = mb.moneyIn;
      summarySheet.getCell(`C${nextRow}`).numFmt = '"£"#,##0.00;[Red]-"£"#,##0.00;"-"';
      summarySheet.mergeCells(`E${nextRow}:F${nextRow}`);
      summarySheet.getCell(`E${nextRow}`).value = mb.moneyOut;
      summarySheet.getCell(`E${nextRow}`).numFmt = '"£"#,##0.00;[Red]-"£"#,##0.00;"-"';
      summarySheet.getCell(`G${nextRow}`).value = mb.net;
      summarySheet.getCell(`G${nextRow}`).numFmt = '"£"#,##0.00;[Red]-"£"#,##0.00;"£"0.00';
      summarySheet.getCell(`H${nextRow}`).value = mb.count;

      summarySheet.getRow(nextRow).height = 20;
      for (let c = 1; c <= 8; c++) {
        const cell = summarySheet.getCell(nextRow, c);
        cell.font = { name: 'Segoe UI', size: 9, color: { argb: 'FF0F172A' } };
        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: isEven ? 'FFFFFFFF' : 'FFF8FAFC' },
        };
        cell.border = {
          top: { style: 'thin', color: { argb: borderLight } },
          bottom: { style: 'thin', color: { argb: borderLight } },
          left: { style: 'thin', color: { argb: borderLight } },
          right: { style: 'thin', color: { argb: borderLight } },
        };
        if (c === 8) cell.alignment = { vertical: 'middle', horizontal: 'center' };
        if (c >= 3 && c <= 7) cell.alignment = { vertical: 'middle', horizontal: 'right' };
      }
      nextRow++;
    });

    // Total Row
    summarySheet.mergeCells(`A${nextRow}:B${nextRow}`);
    summarySheet.getCell(`A${nextRow}`).value = 'TOTAL';
    summarySheet.mergeCells(`C${nextRow}:D${nextRow}`);
    summarySheet.getCell(`C${nextRow}`).value = { formula: `SUM(C${mStartRow}:C${nextRow - 1})` };
    summarySheet.getCell(`C${nextRow}`).numFmt = '"£"#,##0.00;[Red]-"£"#,##0.00;"£"0.00';
    summarySheet.mergeCells(`E${nextRow}:F${nextRow}`);
    summarySheet.getCell(`E${nextRow}`).value = { formula: `SUM(E${mStartRow}:E${nextRow - 1})` };
    summarySheet.getCell(`E${nextRow}`).numFmt = '"£"#,##0.00;[Red]-"£"#,##0.00;"£"0.00';
    summarySheet.getCell(`G${nextRow}`).value = { formula: `C${nextRow}-E${nextRow}` };
    summarySheet.getCell(`G${nextRow}`).numFmt = '"£"#,##0.00;[Red]-"£"#,##0.00;"£"0.00';
    summarySheet.getCell(`H${nextRow}`).value = { formula: `SUM(H${mStartRow}:H${nextRow - 1})` };

    summarySheet.getRow(nextRow).height = 22;
    for (let c = 1; c <= 8; c++) {
      const cell = summarySheet.getCell(nextRow, c);
      cell.font = { name: 'Segoe UI', size: 9.5, bold: true, color: { argb: 'FF' + brandHeaderDarkText } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEEF2FF' } };
      cell.border = {
        top: { style: 'medium', color: { argb: 'FF' + borderMedium } },
        bottom: { style: 'double', color: { argb: 'FF475569' } },
      };
      if (c === 8) cell.alignment = { vertical: 'middle', horizontal: 'center' };
      if (c >= 3 && c <= 7) cell.alignment = { vertical: 'middle', horizontal: 'right' };
    }
    nextRow += 2;
  }

  // -------------------------------------------------------------------------
  // Nominal Account Head Breakdown Table (NO BLACK BACKGROUND)
  // -------------------------------------------------------------------------
  if (reportData.categoryBreakdown && reportData.categoryBreakdown.length > 0) {
    summarySheet.mergeCells(`A${nextRow}:H${nextRow}`);
    const sec1 = summarySheet.getCell(`A${nextRow}`);
    sec1.value = 'BY CATEGORY';
    sec1.font = { name: 'Segoe UI', size: 9.5, bold: true, color: { argb: 'FF' + brandRoyal } };
    sec1.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + brandSectionFill } };
    sec1.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
    summarySheet.getRow(nextRow).height = 24;
    nextRow++;

    // Table Header
    summarySheet.mergeCells(`A${nextRow}:C${nextRow}`);
    summarySheet.getCell(`A${nextRow}`).value = 'Category';
    summarySheet.getCell(`D${nextRow}`).value = 'Type';
    summarySheet.getCell(`E${nextRow}`).value = 'Transactions';
    summarySheet.getCell(`F${nextRow}`).value = labels ? `${labels.moneyIn} (£)` : 'Money In (£)';
    summarySheet.getCell(`G${nextRow}`).value = labels ? `${labels.moneyOut} (£)` : 'Money Out (£)';
    summarySheet.getCell(`H${nextRow}`).value = 'Net (£)';

    summarySheet.getRow(nextRow).height = 22;
    for (let c = 1; c <= 8; c++) {
      const cell = summarySheet.getCell(nextRow, c);
      cell.font = { name: 'Segoe UI', size: 9, bold: true, color: { argb: 'FF' + brandHeaderDarkText } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + brandHeaderFill } };
      cell.border = {
        top: { style: 'medium', color: { argb: 'FF' + borderMedium } },
        bottom: { style: 'medium', color: { argb: 'FF' + borderMedium } },
      };
      cell.alignment = {
        vertical: 'middle',
        horizontal: c === 4 || c === 5 ? 'center' : c >= 6 ? 'right' : 'left',
      };
    }
    nextRow++;

    // Data Rows
    const catStartRow = nextRow;

    reportData.categoryBreakdown.forEach((cat, idx) => {
      const isEven = idx % 2 === 0;
      summarySheet.mergeCells(`A${nextRow}:C${nextRow}`);
      summarySheet.getCell(`A${nextRow}`).value = cat.name;
      summarySheet.getCell(`D${nextRow}`).value = plainLabel(cat.type);
      summarySheet.getCell(`E${nextRow}`).value = cat.count;
      const catIn = cat.moneyIn ?? (cat.type === 'INCOME' ? cat.total : 0);
      const catOut = cat.moneyOut ?? (cat.type === 'INCOME' ? 0 : cat.total);
      [['F', catIn], ['G', catOut], ['H', round2(catIn - catOut)]].forEach(([column, value]) => {
        summarySheet.getCell(`${column}${nextRow}`).value = value;
        summarySheet.getCell(`${column}${nextRow}`).numFmt = '"£"#,##0.00;[Red]-"£"#,##0.00;"-"';
      });

      summarySheet.getRow(nextRow).height = 20;
      for (let c = 1; c <= 8; c++) {
        const cell = summarySheet.getCell(nextRow, c);
        cell.font = { name: 'Segoe UI', size: 9, color: { argb: 'FF0F172A' } };
        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: isEven ? 'FFFFFFFF' : 'FFF8FAFC' },
        };
        cell.border = {
          top: { style: 'thin', color: { argb: borderLight } },
          bottom: { style: 'thin', color: { argb: borderLight } },
          left: { style: 'thin', color: { argb: borderLight } },
          right: { style: 'thin', color: { argb: borderLight } },
        };
        if (c === 4 || c === 5) cell.alignment = { vertical: 'middle', horizontal: 'center' };
        if (c >= 6) cell.alignment = { vertical: 'middle', horizontal: 'right' };
      }
      nextRow++;
    });

    // Total Row
    summarySheet.mergeCells(`A${nextRow}:D${nextRow}`);
    summarySheet.getCell(`A${nextRow}`).value = 'TOTAL';
    summarySheet.getCell(`E${nextRow}`).value = { formula: `SUM(E${catStartRow}:E${nextRow - 1})` };
    for (const column of ['F', 'G', 'H']) {
      summarySheet.getCell(`${column}${nextRow}`).value = { formula: `SUM(${column}${catStartRow}:${column}${nextRow - 1})` };
      summarySheet.getCell(`${column}${nextRow}`).numFmt = '"£"#,##0.00;[Red]-"£"#,##0.00;"£"0.00';
    }

    summarySheet.getRow(nextRow).height = 22;
    for (let c = 1; c <= 8; c++) {
      const cell = summarySheet.getCell(nextRow, c);
      cell.font = { name: 'Segoe UI', size: 9.5, bold: true, color: { argb: 'FF' + brandHeaderDarkText } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEEF2FF' } };
      cell.border = {
        top: { style: 'medium', color: { argb: 'FF' + borderMedium } },
        bottom: { style: 'double', color: { argb: 'FF475569' } },
      };
      if (c === 5) cell.alignment = { vertical: 'middle', horizontal: 'center' };
      if (c >= 6) cell.alignment = { vertical: 'middle', horizontal: 'right' };
    }
    nextRow += 2;
  }

  // -------------------------------------------------------------------------
  // Property Portfolio Breakdown Table (NO BLACK BACKGROUND)
  // -------------------------------------------------------------------------
  if (reportData.propertyBreakdown && reportData.propertyBreakdown.length > 0) {
    summarySheet.mergeCells(`A${nextRow}:H${nextRow}`);
    const sec2 = summarySheet.getCell(`A${nextRow}`);
    sec2.value = 'BY PROPERTY';
    sec2.font = { name: 'Segoe UI', size: 9.5, bold: true, color: { argb: 'FF' + brandRoyal } };
    sec2.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + brandSectionFill } };
    sec2.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
    summarySheet.getRow(nextRow).height = 24;
    nextRow++;

    // Table Header
    summarySheet.mergeCells(`A${nextRow}:B${nextRow}`);
    summarySheet.getCell(`A${nextRow}`).value = 'Property';
    summarySheet.getCell(`C${nextRow}`).value = 'Postcode';
    summarySheet.getCell(`D${nextRow}`).value = 'Transactions';
    summarySheet.getCell(`E${nextRow}`).value = 'Money In (£)';
    summarySheet.getCell(`F${nextRow}`).value = 'Money Out (£)';
    summarySheet.mergeCells(`G${nextRow}:H${nextRow}`);
    summarySheet.getCell(`G${nextRow}`).value = 'Net (£)';

    summarySheet.getRow(nextRow).height = 22;
    for (let c = 1; c <= 8; c++) {
      const cell = summarySheet.getCell(nextRow, c);
      cell.font = { name: 'Segoe UI', size: 9, bold: true, color: { argb: 'FF' + brandHeaderDarkText } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + brandHeaderFill } };
      cell.border = {
        top: { style: 'medium', color: { argb: 'FF' + borderMedium } },
        bottom: { style: 'medium', color: { argb: 'FF' + borderMedium } },
      };
      cell.alignment = {
        vertical: 'middle',
        horizontal: c === 3 || c === 4 ? 'center' : c >= 5 ? 'right' : 'left',
      };
    }
    nextRow++;

    const propStartRow = nextRow;
    // Entries with no property get their own row, so this table adds up to the report total.
    const linked = (key) => round2(reportData.propertyBreakdown.reduce((sum, p) => sum + (p[key] || 0), 0));
    const otherIn = round2(reportData.summary.totalMoneyIn - linked('income'));
    const otherOut = round2(reportData.summary.totalMoneyOut - linked('expense'));
    const otherCount = reportData.summary.transactionCount - linked('count');
    const propertyRows = [...reportData.propertyBreakdown];
    if (otherCount > 0) {
      propertyRows.push({
        name: 'Not linked to a property', count: otherCount, income: otherIn, expense: otherOut, net: round2(otherIn - otherOut),
      });
    }
    propertyRows.forEach((prop, idx) => {
      const isEven = idx % 2 === 0;
      summarySheet.mergeCells(`A${nextRow}:B${nextRow}`);
      summarySheet.getCell(`A${nextRow}`).value = prop.unitName ? `${prop.name} — ${prop.unitName}` : prop.name;
      summarySheet.getCell(`C${nextRow}`).value = prop.postcode || '-';
      summarySheet.getCell(`D${nextRow}`).value = prop.count;
      summarySheet.getCell(`E${nextRow}`).value = prop.income;
      summarySheet.getCell(`E${nextRow}`).numFmt = '"£"#,##0.00;[Red]-"£"#,##0.00;"-"';
      summarySheet.getCell(`F${nextRow}`).value = prop.expense;
      summarySheet.getCell(`F${nextRow}`).numFmt = '"£"#,##0.00;[Red]-"£"#,##0.00;"-"';
      summarySheet.mergeCells(`G${nextRow}:H${nextRow}`);
      summarySheet.getCell(`G${nextRow}`).value = prop.net;
      summarySheet.getCell(`G${nextRow}`).numFmt = '"£"#,##0.00;[Red]-"£"#,##0.00;"£"0.00';

      summarySheet.getRow(nextRow).height = 20;
      for (let c = 1; c <= 8; c++) {
        const cell = summarySheet.getCell(nextRow, c);
        cell.font = { name: 'Segoe UI', size: 9, color: { argb: 'FF0F172A' } };
        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: isEven ? 'FFFFFFFF' : 'FFF8FAFC' },
        };
        cell.border = {
          top: { style: 'thin', color: { argb: borderLight } },
          bottom: { style: 'thin', color: { argb: borderLight } },
          left: { style: 'thin', color: { argb: borderLight } },
          right: { style: 'thin', color: { argb: borderLight } },
        };
        if (c === 3 || c === 4) cell.alignment = { vertical: 'middle', horizontal: 'center' };
        if (c >= 5) cell.alignment = { vertical: 'middle', horizontal: 'right' };
      }
      nextRow++;
    });

    // Total Row
    summarySheet.mergeCells(`A${nextRow}:C${nextRow}`);
    summarySheet.getCell(`A${nextRow}`).value = 'TOTAL';
    summarySheet.getCell(`D${nextRow}`).value = { formula: `SUM(D${propStartRow}:D${nextRow - 1})` };
    summarySheet.getCell(`E${nextRow}`).value = { formula: `SUM(E${propStartRow}:E${nextRow - 1})` };
    summarySheet.getCell(`E${nextRow}`).numFmt = '"£"#,##0.00;[Red]-"£"#,##0.00;"£"0.00';
    summarySheet.getCell(`F${nextRow}`).value = { formula: `SUM(F${propStartRow}:F${nextRow - 1})` };
    summarySheet.getCell(`F${nextRow}`).numFmt = '"£"#,##0.00;[Red]-"£"#,##0.00;"£"0.00';
    summarySheet.mergeCells(`G${nextRow}:H${nextRow}`);
    summarySheet.getCell(`G${nextRow}`).value = { formula: `SUM(G${propStartRow}:G${nextRow - 1})` };
    summarySheet.getCell(`G${nextRow}`).numFmt = '"£"#,##0.00;[Red]-"£"#,##0.00;"£"0.00';

    summarySheet.getRow(nextRow).height = 22;
    for (let c = 1; c <= 8; c++) {
      const cell = summarySheet.getCell(nextRow, c);
      cell.font = { name: 'Segoe UI', size: 9.5, bold: true, color: { argb: 'FF' + brandHeaderDarkText } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEEF2FF' } };
      cell.border = {
        top: { style: 'medium', color: { argb: 'FF' + borderMedium } },
        bottom: { style: 'double', color: { argb: 'FF475569' } },
      };
      if (c === 4) cell.alignment = { vertical: 'middle', horizontal: 'center' };
      if (c >= 5) cell.alignment = { vertical: 'middle', horizontal: 'right' };
    }
  }

  // -------------------------------------------------------------------------
  // WORKSHEET 2: Transactions Register
  // -------------------------------------------------------------------------
  const txSheet = workbook.addWorksheet('Transactions Register', {
    views: [{ state: 'frozen', ySplit: 5, showGridLines: true }],
  });

  // Generous column widths so data is never cramped or truncated
  txSheet.columns = [
    { width: 14 }, // A: Date
    { width: 14 }, // B: Period
    { width: 24 }, // C: Voucher No
    { width: 18 }, // D: Reference
    { width: 38 }, // E: Narration
    { width: 18 }, // F: Type
    { width: 26 }, // G: Category
    { width: 24 }, // H: Property
    { width: 16 }, // I: Unit
    { width: 22 }, // J: Tenant
    { width: 26 }, // K: Account Head
    { width: 16 }, // L: Money In
    { width: 16 }, // M: Money Out
    { width: 18 }, // N: Running Balance
    { width: 14 }, // O: Status
  ];

  // Embed Logo on Sheet 2
  if (logoImageId !== null) {
    txSheet.addImage(logoImageId, {
      tl: { col: 0.15, row: 0.15 },
      ext: logoSize,
    });
  }

  // Corporate Banner on Sheet 2 (Rows 1 to 3)
  txSheet.mergeCells('C1:J1');
  const tH1 = txSheet.getCell('C1');
  tH1.value = activeCompName;
  tH1.font = { name: 'Segoe UI', size: 14, bold: true, color: { argb: 'FF' + brandHeaderDarkText } };
  tH1.alignment = { vertical: 'middle', horizontal: 'left' };

  txSheet.mergeCells('C2:J2');
  const tH2 = txSheet.getCell('C2');
  tH2.value = 'All transactions in this report';
  tH2.font = { name: 'Segoe UI', size: 10.5, bold: true, color: { argb: 'FF' + brandIndigo } };
  tH2.alignment = { vertical: 'middle', horizontal: 'left' };

  txSheet.mergeCells('C3:J3');
  const tH3 = txSheet.getCell('C3');
  tH3.value = `${reportData.reportTitle || 'Ledger'} | ${reportData.periodLabel}`;
  tH3.font = { name: 'Segoe UI', size: 8.5, color: { argb: 'FF64748B' } };
  tH3.alignment = { vertical: 'middle', horizontal: 'left' };

  // Sheet 2 Top Right Metadata
  txSheet.mergeCells('K1:O1');
  const tM1 = txSheet.getCell('K1');
  tM1.value = `Reference: ${reportData.reportRef}`;
  tM1.font = { name: 'Segoe UI', size: 9, bold: true, color: { argb: 'FF' + brandHeaderDarkText } };
  tM1.alignment = { vertical: 'middle', horizontal: 'right' };

  txSheet.mergeCells('K2:O2');
  const tM2 = txSheet.getCell('K2');
  tM2.value = 'Currency: GBP (£)';
  tM2.font = { name: 'Segoe UI', size: 8.5, bold: true, color: { argb: 'FF' + brandEmerald } };
  tM2.alignment = { vertical: 'middle', horizontal: 'right' };

  txSheet.mergeCells('K3:O3');
  const tM3 = txSheet.getCell('K3');
  tM3.value = `Generated: ${formatUKDate(reportData.generatedAt)}`;
  tM3.font = { name: 'Segoe UI', size: 8, color: { argb: 'FF64748B' } };
  tM3.alignment = { vertical: 'middle', horizontal: 'right' };

  txSheet.getRow(1).height = 20;
  txSheet.getRow(2).height = 18;
  txSheet.getRow(3).height = 20;
  txSheet.getRow(4).height = 8;
  for (let c = 1; c <= 15; c++) {
    txSheet.getCell(4, c).border = {
      bottom: { style: 'medium', color: { argb: 'FFCBD5E1' } },
    };
  }

  // Row 5: Sticky Column Header Row (NO BLACK BACKGROUND)
  const headers = [
    'Date',
    'Period',
    'Voucher No',
    'Reference',
    'Description',
    'Type',
    'Category',
    'Property',
    'Unit',
    'Tenant',
    'Account',
    labels ? `${labels.moneyIn} (£)` : 'Money In (£)',
    labels ? `${labels.moneyOut} (£)` : 'Money Out (£)',
    reportData.isMortgageDebt ? 'Debt Left (£)' : labels ? `${labels.closing} (£)` : reportData.isLiquidity ? 'Balance (£)' : 'Running Total (£)',
    'Status',
  ];

  const headerRow = txSheet.getRow(5);
  headers.forEach((h, idx) => {
    headerRow.getCell(idx + 1).value = h;
  });
  headerRow.height = 28;
  for (let c = 1; c <= 15; c++) {
    const cell = headerRow.getCell(c);
    cell.font = { name: 'Segoe UI', size: 9, bold: true, color: { argb: 'FF' + brandHeaderDarkText } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + brandHeaderFill } };
    cell.border = {
      top: { style: 'medium', color: { argb: 'FF' + borderMedium } },
      bottom: { style: 'medium', color: { argb: 'FF' + borderMedium } },
    };
    cell.alignment = {
      vertical: 'middle',
      horizontal: c === 1 || c === 2 || c === 3 || c === 15 ? 'center' : c >= 12 && c <= 14 ? 'right' : 'left',
    };
  }

  // Data Rows (Row 6 onwards)
  let currentTxRow = 6;
  if (!reportData.entries || reportData.entries.length === 0) {
    txSheet.mergeCells(`A${currentTxRow}:O${currentTxRow}`);
    const emptyCell = txSheet.getCell(`A${currentTxRow}`);
    emptyCell.value = `No financial transactions recorded matching criteria. Opening Balance: £${(reportData.summary.openingBalance || 0).toFixed(2)} | Closing Balance: £${(reportData.summary.closingBalance || 0).toFixed(2)}`;
    emptyCell.font = { name: 'Segoe UI', size: 9.5, italic: true, color: { argb: 'FF64748B' } };
    emptyCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
    emptyCell.alignment = { vertical: 'middle', horizontal: 'center' };
    txSheet.getRow(currentTxRow).height = 36;
    for (let c = 1; c <= 15; c++) {
      txSheet.getCell(currentTxRow, c).border = {
        top: { style: 'thin', color: { argb: borderLight } },
        bottom: { style: 'thin', color: { argb: borderLight } },
      };
    }
  } else {
    reportData.entries.forEach((tx, idx) => {
      const isEven = idx % 2 === 0;
      const r = txSheet.getRow(currentTxRow);
      r.getCell(1).value = formatUKDate(tx.date);
      r.getCell(2).value = sanitizeCell(shortMonth(tx.periodMonth || '-'));
      r.getCell(3).value = sanitizeCell(tx.voucherNo);
      r.getCell(4).value = sanitizeCell(ownReference(tx));
      r.getCell(5).value = sanitizeCell(friendlyText(tx.narration));
      r.getCell(6).value = sanitizeCell(plainLabel(tx.transactionType));
      r.getCell(7).value = sanitizeCell(tx.categoryName);
      r.getCell(8).value = sanitizeCell(tx.propertyName);
      r.getCell(9).value = sanitizeCell(tx.unitName);
      r.getCell(10).value = sanitizeCell(tx.tenantName);
      r.getCell(11).value = sanitizeCell(tx.accountName);
      r.getCell(12).value = tx.moneyIn > 0 ? tx.moneyIn : 0;
      r.getCell(13).value = tx.moneyOut > 0 ? tx.moneyOut : 0;
      r.getCell(14).value = tx.runningBalance;
      r.getCell(15).value = sanitizeCell(tx.status);

      r.height = 20;

      for (let c = 1; c <= 15; c++) {
        const cell = r.getCell(c);
        cell.font = { name: 'Segoe UI', size: 9, color: { argb: 'FF0F172A' } };
        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: isEven ? 'FFFFFFFF' : 'FFF8FAFC' },
        };
        cell.border = {
          top: { style: 'thin', color: { argb: borderLight } },
          bottom: { style: 'thin', color: { argb: borderLight } },
          left: { style: 'thin', color: { argb: borderLight } },
          right: { style: 'thin', color: { argb: borderLight } },
        };
        if (c === 1 || c === 2 || c === 15) cell.alignment = { vertical: 'middle', horizontal: 'center' };
        if (c >= 12 && c <= 14) cell.alignment = { vertical: 'middle', horizontal: 'right' };
      }

      // Special highlight typography
      r.getCell(3).font = { name: 'Segoe UI', size: 9, bold: true, color: { argb: 'FF' + brandIndigo } };
      r.getCell(3).alignment = { vertical: 'middle', horizontal: 'center' };

      r.getCell(12).numFmt = '"£"#,##0.00;[Red]-"£"#,##0.00;"-"';
      r.getCell(13).numFmt = '"£"#,##0.00;[Red]-"£"#,##0.00;"-"';
      r.getCell(14).numFmt = '"£"#,##0.00;[Red]-"£"#,##0.00;"£"0.00';

      if (tx.moneyIn > 0) {
        r.getCell(12).font = { name: 'Segoe UI', size: 9, bold: true, color: { argb: 'FF' + brandEmerald } };
      }
      if (tx.moneyOut > 0) {
        r.getCell(13).font = { name: 'Segoe UI', size: 9, bold: true, color: { argb: 'FF' + brandRose } };
      }
      r.getCell(14).font = { name: 'Segoe UI', size: 9, bold: true, color: { argb: 'FF' + brandHeaderDarkText } };

      currentTxRow++;
    });

    // Total Row (NO BLACK BACKGROUND)
    const lastDataRow = currentTxRow - 1;
    txSheet.mergeCells(`A${currentTxRow}:K${currentTxRow}`);
    const totLabel = txSheet.getCell(`A${currentTxRow}`);
    totLabel.value = `TOTAL (${reportData.entries.length} transactions)`;
    totLabel.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };

    txSheet.getCell(`L${currentTxRow}`).value = { formula: `SUM(L6:L${lastDataRow})` };
    txSheet.getCell(`L${currentTxRow}`).numFmt = '"£"#,##0.00;[Red]-"£"#,##0.00;"£"0.00';

    txSheet.getCell(`M${currentTxRow}`).value = { formula: `SUM(M6:M${lastDataRow})` };
    txSheet.getCell(`M${currentTxRow}`).numFmt = '"£"#,##0.00;[Red]-"£"#,##0.00;"£"0.00';

    txSheet.getCell(`N${currentTxRow}`).value = reportData.summary.closingBalance;
    txSheet.getCell(`N${currentTxRow}`).numFmt = '"£"#,##0.00;[Red]-"£"#,##0.00;"£"0.00';

    txSheet.getCell(`O${currentTxRow}`).value = null;
    txSheet.getCell(`O${currentTxRow}`).alignment = { vertical: 'middle', horizontal: 'center' };

    txSheet.getRow(currentTxRow).height = 26;
    for (let c = 1; c <= 15; c++) {
      const cell = txSheet.getCell(currentTxRow, c);
      cell.font = { name: 'Segoe UI', size: 9.5, bold: true, color: { argb: 'FF' + brandHeaderDarkText } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEEF2FF' } };
      cell.border = {
        top: { style: 'medium', color: { argb: 'FF' + borderMedium } },
        bottom: { style: 'double', color: { argb: 'FF475569' } },
      };
      if (c >= 12 && c <= 14) cell.alignment = { vertical: 'middle', horizontal: 'right' };
    }

    // Auto-Filter
    txSheet.autoFilter = {
      from: { row: 5, column: 1 },
      to: { row: lastDataRow, column: 15 },
    };
  }

  // Columns nobody filled in only make the page harder to read. Hidden, not removed, so formulas still work.
  if (reportData.entries.length) {
    for (const [column, field] of [[2, 'periodMonth'], [8, 'propertyName'], [9, 'unitName'], [10, 'tenantName']]) {
      txSheet.getColumn(column).hidden = reportData.entries.every((tx) => !tx[field] || tx[field] === '-');
    }
    txSheet.getColumn(4).hidden = reportData.entries.every((tx) => ownReference(tx) === '-');
    txSheet.getColumn(15).hidden = reportData.entries.every((tx) => tx.status === 'POSTED');
  }

  // Generate buffer
  summarySheet.eachRow((row) => {
    const cell = row.getCell(1);
    if (typeof cell.value === 'string') cell.alignment = { horizontal: 'left', indent: 1, ...cell.alignment, vertical: 'middle' };
  });
  configureReportSheet(summarySheet);
  // A short summary stays on one page instead of splitting a table.
  if (summarySheet.rowCount <= 60) summarySheet.pageSetup.fitToHeight = 1;
  summarySheet.pageSetup.orientation = summarySheet.rowCount > 36 ? 'portrait' : 'landscape';
  configureReportSheet(txSheet, { freezeRows: 5, headerRow: 5, lastDataRow: 5 + reportData.entries.length });
  styleReportBand(txSheet, 5, 'header');
  if (reportData.entries.length) {
    styleReportRows(txSheet, 6, 5 + reportData.entries.length, { currencyColumns: [12, 13, 14] });
    styleReportBand(txSheet, 6 + reportData.entries.length, 'total');
    for (const column of ['L', 'M']) {
      for (let row = 6; row < 6 + reportData.entries.length; row++) {
        txSheet.getCell(`${column}${row}`).numFmt = '"£"#,##0.00;[Red]-"£"#,##0.00;"-"';
      }
    }
  }
  return writeReportWorkbook(workbook);
};

/** Generate a print-ready PDF for any ledger scope. */
export const generatePdfReport = (reportData) => {
  if (reportData.statement) return renderTenantStatementPdf(reportData, getCompanyLogoPath(reportData.companyId));
  const { summary, entries, labels, scope } = reportData;
  const title = reportData.reportTitle || 'Transaction ledger';
  const isDebt = Boolean(reportData.isMortgageDebt);
  const isMortgage = scope === 'MORTGAGE';
  const isProperty = scope === 'PROPERTY' || scope === 'UNIT';
  const hasBalance = reportData.isLiquidity !== false;
  const named = (name) => (name && name !== '-' ? name : '');
  const money = (value) => (value ? formatGBP(value) : '-');
  const amount = (label, get, total, tone) => ({
    label, width: 80, align: 'right', get, total, ...(tone && { tone: () => tone }),
  });

  // Show only the columns that say something new in this report.
  const text = [
    { label: 'Date', width: 68, get: (tx) => formatUKDate(tx.date) },
    { label: scope === 'TENANT' ? 'Reference' : 'Voucher', width: 118, get: (tx) => tx.voucherNo },
    { label: 'Description', width: isMortgage ? 180 : 200, get: (tx) => friendlyText(isMortgage ? String(tx.narration || '').replace(/ - Total £.*$/, '') : tx.narration) },
    !isMortgage && scope !== 'TENANT' && { label: 'Category', width: 104, get: (tx) => tx.categoryName },
    !['BANK', 'CASH'].includes(scope) && (!entries.length || entries.some((tx) => named(tx.accountName))) && { label: 'Account', width: 104, get: (tx) => tx.accountName },
    !isDebt && !(scope === 'PROPERTY' && entries.every((tx) => !named(tx.unitName))) && {
      label: 'Property', width: 112, get: (tx) => [tx.propertyName, tx.unitName].filter(named).join(' / '),
    },
  ].filter(Boolean);

  const figures = isMortgage
    ? [
        amount('Interest', (tx) => money(tx.interestComponent), summary.totalMortgageInterest),
        amount('Capital', (tx) => money(tx.principalComponent), summary.totalMortgagePrincipal, 'green'),
        amount('Fees', (tx) => money(tx.feeComponent), summary.totalMortgageFees),
        amount('Total paid', (tx) => money(tx.moneyOut), summary.totalMoneyOut, 'red'),
        ...(isDebt ? [amount('Debt left', (tx) => formatGBP(tx.runningBalance), summary.closingBalance)] : []),
      ]
    : [
        amount(labels?.moneyIn || (isProperty ? 'Credit (in)' : 'Money in'), (tx) => money(tx.moneyIn), summary.totalMoneyIn, 'green'),
        amount(labels?.moneyOut || (isProperty ? 'Debit (out)' : 'Money out'), (tx) => money(tx.moneyOut), summary.totalMoneyOut, 'red'),
        amount(labels?.closing || (hasBalance ? 'Balance' : 'Running total'), (tx) => formatGBP(tx.runningBalance), summary.closingBalance),
      ];
  const columns = [...text, ...figures];

  const metric = (label, value, tone) => ({ label, value: formatGBP(value), tone });
  const count = { label: 'Transactions', value: summary.transactionCount, tone: 'blue' };
  const metrics = isMortgage
    ? [
        isDebt ? metric('Debt at start', summary.openingBalance, 'blue') : count,
        metric('Interest paid', summary.totalMortgageInterest, 'amber'),
        metric('Capital repaid', summary.totalMortgagePrincipal, 'green'),
        metric('Total paid', summary.totalMoneyOut, 'red'),
        ...(isDebt ? [metric('Debt left', summary.closingBalance, 'teal')] : []),
      ]
    : [
        hasBalance ? metric(labels?.opening || 'Opening balance', summary.openingBalance, 'blue') : count,
        metric(labels?.moneyIn || 'Money in', summary.totalMoneyIn, 'green'),
        metric(labels?.moneyOut || 'Money out', summary.totalMoneyOut, 'red'),
        hasBalance
          ? metric(labels?.closing || 'Closing balance', summary.closingBalance, 'teal')
          : metric('Net movement', summary.netCashMovement, 'teal'),
      ];

  return renderReportPdf({
    title,
    sections: [{
      title,
      subtitle: reportData.scopeDescription,
      company: reportData.companyLegalName || reportData.companyName || 'PIXX Property',
      logo: getCompanyLogoPath(reportData.companyId),
      details: [
        reportData.periodLabel,
        reportData.reportRef && `Reference: ${reportData.reportRef}`,
        `Generated: ${formatUKDate(reportData.generatedAt)} | GBP`,
      ].filter(Boolean),
      metrics,
      tables: [{
        heading: `Transactions (${entries.length})`,
        columns,
        rows: entries.map((tx) => columns.map((column) => column.get(tx))),
        total: columns.map((column, index) => (index === 0 ? 'Total' : column.total === undefined ? '' : formatGBP(column.total))),
        empty: 'No transactions match the selected period and filters.',
      }],
    }],
  });
};

/**
 * Generate Official Landlord Rent Statement Excel (Direct Property Model - No Inside Units)
 */
export const generateLandlordRentStatementExcel = async (companyId, { endMonth } = {}) => {
  const comp = getCompanyById(companyId);
  const companyName = comp ? comp.legalName || comp.name : 'Old Street Holdings Ltd';

  // Live data for every company (the old fixed Jul–Sep 2026 snapshot is no longer used).
  const statement = await buildLandlordStatementData(companyId, { endMonth });
  const propertyList = statement.byCompany.get(companyId) || [];

  const wb = await createOfficialLandlordWorkbook(companyName, propertyList, {
    periodTitle: statement.periodTitle,
    labels: statement.labels,
  });
  return writeReportWorkbook(wb);
};
