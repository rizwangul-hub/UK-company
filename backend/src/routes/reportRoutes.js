import express from 'express';
import multer from 'multer';
import {
  emailReport,
  getDashboardStats,
  getPropertyProfitability,
  getFinancialYearReport,
  getLedgerReportPreview,
  exportLedgerExcel,
  exportLedgerPdf,
  exportLandlordRentStatementExcel,
  getConsolidatedOverview,
  exportConsolidatedExcel,
  exportConsolidatedPdf,
  getMonthlyReport,
  exportMonthlyReportExcel,
  exportMonthlyReportPdf,
  getExpenseLedgers,
  exportExpenseLedgersExcel,
  exportExpenseLedgersPdf,
  getAllLedgers,
  exportAllLedgersExcel,
  exportAllLedgersPdf,
  getCompanyLoans,
  exportCompanyLoansExcel,
  exportCompanyLoansPdf,
} from '../controllers/reportController.js';
import { protect } from '../middleware/auth.js';
import { requireCompanyContext } from '../middleware/companyContext.js';

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024, files: 1 } });

// Master Consolidated All-Companies Endpoints (Protected by user auth, no single-company lock)
router.get('/consolidated/overview', protect, getConsolidatedOverview);
router.get('/consolidated/excel', protect, exportConsolidatedExcel);
router.get('/consolidated/pdf', protect, exportConsolidatedPdf);

// Single-company endpoints (Strictly isolated by authenticated company context)
router.get('/dashboard', protect, requireCompanyContext, getDashboardStats);
router.get('/property-profitability', protect, requireCompanyContext, getPropertyProfitability);
router.get('/financial-year', protect, requireCompanyContext, getFinancialYearReport);

// UK Ledger Advanced Reporting & Exports
router.get('/ledger/preview', protect, requireCompanyContext, getLedgerReportPreview);
router.post('/ledger/preview', protect, requireCompanyContext, getLedgerReportPreview);
router.get('/ledger/export/excel', protect, requireCompanyContext, exportLedgerExcel);
router.post('/ledger/export/excel', protect, requireCompanyContext, exportLedgerExcel);
router.get('/ledger/export/pdf', protect, requireCompanyContext, exportLedgerPdf);
router.post('/ledger/export/pdf', protect, requireCompanyContext, exportLedgerPdf);

// Email a finished report file to the office
router.post('/email', protect, requireCompanyContext, upload.single('file'), emailReport);

// Direct Property Landlord Rent Statement (No Inside Units)
router.get('/monthly', protect, requireCompanyContext, getMonthlyReport);
router.get('/monthly/excel', protect, requireCompanyContext, exportMonthlyReportExcel);
router.get('/monthly/pdf', protect, requireCompanyContext, exportMonthlyReportPdf);
router.get('/expense-ledgers', protect, requireCompanyContext, getExpenseLedgers);
router.get('/expense-ledgers/excel', protect, requireCompanyContext, exportExpenseLedgersExcel);
router.get('/expense-ledgers/pdf', protect, requireCompanyContext, exportExpenseLedgersPdf);
router.get('/all-ledgers', protect, requireCompanyContext, getAllLedgers);
router.get('/all-ledgers/excel', protect, requireCompanyContext, exportAllLedgersExcel);
router.get('/all-ledgers/pdf', protect, requireCompanyContext, exportAllLedgersPdf);
router.get('/company-loans', protect, requireCompanyContext, getCompanyLoans);
router.get('/company-loans/excel', protect, requireCompanyContext, exportCompanyLoansExcel);
router.get('/company-loans/pdf', protect, requireCompanyContext, exportCompanyLoansPdf);
router.get('/landlord-statement/excel', protect, requireCompanyContext, exportLandlordRentStatementExcel);

export default router;
