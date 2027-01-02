/** The ledger menu, in columns by subject. An item with a page opens that report page on the given view. */
export const LEDGER_GROUPS = [
  {
    title: 'Property Ledgers',
    items: [
      { id: 'PROPERTY', label: 'Property Income & Expenses', pick: 'property' },
      { id: 'PROPERTY_RENT', label: 'Property Rent Statement', pick: 'property' },
      { id: 'MORTGAGE', label: 'Mortgages', pick: 'mortgage' },
    ],
  },
  {
    title: 'Tenant Ledgers',
    items: [
      { id: 'TENANT', label: 'Tenant Statement of Account', pick: 'tenant' },
      { id: 'RENT', label: 'Rent Due & Received (All)' },
    ],
  },
  {
    title: 'Bank & Cash',
    items: [
      { id: 'BANK', label: 'Bank & Card Accounts', pick: 'bank or card account' },
      { id: 'CASH', label: 'Cash in Hand', pick: 'cash account' },
    ],
  },
  {
    title: 'Accounting Ledgers',
    items: [
      { id: 'HEAD', label: 'Heads & Sub Heads', pick: 'head or sub head' },
      { id: 'ACCOUNT_HEAD', label: 'Expense Heads', pick: 'expense head' },
      { id: 'OTHER_INCOME', label: 'Income Heads', pick: 'income head' },
      { id: 'CONSOLIDATED', label: 'All Transactions' },
    ],
  },
  {
    title: 'Financial & Tax Reporting',
    items: [
      { id: 'REPORT_SUMMARY', label: 'Rent Summary', page: 'reports', view: 'Summary' },
      { id: 'REPORT_PROFIT_LOSS', label: 'Profit and Loss', page: 'reports', view: 'Profit and Loss' },
      { id: 'REPORT_BALANCE_SHEET', label: 'Balance Sheet', page: 'reports', view: 'Balance Sheet' },
      { id: 'REPORT_RENT', label: 'Rent Receipts', page: 'reports', view: 'Rent Receipts' },
      { id: 'REPORT_INTEREST', label: 'Interest Payments', page: 'reports', view: 'Interest Payments' },
      { id: 'REPORT_MAPPING', label: 'Where Entries Go', page: 'reports', view: 'Where Entries Go' },
      { id: 'REPORT_EXPENSES', label: 'Expense Ledgers', page: 'reports', view: 'expenses' },
      { id: 'REPORT_TAX', label: 'Company Tax Summary', page: 'reports', view: 'tax' },
      { id: 'REPORT_YIELDS', label: 'Property Yields & P&L', page: 'reports', view: 'profitability' },
    ],
  },
  {
    title: 'Profit and Loss Report',
    items: [
      { id: 'PNL_STATEMENT', label: 'Profit & Loss Statement', page: 'profit-loss', view: 'STATEMENT' },
      { id: 'PNL_PROPERTIES', label: 'Property Profitability', page: 'profit-loss', view: 'PROPERTIES' },
      { id: 'PNL_TRENDS', label: 'Monthly Trend & Charts', page: 'profit-loss', view: 'TRENDS' },
      { id: 'PNL_EXCLUSIONS', label: 'Balance Sheet Exclusions', page: 'profit-loss', view: 'EXCLUSIONS' },
      { id: 'ALL_LEDGERS', label: 'All Ledger', page: 'reports', view: 'all-ledgers' },
      { id: 'COMPANY_LOANS', label: 'Intra Company Loans', page: 'reports', view: 'company-loans' },
    ],
  },
];

/** The groups as they stand in the menu: short ones share a column, so every list stays under its own heading. */
export const MENU_COLUMNS = [LEDGER_GROUPS.slice(0, 2), LEDGER_GROUPS.slice(2, 4), LEDGER_GROUPS.slice(4, 5), LEDGER_GROUPS.slice(5)];

export const ledgerTypeOf = (id) => LEDGER_GROUPS.flatMap((group) => group.items).find((item) => item.id === id);

const LIST_OF = {
  BANK: 'bankAccounts',
  CASH: 'cashAccounts',
  TENANT: 'tenants',
  MORTGAGE: 'mortgages',
  ACCOUNT_HEAD: 'expenseHeads',
  OTHER_INCOME: 'incomeHeads',
};
const clean = (name) => String(name || '').replace(/^★\s*/, '');
const rentText = (rent) => (rent ? `£${Number(rent).toLocaleString('en-GB', { minimumFractionDigits: rent % 1 ? 2 : 0, maximumFractionDigits: 2 })} a month` : '');
const joined = (...parts) => parts.filter(Boolean).join(' · ');

/** Everything that can be chosen for a ledger, as { key, id, name, detail }. A head also says which kind it is, and a unit its building (parent). */
export const ledgerOptions = (type, lists = {}, typeOfProperty = () => '') => {
  if (type === 'HEAD') {
    return [
      { key: 'ALL', id: '', kind: 'ALL', name: 'All heads', detail: 'Summary' },
      ...(lists.heads || []).filter((h) => h.id !== 'ALL_HEADS').map((h) => ({ key: `H:${h.id}`, id: String(h.id), kind: 'HEAD', name: clean(h.name), detail: 'Head' })),
      ...(lists.subHeads || []).filter((s) => s.id !== 'ALL_SUBHEADS').map((s) => ({ key: `S:${s.id}`, id: String(s.id), kind: 'SUB_HEAD', name: clean(s.name), detail: 'Sub head' })),
    ];
  }
  if (type === 'PROPERTY' || type === 'PROPERTY_RENT') {
    return (lists.properties || []).flatMap((property) => {
      const units = Array.isArray(property.units) ? property.units : [];
      const option = (id, name, detail) => ({ key: String(id), id: String(id), name, detail });
      if (!units.length) return [option(property.id, property.name, typeOfProperty(property))];
      if (units.length === 1) return [option(units[0].id, property.name, joined(units[0].type, rentText(units[0].targetRent)))];
      return [
        option(property.id, property.name, `Whole building · ${units.length} units`),
        ...units.map((unit) => ({ ...option(unit.id, unit.name, joined(unit.type, rentText(unit.targetRent))), parent: property.name })),
      ];
    });
  }
  return (lists[LIST_OF[type]] || []).map((item) => ({ key: String(item.id), id: String(item.id), name: clean(item.name), detail: item.subtext || '' }));
};

/** Options that contain every word typed, in the name, the detail or the building. */
export const searchOptions = (options, text) => {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return options;
  return options.filter((option) => {
    const found = `${option.name} ${option.detail} ${option.parent || ''}`.toLowerCase();
    return words.every((word) => found.includes(word));
  });
};
