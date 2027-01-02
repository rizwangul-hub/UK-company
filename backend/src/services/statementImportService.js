import crypto from 'crypto';
import ExcelJS from 'exceljs';
import mongoose from 'mongoose';
import StatementImportBatch from '../models/StatementImportBatch.js';
import StatementImportRow from '../models/StatementImportRow.js';
import Transaction from '../models/Transaction.js';
import Account from '../models/Account.js';
import Property from '../models/Property.js';
import Unit from '../models/Unit.js';
import Category from '../models/Category.js';
import Tenant from '../models/Tenant.js';
import TenancyAgreement from '../models/TenancyAgreement.js';
import Mortgage from '../models/Mortgage.js';
import RentSchedule from '../models/RentSchedule.js';
import RentPayment from '../models/RentPayment.js';
import MortgagePayment from '../models/MortgagePayment.js';
import PropertyChargePayment from '../models/PropertyChargePayment.js';
import PropertyDemand from '../models/PropertyDemand.js';
import Voucher from '../models/Voucher.js';
import { accountMovement, postLedgerTransaction, deleteLedgerTransaction, generateVoucherNo, round2 } from './ledgerService.js';
import { buildMatcher, cleanText } from './importMatcher.js';
import {
  cardDirections, detectCardColumns, findEnteredOnCard, isBillPayment, isCardCharge, notCharged, pairUp, spendingSign,
} from './cardStatement.js';
import { isCard } from '../utils/accountTypes.js';

/**
 * Parse date from various formats (Excel Date object, ISO, DD/MM/YYYY, DD-MM-YYYY, or Excel serial)
 */
const parseUKDate = (val) => {
  if (!val) return null;
  if (val instanceof Date && !isNaN(val.getTime())) {
    return val;
  }
  if (typeof val === 'number') {
    // Excel serial number (1 = 1900-01-01)
    const excelEpoch = new Date(Date.UTC(1899, 11, 30));
    return new Date(excelEpoch.getTime() + val * 86400000);
  }
  const str = String(val).trim();
  // Try ISO format
  const isoMatch = str.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (isoMatch) {
    const d = new Date(str);
    if (!isNaN(d.getTime())) return d;
  }
  // Try UK DD/MM/YYYY or DD-MM-YYYY
  const ukMatch = str.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})/);
  if (ukMatch) {
    const day = parseInt(ukMatch[1], 10);
    const month = parseInt(ukMatch[2], 10) - 1;
    let year = parseInt(ukMatch[3], 10);
    if (year < 100) year += 2000;
    const d = new Date(Date.UTC(year, month, day));
    if (!isNaN(d.getTime())) return d;
  }
  const fallback = new Date(str);
  return isNaN(fallback.getTime()) ? null : fallback;
};

/**
 * Extract numeric value from Excel cell (handles numbers, strings, and formula results)
 */
const extractNumber = (val) => {
  if (val === null || val === undefined || val === '') return null;
  if (typeof val === 'number') return isNaN(val) ? null : val;
  if (typeof val === 'object' && val.result !== undefined) {
    return extractNumber(val.result);
  }
  const cleaned = String(val).replace(/[£,\s]/g, '').trim();
  if (!cleaned) return null;
  const num = parseFloat(cleaned);
  return isNaN(num) ? null : num;
};

/**
 * Parse CSV text buffer with support for quotes and commas
 */
const parseCSVRows = (csvText) => {
  const lines = csvText.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const rows = [];
  for (const line of lines) {
    const cells = [];
    let inQuotes = false;
    let currentCell = '';
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (c === '"') {
        if (inQuotes && line[i + 1] === '"') {
          currentCell += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (c === ',' && !inQuotes) {
        cells.push(currentCell.trim());
        currentCell = '';
      } else {
        currentCell += c;
      }
    }
    cells.push(currentCell.trim());
    rows.push(cells);
  }
  return rows;
};

/**
 * Auto-detect statement column mappings from header names
 */
export const detectColumnMapping = (headerCells) => {
  const mapping = {
    dateCol: -1,
    descCol: -1,
    originalNarrativeCol: -1,
    headCol: -1,
    subHeadCol: -1,
    debitCol: -1,
    creditCol: -1,
    amountCol: -1,
    balanceCol: -1,
    refCol: -1,
  };

  headerCells.forEach((cell, idx) => {
    if (!cell) return;
    const h = String(cell).toLowerCase().trim();
    // "Report Type", "Report Property"... are the workbook's own report columns, not the bank's.
    if (/^report\b/.test(h)) return;

    if (mapping.dateCol === -1 && /date|posting date|trx date/i.test(h)) {
      mapping.dateCol = idx;
    } else if (h.includes('original') || h.includes('memo original') || h.includes('raw narrative')) {
      mapping.originalNarrativeCol = idx;
    } else if (mapping.descCol === -1 && /memo|description|details|narrative|particulars|payee/i.test(h)) {
      mapping.descCol = idx;
    } else if (mapping.headCol === -1 && (/^head$/i.test(h) || /main[\s_-]?head|category[\s_-]?head|^head[\s_-]?category/i.test(h))) {
      mapping.headCol = idx;
    } else if (mapping.subHeadCol === -1 && (/sub[\s_-]?head/i.test(h) || /sub[\s_-]?category|child[\s_-]?category/i.test(h))) {
      mapping.subHeadCol = idx;
    } else if (mapping.debitCol === -1 && /payment|paid out|debit|outflow|dr/i.test(h)) {
      mapping.debitCol = idx;
    } else if (mapping.creditCol === -1 && /receipt|paid in|credit|inflow|cr/i.test(h)) {
      mapping.creditCol = idx;
    } else if (mapping.balanceCol === -1 && /balance|running balance/i.test(h)) {
      mapping.balanceCol = idx;
    } else if (mapping.refCol === -1 && /ref|reference|chq|cheque|type/i.test(h)) {
      mapping.refCol = idx;
    } else if (mapping.amountCol === -1 && /^amount$|^net$|^value$/i.test(h)) {
      mapping.amountCol = idx;
    }
  });

  return mapping;
};

/**
 * Parse an uploaded statement file buffer (Excel .xlsx/.xls or CSV).
 * With options.card the file is a credit card statement: see cardStatement.js.
 */
export const parseStatementBuffer = async (fileBuffer, filename, customMapping = {}, options = {}) => {
  const fileHash = crypto.createHash('sha256').update(fileBuffer).digest('hex');
  const isCSV = filename.toLowerCase().endsWith('.csv');

  let rawRows = [];
  let sheetsList = [];
  let sheetName = '';

  if (isCSV) {
    const text = fileBuffer.toString('utf8');
    rawRows = parseCSVRows(text);
    sheetsList = ['CSV Data'];
    sheetName = 'CSV Data';
  } else {
    const workbook = new ExcelJS.Workbook();
    try {
      await workbook.xlsx.load(fileBuffer);
    } catch {
      throw new Error('This Excel file could not be opened. Open it in Excel, save it as "Excel Workbook (.xlsx)" or "CSV", and upload that file.');
    }
    sheetsList = workbook.worksheets.map((ws) => ws.name);

    let worksheet = null;
    if (options.sheetName) {
      worksheet = workbook.getWorksheet(options.sheetName);
    }
    if (!worksheet) {
      worksheet = workbook.worksheets.find((ws) => ws.rowCount > 0) || workbook.worksheets[0];
    }

    if (!worksheet) {
      throw new Error('The uploaded Excel spreadsheet contains no visible worksheets or data.');
    }
    sheetName = worksheet.name;

    worksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      const rowValues = [];
      row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
        let val = cell.value;
        if (val && typeof val === 'object' && val.result !== undefined) {
          val = val.result;
        }
        rowValues[colNumber - 1] = val;
      });
      rawRows.push({ rowNumber, values: rowValues });
    });
  }

  if (!rawRows.length) {
    throw new Error('The uploaded bank statement file is completely empty.');
  }

  // Find header row (first 15 rows looking for keywords like Date, Memo, Payment, etc.)
  let headerIndex = -1;
  let detectedHeaders = [];
  for (let i = 0; i < Math.min(15, rawRows.length); i++) {
    const rowVals = isCSV ? rawRows[i] : rawRows[i].values;
    const strVals = (rowVals || []).map((v) => (v ? String(v).toLowerCase().trim() : ''));
    const score = strVals.filter((v) =>
      (options.card ? /date|memo|desc|merchant|payment|debit|credit|amount|balance|narrative/i : /date|memo|desc|head|payment|receipt|debit|credit|amount|balance|narrative/i).test(v)
    ).length;
    if (score >= 2) {
      headerIndex = i;
      detectedHeaders = (rowVals || []).map((v) => (v ? String(v).trim() : ''));
      break;
    }
  }

  if (headerIndex === -1) {
    // Default to row 0 if no clear header found
    headerIndex = 0;
    detectedHeaders = (isCSV ? rawRows[0] : rawRows[0].values || []).map((v) => (v ? String(v).trim() : ''));
  }

  const autoMapping = options.card ? detectCardColumns(detectedHeaders) : detectColumnMapping(detectedHeaders);
  const activeMapping = { ...autoMapping, ...customMapping };

  // Detect opening and closing balances
  let openingBalance = null;
  let closingBalance = null;

  const parsedRows = [];
  const validationErrors = [];

  const dataRows = isCSV ? rawRows.slice(headerIndex + 1) : rawRows.slice(headerIndex + 1);

  let firstValidRowBalance = null;
  let lastValidRowBalance = null;

  // One column of figures on a card: which sign is spending has to be known before any row is read.
  const cardDirectionAt = new Map();
  let notChargedRows = 0;
  let bothSigns = false;
  if (options.card && activeMapping.amountCol >= 0) {
    const at = (cells, col) => (col >= 0 && cells?.[col] ? String(cells[col]) : '');
    const lines = dataRows.map((entry) => {
      const cells = isCSV ? entry : entry.values;
      return {
        value: notCharged(at(cells, activeMapping.statusCol)) ? null : extractNumber(cells?.[activeMapping.amountCol]),
        text: `${at(cells, activeMapping.descCol)} ${at(cells, activeMapping.originalNarrativeCol)}`,
        type: at(cells, activeMapping.typeCol),
      };
    });
    if (!['plus', 'minus'].includes(activeMapping.spending)) activeMapping.spending = spendingSign(lines);
    bothSigns = lines.some((l) => l.value > 0) && lines.some((l) => l.value < 0);
    cardDirections(lines, activeMapping.spending).forEach((direction, i) => cardDirectionAt.set(i, direction));
  }

  dataRows.forEach((rowEntry, idx) => {
    const rowNumber = isCSV ? headerIndex + 2 + idx : rowEntry.rowNumber;
    const cells = isCSV ? rowEntry : rowEntry.values;

    if (!cells || cells.length === 0) return;

    // Check if the entire row is empty
    const hasAnyContent = cells.some((c) => c !== null && c !== undefined && String(c).trim() !== '');
    if (!hasAnyContent) return;

    if (options.card && activeMapping.statusCol >= 0 && notCharged(cells[activeMapping.statusCol])) {
      notChargedRows++;
      return;
    }

    // Extract Date
    const rawDate = activeMapping.dateCol >= 0 ? cells[activeMapping.dateCol] : null;
    const parsedDate = parseUKDate(rawDate);

    // Extract Description / Narrative
    const primaryDesc = activeMapping.descCol >= 0 && cells[activeMapping.descCol] ? String(cells[activeMapping.descCol]).trim() : '';
    const origNarrative = activeMapping.originalNarrativeCol >= 0 && cells[activeMapping.originalNarrativeCol] ? String(cells[activeMapping.originalNarrativeCol]).trim() : '';
    const headText = activeMapping.headCol >= 0 && cells[activeMapping.headCol] ? String(cells[activeMapping.headCol]).trim() : '';
    const subHeadText = activeMapping.subHeadCol >= 0 && cells[activeMapping.subHeadCol] ? String(cells[activeMapping.subHeadCol]).trim() : '';

    const description = primaryDesc || origNarrative || [headText, subHeadText].filter(Boolean).join(' - ') || 'Bank Movement';

    // Extract Debit / Credit / Signed Amount
    const debitVal = activeMapping.debitCol >= 0 ? extractNumber(cells[activeMapping.debitCol]) : null;
    const creditVal = activeMapping.creditCol >= 0 ? extractNumber(cells[activeMapping.creditCol]) : null;
    const signedAmountVal = activeMapping.amountCol >= 0 ? extractNumber(cells[activeMapping.amountCol]) : null;

    let direction = null;
    let amount = 0;

    if (debitVal !== null && debitVal > 0) {
      direction = 'OUT';
      amount = round2(debitVal);
    } else if (creditVal !== null && creditVal > 0) {
      direction = 'IN';
      amount = round2(creditVal);
    } else if (signedAmountVal !== null && signedAmountVal !== 0) {
      if (signedAmountVal < 0) {
        direction = 'OUT';
        amount = round2(Math.abs(signedAmountVal));
      } else {
        direction = 'IN';
        amount = round2(signedAmountVal);
      }
      if (options.card) direction = cardDirectionAt.get(idx);
    } else if (options.card && (debitVal || creditVal)) {
      // Two columns, with the figures in one of them written as minus.
      direction = debitVal ? 'OUT' : 'IN';
      amount = round2(Math.abs(debitVal || creditVal));
    }

    // Extract Running Balance
    const balanceVal = activeMapping.balanceCol >= 0 ? extractNumber(cells[activeMapping.balanceCol]) : null;
    // What is owed on a card is a minus balance in the ledger, whichever way the file writes it.
    const runningBalance = balanceVal === null ? null : options.card ? -round2(Math.abs(balanceVal)) || 0 : round2(balanceVal);

    if (runningBalance !== null) {
      if (firstValidRowBalance === null) firstValidRowBalance = runningBalance;
      lastValidRowBalance = runningBalance;
    }

    // A line without an amount that is only a copied-down balance formula, or the opening balance, is not a transaction.
    const text = [primaryDesc, origNarrative, headText, subHeadText].filter(Boolean).join(' ');
    const isBalanceLine = !text || /^\s*(opening |closing )?balance\b/i.test(text);
    if (!direction && isBalanceLine && (text || !parsedDate)) return;

    // Extract Reference
    const refCell = activeMapping.refCol >= 0 && cells[activeMapping.refCol] ? cells[activeMapping.refCol] : activeMapping.typeCol >= 0 ? cells[activeMapping.typeCol] : '';
    const refVal = refCell ? String(refCell).trim() : '';

    // Validation
    const rowErrors = [];
    if (!parsedDate) {
      rowErrors.push(`Row ${rowNumber}: Invalid or missing transaction date.`);
    }
    if (!direction || amount <= 0) {
      rowErrors.push(`Row ${rowNumber}: Amount could not be extracted (payments/receipts empty or zero).`);
    }

    if (rowErrors.length > 0) {
      validationErrors.push(...rowErrors);
    }

    parsedRows.push({
      rowIndex: rowNumber,
      transactionDate: parsedDate,
      valueDate: parsedDate,
      description,
      originalNarrative: origNarrative || primaryDesc,
      reference: refVal,
      head: headText,
      subHead: subHeadText,
      amount,
      direction: direction || 'OUT',
      runningBalance,
      validationErrors: rowErrors,
      status: rowErrors.length > 0 ? 'INVALID' : 'NEW',
    });
  });

  // Calculate opening balance if not explicitly set
  // If first row had balance B1 and was OUT (payment) of P1, opening was B1 + P1. If was IN (receipt) of R1, opening was B1 - R1.
  if (firstValidRowBalance !== null && parsedRows.length > 0) {
    const firstRow = parsedRows.find((r) => r.runningBalance !== null && r.amount > 0);
    if (firstRow) {
      openingBalance = firstRow.direction === 'OUT'
        ? round2(firstRow.runningBalance + firstRow.amount)
        : round2(firstRow.runningBalance - firstRow.amount);
    }
    closingBalance = lastValidRowBalance;

    // Card files often list the newest line first, so there the opening and closing are at the other ends.
    const dated = parsedRows.filter((r) => r.runningBalance !== null && r.amount > 0 && r.transactionDate);
    if (options.card && dated.length > 1 && dated[0].transactionDate > dated[dated.length - 1].transactionDate) {
      const oldest = dated[dated.length - 1];
      openingBalance = round2(oldest.runningBalance + (oldest.direction === 'OUT' ? oldest.amount : -oldest.amount));
      closingBalance = firstValidRowBalance;
    }
  }

  // Calculate date range
  const validDates = parsedRows
    .map((r) => r.transactionDate)
    .filter(Boolean)
    .sort((a, b) => a.getTime() - b.getTime());

  const statementPeriodStart = validDates.length > 0 ? validDates[0] : null;
  const statementPeriodEnd = validDates.length > 0 ? validDates[validDates.length - 1] : null;

  return {
    fileHash,
    fileSize: fileBuffer.length,
    sheetsList,
    sheetName,
    detectedHeaders,
    detectedMapping: activeMapping,
    openingBalance,
    closingBalance,
    statementPeriodStart,
    statementPeriodEnd,
    totalParsedRows: parsedRows.length,
    notChargedRows,
    bothSigns,
    parsedRows,
    validationErrors,
  };
};

/** How the rows of a credit card are filed, on top of the rules every statement follows. */
const buildCardRules = async ({ companyId, account, categories, matchRow, rows, entered }) => {
  const byId = new Map(categories.map((c) => [String(c._id), c]));
  const subOf = (headName, subName) => {
    const sub = categories.find(
      (c) => c.parentCategoryId && c.isActive !== false && cleanText(c.name) === cleanText(subName) && cleanText(byId.get(String(c.parentCategoryId))?.name) === cleanText(headName)
    );
    return sub ? { head: byId.get(String(sub.parentCategoryId)), sub } : null;
  };
  const named = (sub) => cleanText(sub?.name).length > 3 && ` ${cleanText(account.name)} `.includes(` ${cleanText(sub.name)} `);
  const loanSub = categories.find((c) => c.parentCategoryId && c.isActive !== false && named(c) && cleanText(byId.get(String(c.parentCategoryId))?.name) === 'loan');
  const ownHead = loanSub ? { head: byId.get(String(loanSub.parentCategoryId)), sub: loanSub } : null;

  // The bank's side of the bill payments, filed under the card's own sub head.
  const payments = rows.filter(isBillPayment);
  const bankSide = ownHead && payments.length
    ? await Transaction.find({
        companyId, subHeadId: loanSub._id, direction: 'OUT', accountId: { $nin: [null, account._id] }, counterAccountId: null,
        transactionType: { $ne: 'TRANSFER' }, status: 'POSTED', isDeleted: { $ne: true },
      }).select('transactionDate amount voucherNo').lean()
    : [];
  // A payment whose card side is entered already is settled, so it cannot answer for another one.
  const settled = new Set(pairUp(entered.filter((t) => t.direction === 'IN'), bankSide, { near: 5 }).values());
  const paidFromBank = pairUp(payments, bankSide.filter((t) => !settled.has(t)), { near: 5 });

  const opening = await Transaction.findOne({
    companyId, accountId: account._id, status: 'POSTED', isDeleted: { $ne: true },
    narration: /(opening balance|balance (owed|b\/f|brought forward))/i,
  }).sort({ transactionDate: 1 }).select('transactionDate').lean();
  const openingDay = opening ? new Date(opening.transactionDate).toISOString().slice(0, 10) : '';

  const plain = { property: null, unit: null, tenant: null, mortgage: null };
  return {
    isBeforeOpening: (row) => Boolean(openingDay && row.transactionDate && row.transactionDate.toISOString().slice(0, 10) <= openingDay),
    match: (row) => {
      if (isBillPayment(row) && ownHead) {
        const bank = paidFromBank.get(row);
        return {
          ...plain, ...ownHead, type: 'LOAN', sure: Boolean(bank),
          reason: bank ? `Bill payment, same as ${bank.voucherNo} in the bank` : 'Bill payment, but it was not found in the bank yet. Please check',
        };
      }
      if (isCardCharge(row)) {
        const charges = subOf('Admin Expenses', 'Bank Charges');
        if (charges) return { ...plain, ...charges, type: 'EXPENSE', sure: true, reason: 'Interest or fee charged by the card' };
      }
      const found = matchRow(row);
      // A card never pays a mortgage or receives rent by itself, so those are left to the person.
      if (found.type === 'MORTGAGE_PAYMENT' || found.type === 'RENT') return { ...plain, head: null, sub: null, type: row.direction === 'IN' ? 'INCOME' : 'EXPENSE', sure: false, reason: 'Please choose the Head' };
      if (found.head || row.direction === 'OUT') return found;
      const bought = matchRow({ ...row, direction: 'OUT' });
      if (bought.type !== 'EXPENSE' || !bought.head) return found;
      return { ...bought, type: 'INCOME', sure: false, reason: 'Money back, filed like purchases from the same place. Please check' };
    },
  };
};

/**
 * Classify transactions and match against existing DB entities and existing transactions
 */
export const classifyAndMatchRows = async (companyId, accountId, parsedRows) => {
  if (!companyId) throw new Error('Company ID is required for classification.');
  if (!accountId) throw new Error('Account ID is required for classification.');

  const [account, transfersFromOthers, properties, units, tenants, leases, categories, mortgages, recentTxns, entries, importedRows] = await Promise.all([
    Account.findOne({ _id: accountId, companyId }).select('name accountType').lean(),
    // Money another own account already moved to or from this one: the same payment is on both statements.
    Transaction.find({ companyId, counterAccountId: accountId, isDeleted: false, status: 'POSTED' })
      .select('transactionDate amount direction voucherNo')
      .lean(),
    Property.find({ companyId }).select('name addressLine1').lean(),
    Unit.find({ companyId }).select('propertyId unitName unitType').lean(),
    Tenant.find({ companyId }).select('fullName').lean(),
    TenancyAgreement.find({ companyId }).select('tenantId propertyId unitId status').lean(),
    Category.find({ companyId }).lean(),
    Mortgage.find({ companyId }).select('propertyId lenderName mortgageReference accountNumber status').lean(),
    Transaction.find({ companyId, accountId, isDeleted: false })
      .select('transactionDate amount direction reference voucherNo narration')
      .sort({ transactionDate: -1 })
      .limit(2000)
      .lean(),
    // How this company filed its earlier entries, with every later correction included.
    Transaction.find({ companyId, isDeleted: { $ne: true }, status: 'POSTED', headId: { $ne: null }, gvKind: null })
      .select('narration direction amount headId subHeadId propertyId unitId')
      .sort({ transactionDate: -1, _id: -1 })
      .limit(5000)
      .lean(),
    StatementImportRow.find({ companyId, status: 'POSTED', postedTransactionId: { $ne: null } })
      .select('postedTransactionId originalNarrative')
      .lean(),
  ]);

  const bankTexts = new Map(importedRows.map((r) => [String(r.postedTransactionId), r.originalNarrative]));
  entries.forEach((e) => {
    e.bankText = bankTexts.get(String(e._id)) || '';
  });
  const matchRow = buildMatcher({ companyId, categories, properties, units, tenants, leases, mortgages, entries });

  // Index recent transactions by amount for O(1) duplicate checks
  const txByAmountMap = new Map();
  recentTxns.forEach((tx) => {
    const key = `${round2(tx.amount)}_${tx.direction}`;
    if (!txByAmountMap.has(key)) txByAmountMap.set(key, []);
    txByAmountMap.get(key).push(tx);
  });

  const card = isCard(account);
  const usable = parsedRows.filter((r) => r.status !== 'INVALID' && r.transactionDate && r.amount > 0);
  const transferred = new Map();
  for (const direction of ['IN', 'OUT']) {
    pairUp(
      usable.filter((r) => r.direction === direction),
      transfersFromOthers.filter((t) => t.direction !== direction),
      { near: card ? 5 : 3 }
    ).forEach((tx, row) => transferred.set(row, tx));
  }
  const onCard = card ? findEnteredOnCard(usable.filter((r) => !transferred.has(r)), recentTxns) : new Map();
  const cardRules = card ? await buildCardRules({ companyId, account, categories, matchRow,
        rows: usable.filter((r) => !transferred.has(r) && !onCard.has(r)), entered: recentTxns }) : null;

  // Process each row
  return parsedRows.map((row) => {
    if (row.status === 'INVALID') {
      return {
        ...row,
        suggestedType: 'UNCATEGORIZED',
        confidenceScore: 0,
        classificationReason: 'Row has validation errors',
      };
    }

    // Already in the ledger?
    let isDuplicate = false;
    let duplicateReason = '';
    let matchedTransactionId = null;
    let matchedTransactionSummary = '';

    if (row.transactionDate && row.amount > 0) {
      const rowDateMs = new Date(row.transactionDate).getTime();
      const candidateTxns = card ? [] : txByAmountMap.get(`${round2(row.amount)}_${row.direction}`) || [];

      for (const tx of candidateTxns) {
        const txDateMs = new Date(tx.transactionDate).getTime();
        const daysDiff = Math.abs(txDateMs - rowDateMs) / (1000 * 60 * 60 * 24);
        if (daysDiff <= 3) {
          if (
            (tx.reference && row.reference && tx.reference.toLowerCase() === row.reference.toLowerCase()) ||
            daysDiff <= 1
          ) {
            isDuplicate = true;
            matchedTransactionId = tx._id;
            matchedTransactionSummary = `${tx.voucherNo} (£${tx.amount.toFixed(2)} on ${new Date(
              tx.transactionDate
            ).toLocaleDateString('en-GB')})`;
            duplicateReason = `Matches existing posted transaction ${matchedTransactionSummary}`;
            break;
          }
        }
      }

      const entered = transferred.get(row) || onCard.get(row);
      if (entered && !isDuplicate) {
        isDuplicate = true;
        matchedTransactionId = entered._id;
        matchedTransactionSummary = `${entered.voucherNo} (£${entered.amount.toFixed(2)} on ${new Date(
          entered.transactionDate
        ).toLocaleDateString('en-GB', { timeZone: 'UTC' })})`;
        duplicateReason = transferred.has(row)
          ? `Already entered as a transfer between your own accounts: ${matchedTransactionSummary}`
          : `Matches existing posted transaction ${matchedTransactionSummary}`;
      }
    }

    const beforeOpening = !isDuplicate && cardRules?.isBeforeOpening(row);
    const match = cardRules ? cardRules.match(row) : matchRow(row);
    const headName = match.head?.name || '';
    const subHeadName = match.sub?.name || '';
    const category = match.sub || match.head;
    const fileWords = [row.head, row.subHead].filter(Boolean).join(' / ');

    return {
      ...row,
      head: headName,
      subHead: subHeadName,
      suggestedHeadId: match.head?._id || null,
      suggestedHead: headName,
      suggestedSubHeadId: match.sub?._id || null,
      suggestedSubHead: subHeadName,
      suggestedCategoryId: category?._id || null,
      suggestedCategoryName: category?.name || '',
      suggestedType: match.type,
      suggestedPropertyId: match.property?._id || null,
      suggestedPropertyName: match.property?.name || '',
      suggestedUnitId: match.unit?._id || null,
      suggestedUnitName: match.unit?.unitName || '',
      suggestedTenantId: match.tenant?._id || null,
      suggestedTenantName: match.tenant?.fullName || '',
      suggestedMortgageId: match.mortgage?._id || null,
      suggestedMortgageName: match.mortgage?.lenderName || '',
      suggestedCounterAccountId: null,
      suggestedCounterAccountName: '',
      confidenceScore: match.sure ? 95 : match.head ? 60 : 0,
      classificationReason: beforeOpening
        ? 'Left out: it is dated before the card\'s opening balance, which already includes it'
        : !match.head && fileWords ? `${match.reason} (the file says "${fileWords}")` : match.reason,
      isDuplicate,
      duplicateReason,
      matchedTransactionId,
      matchedTransactionSummary,
      status: isDuplicate ? 'POSSIBLE_DUPLICATE' : beforeOpening ? 'SKIPPED' : match.sure ? 'APPROVED' : 'NEEDS_REVIEW',
      isExcluded: Boolean(isDuplicate || beforeOpening),
    };
  });
};

/**
 * Save an imported statement batch and all staging rows in MongoDB
 */
export const saveStatementBatch = async ({
  companyId,
  accountId,
  filename,
  fileBuffer,
  customMapping = {},
  sheetName = null,
  userId = null,
  userName = 'System Operator',
  notes = '',
}) => {
  const account = await Account.findOne({ _id: accountId, companyId }).select('accountType').lean();
  const parsed = await parseStatementBuffer(fileBuffer, filename, customMapping, { sheetName, card: isCard(account) });
  const classifiedRows = await classifyAndMatchRows(companyId, accountId, parsed.parsedRows);

  const totalRows = classifiedRows.length;
  const duplicateRows = classifiedRows.filter((r) => r.isDuplicate).length;
  const matchedRows = classifiedRows.filter((r) => r.status === 'MATCHED' || r.isDuplicate).length;
  const newRows = totalRows - duplicateRows;

  // Clean userId
  const cleanUserId = userId && mongoose.Types.ObjectId.isValid(userId) ? userId : null;

  // Create Batch
  const batch = await StatementImportBatch.create({
    companyId,
    accountId,
    filename,
    fileHash: parsed.fileHash,
    fileSize: parsed.fileSize,
    sheetName: parsed.sheetName || '',
    sheetsList: parsed.sheetsList || [],
    statementPeriodStart: parsed.statementPeriodStart,
    statementPeriodEnd: parsed.statementPeriodEnd,
    openingBalance: parsed.openingBalance,
    closingBalance: parsed.closingBalance,
    totalRows,
    newRows,
    matchedRows,
    duplicateRows,
    postedRows: 0,
    skippedRows: 0,
    status: 'DRAFT',
    uploadedBy: cleanUserId,
    uploadedByName: userName || 'System Operator',
    columnMapping: parsed.detectedMapping,
    notes,
  });

  // Bulk Insert Rows in chunks with clean ObjectIds
  const rowDocs = classifiedRows.map((r) => ({
    ...r,
    batchId: batch._id,
    companyId,
    accountId,
    excelRowNumber: r.rowIndex,
    head: r.head || r.suggestedHead || '',
    subHead: r.subHead || r.suggestedSubHead || '',
    suggestedHeadId: r.suggestedHeadId || null,
    suggestedHead: r.suggestedHead || r.head || '',
    suggestedSubHeadId: r.suggestedSubHeadId || null,
    suggestedSubHead: r.suggestedSubHead || r.subHead || '',
    transactionDate: r.transactionDate || new Date(),
    amount: r.amount > 0 ? r.amount : 0,
    suggestedPropertyId: r.suggestedPropertyId || null,
    suggestedPropertyName: r.suggestedPropertyName || '',
    suggestedUnitId: r.suggestedUnitId || null,
    suggestedUnitName: r.suggestedUnitName || '',
    suggestedCategoryId: r.suggestedCategoryId || null,
    suggestedTenantId: r.suggestedTenantId || null,
    suggestedMortgageId: r.suggestedMortgageId || null,
    suggestedCounterAccountId: r.suggestedCounterAccountId || null,
    matchedTransactionId: r.matchedTransactionId || null,
  }));

  if (rowDocs.length > 0) {
    const CHUNK_SIZE = 250;
    for (let i = 0; i < rowDocs.length; i += CHUNK_SIZE) {
      const chunk = rowDocs.slice(i, i + CHUNK_SIZE);
      try {
        await StatementImportRow.insertMany(chunk);
      } catch (error) {
        // Never keep half a statement: a missing row would leave the bank balance wrong.
        await StatementImportRow.deleteMany({ batchId: batch._id, companyId });
        await StatementImportBatch.deleteOne({ _id: batch._id, companyId });
        throw error;
      }
    }
  }

  return {
    batch,
    summary: {
      totalRows,
      newRows,
      duplicateRows,
      readyRows: rowDocs.filter((r) => r.status === 'APPROVED').length,
      reviewRows: rowDocs.filter((r) => r.status === 'NEEDS_REVIEW').length,
      openingBalance: parsed.openingBalance,
      closingBalance: parsed.closingBalance,
      statementPeriodStart: parsed.statementPeriodStart,
      statementPeriodEnd: parsed.statementPeriodEnd,
    },
  };
};

/**
 * Post approved rows of an import batch to the authoritative Central Ledger
 */
export const postBatchTransactions = async ({ batchId, rowIds = null, limit = null, userId = null, userName = 'System Operator' }) => {
  const batch = await StatementImportBatch.findById(batchId);
  if (!batch) throw new Error('Statement import batch not found.');
  if (batch.status === 'POSTED') throw new Error('This statement batch has already been fully posted.');

  const filter = {
    batchId,
    isExcluded: false,
    status: { $in: ['APPROVED', 'NEW', 'NEEDS_REVIEW'] },
  };
  if (Array.isArray(rowIds) && rowIds.length > 0) {
    filter._id = { $in: rowIds };
  }

  let query = StatementImportRow.find(filter).sort({ rowIndex: 1 });
  if (limit && Number(limit) > 0) {
    query = query.limit(Number(limit));
  }

  const rowsToPost = await query;
  if (!rowsToPost.length) {
    return {
      success: true,
      postedCount: 0,
      failedCount: 0,
      errors: [],
      message: 'No eligible approved rows found to post.',
    };
  }

  let postedCount = 0;
  const errors = [];

  // In-memory voucher sequence cache per type code to eliminate redundant index/regex queries
  const voucherCounters = {};
  const getNextVoucherNo = async (typeCode) => {
    if (!voucherCounters[typeCode]) {
      const initialVoucher = await generateVoucherNo(typeCode, batch.companyId);
      const lastDash = initialVoucher.lastIndexOf('-');
      const prefix = initialVoucher.slice(0, lastDash);
      const seq = parseInt(initialVoucher.slice(lastDash + 1), 10) || 1;
      voucherCounters[typeCode] = { prefix, currentSeq: seq };
      return initialVoucher;
    }
    voucherCounters[typeCode].currentSeq += 1;
    return `${voucherCounters[typeCode].prefix}-${String(voucherCounters[typeCode].currentSeq).padStart(4, '0')}`;
  };

  for (const row of rowsToPost) {
    try {
      const hasValidCounterAccount =
        row.suggestedCounterAccountId &&
        row.suggestedCounterAccountId.toString() !== batch.accountId.toString();

      const txType =
        row.suggestedType === 'TRANSFER' && hasValidCounterAccount
          ? 'TRANSFER'
          : row.suggestedType === 'CAPITAL_EXPENDITURE' || (row.head && /property purchase/i.test(row.head))
          ? 'CAPITAL_ADJUSTMENT'
          : row.direction === 'OUT' && (row.suggestedType === 'MORTGAGE_PAYMENT' || (row.head && /interest/i.test(row.head)))
          ? 'MORTGAGE_PAYMENT'
          : row.direction === 'IN'
          ? 'INCOME'
          : 'EXPENSE';

      const counterAccountId = txType === 'TRANSFER' ? row.suggestedCounterAccountId : null;

      const typeCode =
        txType === 'INCOME'
          ? 'RNT'
          : txType === 'TRANSFER'
          ? 'TRF'
          : txType === 'MORTGAGE_PAYMENT'
          ? 'MTG'
          : txType === 'CAPITAL_ADJUSTMENT'
          ? 'CAP'
          : 'EXP';

      const voucherNo = await getNextVoucherNo(typeCode);

      const postResult = await postLedgerTransaction({
        companyId: batch.companyId,
        voucherNo,
        transactionDate: row.transactionDate,
        transactionType: txType,
        accountId: batch.accountId,
        counterAccountId,
        categoryId: row.suggestedCategoryId || null,
        headId: row.suggestedHeadId || null,
        subHeadId: row.suggestedSubHeadId || null,
        head: row.head || row.suggestedHead || '',
        subHead: row.subHead || row.suggestedSubHead || '',
        amount: row.amount,
        direction: row.direction,
        propertyId: row.suggestedPropertyId || null,
        unitId: row.suggestedUnitId || null,
        mortgageId: row.suggestedMortgageId || null,
        narration: row.description,
        reference: row.reference || `IMP-${batch._id.toString().slice(-6)}-R${row.rowIndex}`,
        userId,
        userName,
        importBatchId: batch._id,
        statementRef: `Row #${row.rowIndex} (${batch.filename})`,
        reconciled: true,
        reconciledAt: new Date(),
      });

      // The money is already posted, so a linking problem is only logged and never undoes the import.
      if (row.suggestedType === 'RENT' && txType === 'INCOME' && row.suggestedPropertyId) {
        try {
          await linkImportedRent({ batch, row, transaction: postResult.transaction });
        } catch (rentErr) {
          console.warn('RentPayment link notice:', rentErr.message);
        }
      }
      if (row.suggestedType === 'MORTGAGE_PAYMENT' && txType === 'MORTGAGE_PAYMENT' && row.suggestedMortgageId) {
        try {
          await linkImportedMortgagePayment({ batch, row, transaction: postResult.transaction });
        } catch (mtgErr) {
          console.warn('MortgagePayment link notice:', mtgErr.message);
        }
      }

      // Update Staging Row
      row.status = 'POSTED';
      row.postedTransactionId = postResult.transaction._id;
      row.postedVoucherNo = postResult.transaction.voucherNo;
      row.postedAt = new Date();
      await row.save();

      postedCount++;
    } catch (err) {
      errors.push({ rowIndex: row.rowIndex, error: err.message });
      row.validationErrors.push(err.message);
      await row.save();
    }
  }

  // Update Batch Metrics
  const totalPostedInBatch = await StatementImportRow.countDocuments({ batchId, status: 'POSTED' });
  batch.postedRows = totalPostedInBatch;
  batch.status = totalPostedInBatch >= batch.totalRows ? 'POSTED' : 'PARTIALLY_POSTED';
  await batch.save();

  return {
    success: true,
    postedCount,
    failedCount: errors.length,
    errors,
    batchStatus: batch.status,
    totalPostedInBatch,
  };
};

/**
 * Mark the matching rent month as paid by an imported receipt. Links only when exactly one
 * rent month fits and still owes at least this amount; otherwise the receipt stays ordinary
 * income, to be matched by the operator.
 */
const linkImportedRent = async ({ batch, row, transaction }) => {
  const filter = {
    companyId: batch.companyId,
    propertyId: row.suggestedPropertyId,
    billingMonth: new Date(row.transactionDate).toISOString().slice(0, 7),
  };
  if (row.suggestedUnitId) filter.unitId = row.suggestedUnitId;
  if (row.suggestedTenantId) filter.tenantId = row.suggestedTenantId;

  const schedules = await RentSchedule.find(filter).limit(2);
  if (schedules.length !== 1) return;
  const [schedule] = schedules;
  if (round2(schedule.expectedAmount - (schedule.paidAmount || 0)) < round2(row.amount)) return;

  await RentPayment.create({
    companyId: batch.companyId,
    receiptRef: transaction.voucherNo,
    paymentDate: row.transactionDate,
    billingMonth: schedule.billingMonth,
    tenantId: schedule.tenantId || null,
    propertyId: schedule.propertyId,
    unitId: schedule.unitId || null,
    agreementId: schedule.agreementId || null,
    scheduleId: schedule._id,
    amount: row.amount,
    receivingAccountId: batch.accountId,
    paymentMethod: 'BANK_TRANSFER',
    transactionId: transaction._id,
    notes: row.description || '',
  });
  schedule.paidAmount = round2((schedule.paidAmount || 0) + row.amount);
  await schedule.save();
};

/** Record an imported mortgage payment. Counted as interest until the operator enters the real split. */
const linkImportedMortgagePayment = async ({ batch, row, transaction }) => {
  const mortgage = await Mortgage.findOne({ _id: row.suggestedMortgageId, companyId: batch.companyId })
    .select('propertyId')
    .lean();
  if (!mortgage) return;
  await MortgagePayment.create({
    companyId: batch.companyId,
    mortgageId: mortgage._id,
    propertyId: mortgage.propertyId,
    paymentDate: row.transactionDate,
    totalAmountPaid: row.amount,
    interestAmount: row.amount,
    principalAmount: 0,
    paymentAccountId: batch.accountId,
    paymentReference: transaction.voucherNo,
    transactionId: transaction._id,
  });
};

/**
 * Safely and rapidly reverses all ledger transactions associated with a statement import batch.
 * Handles thousands of rows in milliseconds using bulk operations without request timeouts.
 */
const executeBulkBatchReversal = async ({ batch, companyId, userId = null, userName = 'System Operator', reason = '' }) => {
  // 1. Collect all transaction IDs linked to this batch either via importBatchId OR row.postedTransactionId
  const rows = await StatementImportRow.find({ batchId: batch._id, companyId }).lean();
  const postedTxIdsFromRows = rows.map((r) => r.postedTransactionId).filter(Boolean);

  const transactions = await Transaction.find({
    companyId,
    $or: [
      { importBatchId: batch._id },
      { _id: { $in: postedTxIdsFromRows } },
    ],
  });

  if (!transactions.length) {
    return { reversedCount: 0, alreadyVoidedCount: 0 };
  }

  // 2. Identify active transactions that must have account liquidity reversed vs already voided ones
  const activeTransactions = transactions.filter((t) => !t.isDeleted && t.status !== 'VOID');
  const alreadyVoidedCount = transactions.length - activeTransactions.length;

  if (activeTransactions.length > 0) {
    // 3. Compute net balance adjustments grouped by accountId to restore account liquidity in bulk
    const accountDeltas = {};
    for (const tx of activeTransactions) {
      const amt = round2(tx.amount || 0);
      const accId = String(tx.accountId);
      if (accId) {
        accountDeltas[accId] = round2((accountDeltas[accId] || 0) + (tx.direction === 'OUT' ? amt : -amt));
      }

      if (tx.transactionType === 'TRANSFER' && tx.counterAccountId) {
        const counterId = String(tx.counterAccountId);
        accountDeltas[counterId] = round2((accountDeltas[counterId] || 0) + (tx.direction === 'OUT' ? -amt : amt));
      }
    }

    // Apply account balance updates
    for (const [accId, delta] of Object.entries(accountDeltas)) {
      if (delta !== 0) {
        await Account.findOneAndUpdate(
          { _id: accId, companyId },
          { $inc: { currentBalance: delta } }
        );
      }
    }

    // 4. Handle any linked RentPayment, MortgagePayment, PropertyChargePayment
    const activeTxIds = activeTransactions.map((t) => t._id);
    const activeVouchers = activeTransactions.map((t) => t.voucherNo).filter(Boolean);

    // Rent Payments
    const linkedRentPayments = await RentPayment.find({
      companyId,
      isDeleted: { $ne: true },
      $or: [{ transactionId: { $in: activeTxIds } }, { receiptRef: { $in: activeVouchers } }],
    });
    for (const rp of linkedRentPayments) {
      rp.status = 'VOID';
      rp.isDeleted = true;
      await rp.save();

      const schedQuery = rp.scheduleId
        ? { _id: rp.scheduleId, companyId }
        : { propertyId: rp.propertyId, unitId: rp.unitId || null, billingMonth: rp.billingMonth, companyId };
      const schedule = await RentSchedule.findOne(schedQuery);
      if (schedule) {
        schedule.paidAmount = round2(Math.max(0, (schedule.paidAmount || 0) - rp.amount));
        await schedule.save();
      }
    }

    // Mortgage Payments
    const linkedMortgagePayments = await MortgagePayment.find({
      companyId,
      isDeleted: { $ne: true },
      $or: [{ transactionId: { $in: activeTxIds } }, { paymentReference: { $in: activeVouchers } }],
    });
    for (const mp of linkedMortgagePayments) {
      mp.status = 'VOID';
      mp.isDeleted = true;
      await mp.save();

      if (mp.principalAmount > 0) {
        await Mortgage.findOneAndUpdate(
          { _id: mp.mortgageId, companyId },
          { $inc: { outstandingPrincipalBalance: mp.principalAmount } }
        );
      }
    }

    // Property Charge Payments
    const linkedChargePayments = await PropertyChargePayment.find({
      companyId,
      isDeleted: { $ne: true },
      $or: [{ transactionId: { $in: activeTxIds } }, { bankReference: { $in: activeVouchers } }],
    });
    for (const cp of linkedChargePayments) {
      cp.status = 'VOID';
      cp.isDeleted = true;
      cp.isActive = false;
      await cp.save();

      if (cp.demandId) {
        const demand = await PropertyDemand.findOne({ _id: cp.demandId, companyId });
        if (demand) {
          demand.totalPaid = round2(Math.max(0, (demand.totalPaid || 0) - cp.amountPaid));
          demand.status = demand.totalPaid <= 0 ? 'RECEIVED' : demand.totalPaid < demand.amountDemanded ? 'PARTIALLY_PAID' : 'PAID';
          await demand.save();
        }
      }
    }

    // 5. Bulk void all active transactions
    const effectiveReason = reason || `Batch Reversal for Statement Import #${batch._id} (${batch.filename})`;
    const deletionAudit = {
      action: 'DELETED',
      performedBy: userId,
      performedByName: userName,
      performedAt: new Date(),
      reason: effectiveReason,
      changes: {
        status: { from: 'POSTED', to: 'VOID' },
        isDeleted: { from: false, to: true },
      },
    };

    await Transaction.updateMany(
      { _id: { $in: activeTxIds }, companyId },
      {
        $set: {
          status: 'VOID',
          isDeleted: true,
          deletedAt: new Date(),
          deletedBy: userId,
          deletionReason: effectiveReason,
        },
        $push: {
          auditHistory: deletionAudit,
        },
      }
    );

    // 6. Void linked vouchers
    const voucherIds = activeTransactions.map((t) => t.voucherId).filter(Boolean);
    if (voucherIds.length > 0) {
      await Voucher.updateMany(
        { _id: { $in: voucherIds }, companyId },
        { $set: { status: 'VOID' } }
      );
    }
  }

  return {
    reversedCount: activeTransactions.length,
    alreadyVoidedCount,
  };
};

/**
 * Reverse all posted transactions of an import batch using the authoritative soft-delete/void workflow
 */
export const reverseBatchTransactions = async ({ batchId, companyId, userId = null, userName = 'System Operator' }) => {
  const batch = await StatementImportBatch.findOne({ _id: batchId, companyId });
  if (!batch) throw new Error('Statement import batch not found in active company.');

  const reversal = await executeBulkBatchReversal({
    batch,
    companyId,
    userId,
    userName,
    reason: `Batch Reversal for Statement Import #${batch._id} (${batch.filename})`,
  });

  // Reset staging row status so operator can review/re-edit
  await StatementImportRow.updateMany(
    { batchId: batch._id, companyId },
    {
      $set: {
        status: 'APPROVED',
        postedTransactionId: null,
        postedVoucherNo: null,
        postedAt: null,
        validationErrors: [],
      },
    }
  );

  batch.postedRows = 0;
  batch.status = 'DRAFT';
  await batch.save();

  return {
    success: true,
    reversedCount: reversal.reversedCount,
    alreadyVoidedCount: reversal.alreadyVoidedCount,
    failedCount: 0,
    errors: [],
    batchStatus: batch.status,
    message: `Batch "${batch.filename}" reversed successfully. Reversed ${reversal.reversedCount} active transaction(s).`,
  };
};

/**
 * Permanently delete an imported statement batch, safely reversing any posted transactions first
 */
export const deleteStatementBatch = async ({ batchId, companyId, userId = null, userName = 'System Operator' }) => {
  const batch = await StatementImportBatch.findOne({ _id: batchId, companyId });
  if (!batch) throw new Error('Statement import batch not found in active company.');

  // 1. Revert any active transactions first
  const reversal = await executeBulkBatchReversal({
    batch,
    companyId,
    userId,
    userName,
    reason: `Batch Deletion for Statement Import #${batch._id} (${batch.filename})`,
  });

  // 2. Remove all staging rows for this batch
  const deleteRowsResult = await StatementImportRow.deleteMany({ batchId: batch._id, companyId });

  // 3. Remove the batch itself
  await StatementImportBatch.deleteOne({ _id: batch._id, companyId });

  return {
    success: true,
    deletedBatchId: batchId,
    deletedRowsCount: deleteRowsResult.deletedCount,
    reversedTransactionsCount: reversal.reversedCount,
    reversalErrors: [],
    message: `Batch "${batch.filename}" deleted successfully.${reversal.reversedCount > 0 ? ` Reversed ${reversal.reversedCount} posted transaction(s).` : ''}`,
  };
};

/**
 * Generate a comprehensive Reconciliation Report comparing the Statement vs Ledger
 */
export const getReconciliationReport = async (companyId, accountId, batchId = null) => {
  const account = await Account.findOne({ _id: accountId, companyId }).lean();
  if (!account) throw new Error('Bank account not found in active company.');

  let batch = null;
  if (batchId) {
    batch = await StatementImportBatch.findOne({ _id: batchId, companyId }).lean();
  }

  // Calculate System Ledger Totals for this account
  const transactions = await Transaction.find({
    companyId,
    $or: [{ accountId }, { counterAccountId: accountId }],
    isDeleted: false,
    status: 'POSTED',
  }).lean();

  let ledgerTotalIn = 0;
  let ledgerTotalOut = 0;
  for (const tx of transactions) {
    // A transfer entered from the other account counts here too, the opposite way.
    const moved = accountMovement(tx, accountId);
    if (moved > 0) ledgerTotalIn += moved;
    else ledgerTotalOut -= moved;
  }

  ledgerTotalIn = round2(ledgerTotalIn);
  ledgerTotalOut = round2(ledgerTotalOut);
  const ledgerCalculatedBalance = round2(account.openingBalance + ledgerTotalIn - ledgerTotalOut);

  // Statement Metrics (if batch provided)
  let statementOpening = batch?.openingBalance !== null && batch?.openingBalance !== undefined ? batch.openingBalance : null;
  let statementClosing = batch?.closingBalance !== null && batch?.closingBalance !== undefined ? batch.closingBalance : null;
  let statementTotalIn = 0;
  let statementTotalOut = 0;
  let unpostedRowsCount = 0;

  if (batchId) {
    const batchRows = await StatementImportRow.find({ batchId }).lean();
    for (const r of batchRows) {
      if (r.direction === 'IN') statementTotalIn += r.amount;
      else statementTotalOut += r.amount;
      if (r.status !== 'POSTED' && !r.isExcluded) unpostedRowsCount++;
    }
    statementTotalIn = round2(statementTotalIn);
    statementTotalOut = round2(statementTotalOut);
  }

  // Variance: Difference between Statement Closing Balance and System Calculated Balance
  let variance = 0;
  let isBalanced = true;
  if (statementClosing !== null) {
    variance = round2(statementClosing - account.currentBalance);
    isBalanced = Math.abs(variance) < 0.01;
  }

  return {
    companyId,
    accountId,
    accountName: account.name,
    accountNumber: account.accountNumber,
    systemOpeningBalance: account.openingBalance,
    systemCurrentBalance: account.currentBalance,
    ledgerTotalIn,
    ledgerTotalOut,
    ledgerCalculatedBalance,
    statementOpeningBalance: statementOpening,
    statementClosingBalance: statementClosing,
    statementTotalIn,
    statementTotalOut,
    unpostedRowsCount,
    variance,
    isBalanced,
    reconciliationStatus: isBalanced ? 'RECONCILED' : 'DISCREPANCY_DETECTED',
  };
};
