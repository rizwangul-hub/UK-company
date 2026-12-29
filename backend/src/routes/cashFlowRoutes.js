import express from 'express';
import {
  addFromRecords, changeOnce, createItem, deleteItem, exportCashFlowExcel, exportCashFlowPdf, getCashFlow, saveSettings, updateItem,
} from '../controllers/cashFlowController.js';
import { protect } from '../middleware/auth.js';
import { requireCompanyContext } from '../middleware/companyContext.js';

const router = express.Router();
router.use(protect, requireCompanyContext);

router.get('/', getCashFlow);
router.get('/excel', exportCashFlowExcel);
router.get('/pdf', exportCashFlowPdf);
router.put('/settings', saveSettings);
router.post('/items', createItem);
router.post('/items/from-records', addFromRecords);
router.put('/items/:id', updateItem);
router.put('/items/:id/change', changeOnce);
router.delete('/items/:id', deleteItem);

export default router;
