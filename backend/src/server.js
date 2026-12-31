import './config/env.js';
import { UK_ENV_PATH } from './config/env.js';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import mongoose from 'mongoose';
import crypto from 'crypto';
import { connectDB } from './config/db.js';
import { configureCloudinary, isCloudinaryConfigured } from './config/cloudinary.js';

import authRoutes from './routes/authRoutes.js';
import propertyRoutes from './routes/propertyRoutes.js';
import tenancyRoutes from './routes/tenancyRoutes.js';
import rentRoutes from './routes/rentRoutes.js';
import mortgageRoutes from './routes/mortgageRoutes.js';
import accountRoutes from './routes/accountRoutes.js';
import ledgerRoutes from './routes/ledgerRoutes.js';
import reportRoutes from './routes/reportRoutes.js';
import applianceRoutes from './routes/applianceRoutes.js';
import complianceRoutes from './routes/complianceRoutes.js';
import propertyChargeRoutes from './routes/propertyChargeRoutes.js';
import statementImportRoutes from './routes/statementImportRoutes.js';
import profitLossRoutes from './routes/profitLossRoutes.js';
import aiRoutes from './routes/aiRoutes.js';
import cashFlowRoutes from './routes/cashFlowRoutes.js';
import agentRoutes from './routes/agentRoutes.js';
import { openStoredFile } from './controllers/fileController.js';
import { protect } from './middleware/auth.js';
import { requireCompanyContext } from './middleware/companyContext.js';

// Configure UK Cloudinary if credentials are present in UK .env
configureCloudinary();

const app = express();
const PORT = process.env.PORT || 5001;

// Security & Logging
app.disable('x-powered-by');

// CORS setup - Allow local, configured, and all Vercel domains
const configuredOrigins = (process.env.CORS_ORIGIN || 'http://localhost:5173,http://127.0.0.1:5173,https://uk-companies.vercel.app')
  .split(',')
  .map((o) => o.trim().replace(/\/+$/, ''));

// The whole host name is compared, so an address such as pixxtech.com.example.net is refused.
const isAllowedOrigin = (origin) => {
  if (configuredOrigins.includes('*') || configuredOrigins.includes(origin)) return true;
  const host = URL.canParse(origin) ? new URL(origin).hostname : '';
  return ['localhost', '127.0.0.1'].includes(host)
    || ['vercel.app', 'leabridgecycles.co.uk', 'pixxtech.com'].some((site) => host === site || host.endsWith(`.${site}`));
};

// 1. Direct Preflight & Header Middleware
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin) {
    const cleanOrigin = origin.replace(/\/+$/, '');
    if (isAllowedOrigin(cleanOrigin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With, x-company-id, X-Company-Id, Accept, Cache-Control, Pragma, Origin');
    }
  }
  if (req.method === 'OPTIONS') {
    // Let browsers cache the preflight (Chrome caps at 2h) so each API call
    // is not preceded by an extra OPTIONS round trip.
    res.setHeader('Access-Control-Max-Age', '7200');
    return res.status(204).end();
  }
  next();
});

// 2. Standard CORS package
app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin) {
        return callback(null, true);
      }
      const cleanOrigin = origin.replace(/\/+$/, '');
      if (isAllowedOrigin(cleanOrigin)) {
        return callback(null, true);
      }
      return callback(null, false);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'x-company-id', 'X-Company-Id', 'Accept', 'Cache-Control', 'Pragma', 'Origin'],
    maxAge: 86400,
  })
);

app.use(helmet({ crossOriginResourcePolicy: false }));

if (process.env.NODE_ENV !== 'test') {
  app.use(morgan('dev'));
}

// Ensure DB is connected for serverless environments (e.g. Vercel)
app.use(async (req, res, next) => {
  if (req.method === 'OPTIONS' || req.path === '/api/health') {
    return next();
  }
  try {
    await connectDB();
    next();
  } catch (err) {
    console.error('[Database Middleware Notice]:', err.message);
    if (req.path === '/') {
      return next();
    }
    return res.status(500).json({ success: false, message: 'Database connection failed: ' + err.message });
  }
});

app.use(express.json({ limit: '25mb' }));
app.use(express.urlencoded({ extended: true, limit: '25mb' }));

// Root welcome / status endpoint
app.get('/', async (req, res) => {
  let dbStatus = mongoose.connection.readyState === 1 ? 'CONNECTED' : 'CONNECTING';
  if (mongoose.connection.readyState !== 1) {
    try {
      await connectDB();
      dbStatus = 'CONNECTED';
    } catch (err) {
      dbStatus = 'DISCONNECTED: ' + err.message;
    }
  }

  res.status(200).json({
    success: true,
    service: 'PIXX Technologies UK Property Finance API',
    status: 'ONLINE',
    version: '1.0.4',
    database: dbStatus,
    databaseName: mongoose.connection.name || 'uk_property_finance',
    currency: 'GBP (£)',
    healthEndpoint: '/api/health',
    timestamp: new Date().toISOString(),
  });
});

// Automatic DB connection check middleware (skips health check)
app.use(async (req, res, next) => {
  if (req.path === '/' || req.path === '/api/health') {
    return next();
  }
  try {
    await connectDB();
    next();
  } catch (error) {
    return res.status(503).json({
      success: false,
      message: 'Database connection failed. Please verify MONGO_URI in UK backend environment.',
      error: error.message,
    });
  }
});

// Health Check
app.get('/api/health', async (req, res) => {
  let dbStatus = mongoose.connection.readyState === 1 ? 'CONNECTED' : 'CONNECTING';
  if (mongoose.connection.readyState !== 1) {
    try {
      await connectDB();
      dbStatus = 'CONNECTED';
    } catch (err) {
      dbStatus = 'DISCONNECTED: ' + err.message;
    }
  }

  res.status(200).json({
    success: true,
    service: 'PIXX Technologies UK Property Finance API',
    status: 'ONLINE',
    version: '1.0.4',
    database: dbStatus,
    databaseName: mongoose.connection.name || 'uk_property_finance',
    currency: 'GBP (£)',
    timestamp: new Date().toISOString(),
  });
});

// Email alert system run for a cPanel cron job (no login; needs ALERTS_CRON_SECRET).
// Runs only if the alert system has been started in Settings.
app.all('/api/alerts/run', async (req, res) => {
  const secret = String(process.env.ALERTS_CRON_SECRET || '');
  const given = String(req.get('x-cron-key') || req.query.key || '');
  const a = Buffer.from(given);
  const b = Buffer.from(secret);
  if (secret.length < 16 || a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return res.status(403).json({ success: false, message: 'Forbidden' });
  }
  try {
    const { runScheduledAlerts } = await import('./services/alertSystemService.js');
    const result = await runScheduledAlerts({ source: 'cron' });
    return res.json({
      success: true,
      ran: result.ran,
      reason: result.reason || null,
      documentEmailsSent: result.documents?.emailsSent ?? 0,
      rentEmailsSent: result.rent?.emailsSent ?? 0,
    });
  } catch (error) {
    console.error('[Alerts Cron] Error:', error.message);
    return res.status(500).json({ success: false, message: 'Alert run failed' });
  }
});

// Mount UK Routes
app.use('/api/auth', authRoutes);
app.use('/api/reports', reportRoutes); // Mount reportRoutes first so it is never intercepted
app.use('/api/properties', propertyRoutes);
app.use('/api/rent', rentRoutes);
app.use('/api/mortgages', mortgageRoutes);
app.use('/api/accounts', accountRoutes);
app.use('/api/ledger', ledgerRoutes);
app.use('/api/appliances', applianceRoutes);
app.use('/api/agents', agentRoutes);
app.use('/api/cash-flow', cashFlowRoutes);
app.use('/api/compliance', complianceRoutes);
app.use('/api/property-charges', propertyChargeRoutes);
app.use('/api/statement-import', statementImportRoutes);
app.use('/api/pnl', profitLossRoutes);
app.use('/api/ai', aiRoutes);
app.get('/api/files', protect, requireCompanyContext, openStoredFile);
app.use('/api', tenancyRoutes); // exposes /api/tenants and /api/tenancies

// 404 Handler
app.use((req, res) => {
  res.status(404).json({
    success: false,
    message: `Resource not found: ${req.method} ${req.originalUrl}`,
  });
});

// Central Error Handler
app.use((err, req, res, next) => {
  console.error('[UK API Error]:', err.stack || err.message);
  res.status(err.status || 500).json({
    success: false,
    message: err.message || 'Internal Server Error',
    ...(process.env.NODE_ENV === 'development' && { stack: err.stack }),
  });
});

if (process.env.NODE_ENV !== 'test' && !process.env.VERCEL) {
  app.listen(PORT, '0.0.0.0', async () => {
    console.log(`======================================================`);
    console.log(`  PIXX UK EXPENSE & PROPERTY FINANCE API READY`);
    console.log(`  Server running on http://127.0.0.1:${PORT}`);
    console.log(`  [Environment File]:  ${UK_ENV_PATH}`);
    try {
      const conn = await connectDB();
      console.log(`  [Database Connected]: ${conn.connection.name}`);
      console.log(`  [Database Host]:      ${conn.connection.host}`);
      const { lockSavedBankDetails } = await import('./services/bankDetails.js');
      const locked = await lockSavedBankDetails([mongoose.model('Account'), mongoose.model('ServiceChargePayee')]);
      if (locked) console.log(`  [Bank details]: ${locked} records are now encrypted.`);
      const { seedDefaultsIfEmpty } = await import('./scripts/seedDefaults.js');
      await seedDefaultsIfEmpty();
      const { checkAndGenerateComplianceReminders } = await import('./services/complianceReminderService.js');
      await checkAndGenerateComplianceReminders().catch((remErr) => {
        console.warn('  [Compliance Reminders Check Notice]:', remErr.message);
      });
      const { checkAndGenerateDemandReminders } = await import('./services/propertyChargeReminderService.js');
      await checkAndGenerateDemandReminders().catch((remErr) => {
        console.warn('  [Demand Reminders Check Notice]:', remErr.message);
      });
      // Automatic emails run only when the alert system has been started in Settings.
      const { runScheduledAlerts } = await import('./services/alertSystemService.js');
      await runScheduledAlerts({ source: 'startup' }).catch((alertErr) => {
        console.warn('  [Email Alert System Notice]:', alertErr.message);
      });
      setInterval(() => {
        checkAndGenerateComplianceReminders().catch(() => {});
        checkAndGenerateDemandReminders().catch(() => {});
        runScheduledAlerts({ source: 'timer' }).catch(() => {});
      }, 12 * 60 * 60 * 1000);
    } catch (dbErr) {
      console.error(`  [Database Connection Failed]: ${dbErr.message}`);
    }
    console.log(`======================================================`);
  });
}

export default app;
