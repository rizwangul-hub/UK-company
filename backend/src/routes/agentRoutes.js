import express from 'express';
import multer from 'multer';
import {
  getAgents, createAgent, updateAgent, setAgentArchived,
  getSettlements, updateSettlement, addPayment, deletePayment,
  getExpenses, createExpense, setExpenseStatus, deleteExpense, exportAgentReport,
} from '../controllers/agentController.js';
import { protect } from '../middleware/auth.js';
import { requireCompanyContext } from '../middleware/companyContext.js';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });
const router = express.Router();

router.use(protect, requireCompanyContext);

router.get('/settlements', getSettlements);
router.put('/settlements/:id', updateSettlement);
router.post('/settlements/:id/payments', addPayment);
router.delete('/settlements/:id/payments/:paymentId', deletePayment);

router.get('/expenses', getExpenses);
router.post('/expenses', upload.single('receipt'), createExpense);
router.patch('/expenses/:id/status', setExpenseStatus);
router.delete('/expenses/:id', deleteExpense);

router.get('/', getAgents);
router.post('/', createAgent);
router.put('/:id', updateAgent);
router.post('/:id/archive', setAgentArchived(true));
router.post('/:id/restore', setAgentArchived(false));
router.get('/:id/report/:format', exportAgentReport);

export default router;
