import { test } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { bankHolidays, composeCashFlow, matchReceipts, occurrencesOf, previousWorkingDay, rentItemFor, workingDay } from '../src/services/cashFlowService.js';
import { cashFlowExcel, cashFlowPdf } from '../src/services/cashFlowExport.js';

let serial = 0;
const item = (name, direction, amount, day, extra = {}) => ({
  _id: `i${++serial}`, name, direction, amount, day, type: direction === 'IN' ? 'Rent' : 'Mortgage', frequency: 'MONTHLY', nonWorkingDay: 'NEXT', isIncluded: true, changes: [], ...extra,
});
const run = (items, extra = {}) => composeCashFlow({ items, balance: 1000, balanceDate: '2026-12-24', to: '2027-02-28', cushion: 500, ...extra });

test('WORKING DAYS: weekends and English bank holidays are skipped', () => {
  assert.deepEqual([...bankHolidays(2026)].sort(), ['2026-01-01', '2026-04-03', '2026-04-06', '2026-05-04', '2026-05-25', '2026-08-31', '2026-12-25', '2026-12-28']);
  assert.deepEqual([...bankHolidays(2027)].sort(), ['2027-01-01', '2027-03-26', '2027-03-29', '2027-05-03', '2027-05-31', '2027-08-30', '2027-12-27', '2027-12-28']);
  assert.ok(bankHolidays(2028).has('2028-01-03'));
  assert.equal(workingDay('2026-12-25'), '2026-12-29');
  assert.equal(workingDay('2027-01-31', -1), '2027-01-29');
  assert.equal(previousWorkingDay('2027-01-04'), '2026-12-31');
});

test('DATES: month end, quarters, one-offs, start and end dates', () => {
  const dates = (extra, from = '2026-12', to = '2027-06') => occurrencesOf(item('x', 'OUT', 10, 31, extra), from, to).map((o) => o.normalDate);
  assert.deepEqual(dates({}, '2027-01', '2027-04'), ['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30']);
  assert.deepEqual(dates({ frequency: 'QUARTERLY', day: 25, from: '2026-03-25' }), ['2026-12-25', '2027-03-25', '2027-06-25']);
  assert.deepEqual(dates({ frequency: 'ONCE', from: '2027-03-25' }), ['2027-03-25']);
  assert.deepEqual(dates({ day: 14, from: '2027-01-14', until: '2027-03-14' }), ['2027-01-14', '2027-02-14', '2027-03-14']);
});

test('FORECAST: payments leave before rent arrives, so a day can be short although rent covers it', () => {
  const r = run([item('Loan', 'OUT', 1300, 4), item('Flat', 'IN', 900, 4), item('Card', 'OUT', 700, 5, { isFlexible: true, type: 'Card' })], { to: '2027-01-31' });
  assert.deepEqual(r.days.map((d) => [d.date, d.opening, d.mustPay, d.lowest, d.moneyIn, d.closing, d.closingAll, d.status]), [
    ['2027-01-04', 1000, 1300, -300, 900, 600, 600, 'SHORT'], ['2027-01-05', 600, 0, 600, 0, 600, -100, ''],
  ]);
  assert.deepEqual([r.summary.extraNeeded, r.summary.extraBy, r.summary.shortDays], [300, '2026-12-31', 1]);
  assert.deepEqual(r.summary.lowestAll, { amount: -300, date: '2027-01-04' });
  assert.deepEqual([r.payments[0].moneyBy, r.payments[0].extra], ['2026-12-31', 300]);
  assert.deepEqual(r.months.map((m) => [m.month, m.moneyIn, m.mustPay, m.flexible, m.closing, m.closingAll]), [['2026-12', 0, 0, 0, 1000, 1000], ['2027-01', 900, 1300, 700, 600, -100]]);
});

test('FORECAST: a payment held over by a bank holiday still counts, and one before the balance does not', () => {
  const r = run([item('Held', 'OUT', 10, 25), item('Gone', 'OUT', 10, 24), item('Off', 'OUT', 10, 29, { isIncluded: false })], { to: '2026-12-31' });
  assert.deepEqual(r.days.map((d) => [d.date, d.mustPay, d.status]), [['2026-12-29', 10, 'OK']]);
});

test('CHANGES: one month can move, change or be left out', () => {
  const changes = [{ date: '2027-01-04', newDate: '2027-01-20', newAmount: 50 }, { date: '2027-02-04', newDate: '', newAmount: 0 }];
  assert.deepEqual(run([item('Loan', 'OUT', 100, 4, { changes })]).days.map((d) => [d.date, d.mustPay]), [['2027-01-20', 50], ['2027-02-04', 0]]);
  const late = run([item('Flat', 'IN', 100, 4), item('Loan', 'OUT', 100, 4)], { lateDays: 7, to: '2027-01-31' });
  assert.deepEqual(late.days.map((d) => [d.date, d.moneyIn, d.mustPay]), [['2027-01-04', 0, 100], ['2027-01-11', 100, 0]]);
});

test('RECEIVED: rent paid early is not expected again, and rent that never came is reported', () => {
  const flat = item('Flat', 'IN', 500, 28);
  const left = (receipts, balanceDate = '2026-12-24') => [...matchReceipts(flat, receipts, balanceDate)];
  assert.deepEqual(left([{ date: '2026-11-28', amount: 500 }, { date: '2026-12-22', amount: 500 }]), [['2026-11-28', 0], ['2026-12-28', 0]]);
  assert.deepEqual(left([{ date: '2026-12-22', amount: 500 }]), [['2026-11-28', 0], ['2026-12-28', 500]]);
  assert.deepEqual(left([{ date: '2026-11-28', amount: 500 }, { date: '2026-12-22', amount: 200 }]), [['2026-11-28', 0], ['2026-12-28', 300]]);
  const r = run([flat], { receipts: new Map([[flat._id, []]]), to: '2026-12-31' });
  assert.deepEqual(r.missed.get(flat._id), [{ date: '2026-11-28', amount: 500 }]);
  assert.deepEqual(r.nextRent.get(flat._id), { date: '2026-12-29', amount: 500 });
});

test('MATCH: a receipt goes to its own unit, then to the item for the whole property', () => {
  const shop = item('Shop', 'IN', 1, 1, { propertyId: 'p', unitId: 'u1' });
  const rest = item('Rest', 'IN', 1, 1, { propertyId: 'p' });
  assert.equal(rentItemFor({ propertyId: 'p', unitId: 'u1' }, [rest, shop]), shop);
  assert.equal(rentItemFor({ propertyId: 'p', unitId: 'u2' }, [rest, shop]), rest);
  assert.equal(rentItemFor({ propertyId: 'p' }, [shop]), shop);
  assert.equal(rentItemFor({ propertyId: 'p', unitId: 'u2' }, [shop]), null);
});

test('FILES: Excel has live balances and both files open, also with nothing planned', async () => {
  for (const items of [[], [item('Loan', 'OUT', 1300, 4), item('=Flat', 'IN', 900, 4)]]) {
    const report = {
      ...run(items), companyId: 'old-street', companyName: 'Old Street Holdings Ltd', today: '2026-12-29', to: '2027-02-28', lateDays: 0, cushion: 500,
      balance: 1000, balanceDate: '2026-12-24', balanceSource: 'LEDGER', collectAsAt: '2026-12-24', collectTotal: 500,
      collect: items.length ? [{ place: 'Flat', tenant: 'A Tenant', phone: '', amount: 500, unpaid: [{ due: '2026-12-04', amount: 500 }], next: null }] : [],
    };
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(await cashFlowExcel(report));
    assert.deepEqual(book.worksheets.map((s) => s.name), ['Summary', 'Day by Day', 'Money Needed by Date', 'Rent to Collect', 'Month by Month', 'Every Payment and Rent']);
    if (items.length) {
      const sheet = book.getWorksheet('Day by Day');
      assert.deepEqual([sheet.getCell('D6').value, sheet.getCell('F6').value], [{ formula: 'B6-C6', result: -300 }, { formula: 'D6+E6', result: 600 }]);
      assert.deepEqual(sheet.getCell('B7').value, { formula: 'F6', result: 600 });
    }
    assert.equal((await cashFlowPdf(report)).subarray(0, 4).toString(), '%PDF');
  }
});
