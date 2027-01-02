import Account from '../models/Account.js';
import Transaction from '../models/Transaction.js';
import { accountMovement, postLedgerTransaction, round2 } from '../services/ledgerService.js';
import { cardOwed, moneyHeld } from '../utils/accountTypes.js';
import { endOfDayUtc } from '../utils/queryHelpers.js';
import { apiSuccess, apiError } from '../utils/apiResponse.js';

export const getAccounts = async (req, res) => {
  try {
    const accounts = await Account.find({ companyId: req.companyId, isActive: true })
      .sort({ accountType: 1, name: 1 })
      .lean();

    const bankBalance = accounts.filter((a) => a.accountType === 'BANK').reduce((sum, a) => sum + (a.currentBalance || 0), 0);
    const cashBalance = accounts.filter((a) => a.accountType === 'CASH').reduce((sum, a) => sum + (a.currentBalance || 0), 0);

    return apiSuccess(res, {
      accounts,
      totals: {
        totalLiquidity: moneyHeld(accounts),
        bankBalance: round2(bankBalance),
        cashBalance: round2(cashBalance),
        cardOwed: cardOwed(accounts),
      },
    });
  } catch (error) {
    return apiError(res, 'Failed to fetch accounts', 500, error);
  }
};

export const getAccountById = async (req, res) => {
  try {
    const account = await Account.findOne({ _id: req.params.id, companyId: req.companyId }).lean();
    if (!account) return apiError(res, 'Account not found', 404);
    return apiSuccess(res, account);
  } catch (error) {
    return apiError(res, 'Failed to fetch account', 500, error);
  }
};

export const createAccount = async (req, res) => {
  try {
    const accountData = {
      ...req.body,
      companyId: req.companyId,
      openingBalance: round2(Number(req.body.openingBalance) || 0),
      currentBalance: round2(Number(req.body.openingBalance) || 0),
    };
    const account = await Account.create(accountData);
    return apiSuccess(res, account, 'Account created successfully', 201);
  } catch (error) {
    return apiError(res, error.message || 'Failed to create account', 400, error);
  }
};

export const updateAccount = async (req, res) => {
  try {
    const existing = await Account.findOne({ _id: req.params.id, companyId: req.companyId });
    if (!existing) return apiError(res, 'Account not found', 404);

    if (req.body.name !== undefined) existing.name = req.body.name.trim();
    if (req.body.accountType !== undefined) existing.accountType = req.body.accountType;
    if (req.body.bankName !== undefined) existing.bankName = req.body.bankName.trim();
    if (req.body.sortCode !== undefined) existing.sortCode = req.body.sortCode.trim();
    if (req.body.accountNumber !== undefined) existing.accountNumber = req.body.accountNumber.trim();
    if (req.body.notes !== undefined) existing.notes = req.body.notes;
    if (req.body.isActive !== undefined) existing.isActive = Boolean(req.body.isActive);

    // Keep "opening balance + transactions = current balance" true, whichever figure was typed in,
    // so the account, its statement and the ledger reports always agree.
    const given = (value) => value !== undefined && value !== '' && Number.isFinite(Number(value));
    const newCurrent = given(req.body.currentBalance) ? round2(Number(req.body.currentBalance)) : existing.currentBalance;
    const newOpening = given(req.body.openingBalance) ? round2(Number(req.body.openingBalance)) : existing.openingBalance;
    const currentChanged = newCurrent !== round2(existing.currentBalance);
    const openingChanged = newOpening !== round2(existing.openingBalance);
    if (currentChanged || openingChanged) {
      const transactions = await Transaction.find({
        companyId: req.companyId,
        status: 'POSTED',
        isDeleted: { $ne: true },
        $or: [{ accountId: existing._id }, { counterAccountId: existing._id }],
      })
        .select('accountId counterAccountId direction amount')
        .lean();
      const movement = transactions.reduce((sum, tx) => sum + accountMovement(tx, existing._id), 0);
      if (currentChanged) {
        existing.currentBalance = newCurrent;
        existing.openingBalance = round2(newCurrent - movement);
      } else {
        existing.openingBalance = newOpening;
        existing.currentBalance = round2(newOpening + movement);
      }
    }

    await existing.save();
    return apiSuccess(res, existing, 'Account details and balance updated successfully');
  } catch (error) {
    return apiError(res, error.message || 'Failed to update account', 400, error);
  }
};

export const getAccountStatement = async (req, res) => {
  try {
    const { id } = req.params;
    const { startDate, endDate } = req.query;
    const account = await Account.findOne({ _id: id, companyId: req.companyId }).lean();
    if (!account) return apiError(res, 'Account not found in active company', 404);

    const query = {
      companyId: req.companyId,
      status: 'POSTED',
      isDeleted: { $ne: true },
      $or: [{ accountId: id }, { counterAccountId: id }],
    };
    if (startDate || endDate) {
      query.transactionDate = {};
      if (startDate) query.transactionDate.$gte = new Date(startDate);
      if (endDate) query.transactionDate.$lte = endOfDayUtc(endDate);
    }

    const txns = await Transaction.find(query)
      .populate('categoryId', 'name type')
      .populate('propertyId', 'name postcode')
      .sort({ transactionDate: 1, createdAt: 1 })
      .lean();

    // Compute running balance
    let openingBalance = account.openingBalance || 0;
    if (startDate) {
      const priorTxns = await Transaction.find({ ...query, transactionDate: { $lt: new Date(startDate) } })
        .select('accountId counterAccountId direction amount')
        .lean();
      openingBalance += priorTxns.reduce((sum, tx) => sum + accountMovement(tx, id), 0);
    }
    openingBalance = round2(openingBalance);
    let runningBalance = openingBalance;
    const statementRows = txns.map((tx) => {
      const isDeposit = accountMovement(tx, id) > 0;
      const amount = tx.amount;

      if (isDeposit) {
        runningBalance = round2(runningBalance + amount);
      } else {
        runningBalance = round2(runningBalance - amount);
      }

      return {
        ...tx,
        isDeposit,
        debit: !isDeposit ? amount : 0, // Withdrawal in bank terminology
        credit: isDeposit ? amount : 0, // Deposit in bank terminology
        runningBalance,
      };
    });

    return apiSuccess(res, {
      account,
      statement: statementRows.reverse(), // latest first
      openingBalance,
      closingBalance: runningBalance,
    });
  } catch (error) {
    return apiError(res, 'Failed to fetch account statement', 500, error);
  }
};

export const executeTransfer = async (req, res) => {
  try {
    const {
      fromAccountId,
      toAccountId,
      amount,
      transferDate = new Date(),
      reference = '',
      narration = '',
      receiptUrl = '',
      receiptFilename = '',
      documents = [],
    } = req.body;
    const numAmount = round2(amount);

    if (!fromAccountId || !toAccountId || numAmount <= 0) {
      return apiError(res, 'Source account, destination account, and positive transfer amount required.', 400);
    }
    if (fromAccountId === toAccountId) {
      return apiError(res, 'Source and destination accounts must be different.', 400);
    }

    // Both accounts must belong to the active company
    const [sourceAcc, destAcc] = await Promise.all([
      Account.findOne({ _id: fromAccountId, companyId: req.companyId }),
      Account.findOne({ _id: toAccountId, companyId: req.companyId }),
    ]);

    if (!sourceAcc || !destAcc) {
      return apiError(res, 'One or both accounts not found in this company.', 400);
    }

    const desc = narration || `Internal funds transfer: ${sourceAcc.name} -> ${destAcc.name}`;

    const { transaction, voucher } = await postLedgerTransaction({
      companyId: req.companyId,
      transactionDate: transferDate,
      transactionType: 'TRANSFER',
      accountId: fromAccountId,
      counterAccountId: toAccountId,
      amount: numAmount,
      direction: 'OUT',
      narration: desc,
      reference,
      userId: req.user?._id,
      receiptUrl: receiptUrl.trim(),
      receiptFilename: receiptFilename.trim(),
      documents,
    });

    return apiSuccess(
      res,
      { transaction, voucher },
      `Successfully transferred £${numAmount.toFixed(2)} from ${sourceAcc.name} to ${destAcc.name}.`,
      201
    );
  } catch (error) {
    return apiError(res, error.message || 'Transfer failed', 500, error);
  }
};
