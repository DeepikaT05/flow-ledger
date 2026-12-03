import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';

const tmp = mkdtempSync(join(tmpdir(), 'marg-codes-test-'));
const origCwd = process.cwd();
process.chdir(tmp);

async function runTests() {
  try {
    const dbMod = await import(pathToFileURL(join(origCwd, 'server', 'db.ts')).href);
    const {
      sysDb, companyDb, companyRow, generateUniqueCompanyCode,
      previewNextLedgerCodes, createLedgerAtomic, migrateCompanyAndLedgerCodes,
    } = dbMod;

    console.log('1. Testing Company Code Generation (12 companies)...');
    const createdCompanyIds: number[] = [];
    const createdCodes: string[] = [];
    for (let i = 0; i < 12; i++) {
      const code = generateUniqueCompanyCode();
      assert.match(code, /^[1-9]\d{2}$/, `Code ${code} must be 100-999`);
      const r = sysDb.prepare('INSERT INTO companies (name,station,address1,address2,gstin,state,file,details,company_code) VALUES (?,?,?,?,?,?,?,?,?)')
        .run(`TEST CO ${i}`, `S${i}`, '', '', '', 'Chhattisgarh', `companies/t${i}.db`, '{}', code);
      createdCompanyIds.push(Number(r.lastInsertRowid));
      createdCodes.push(code);
    }
    assert.equal(new Set(createdCodes).size, 12, 'All 12 company codes must be unique');
    // Check non-sequential
    const nums = createdCodes.map(Number);
    const allSequential = nums.every((n, idx) => idx === 0 || n === nums[idx - 1] + 1);
    assert.equal(allSequential, false, 'Company codes must not be sequential');

    // Constraint tests on companies
    assert.throws(() => {
      sysDb.prepare('INSERT INTO companies (name,station,file,company_code) VALUES (?,?,?,?)')
        .run('DUP CO', 'D1', 'companies/dup1.db', createdCodes[0]);
    }, /UNIQUE constraint failed/i, 'Duplicate company_code must be rejected');

    assert.throws(() => {
      sysDb.prepare('INSERT INTO companies (name,station,file,company_code) VALUES (?,?,?,?)')
        .run('BAD CO', 'B1', 'companies/bad1.db', '099');
    }, /100 and 999/i, 'Out of range company_code 099 must be rejected');

    assert.throws(() => {
      sysDb.prepare('UPDATE companies SET company_code=? WHERE id=?').run('999', createdCompanyIds[0]);
    }, /permanent/i, 'Modifying company_code must be rejected by trigger');

    // Modify company details -> company_code stays unchanged
    sysDb.prepare('UPDATE companies SET name=? WHERE id=?').run('RENAMED CO 0', createdCompanyIds[0]);
    assert.equal(companyRow(createdCompanyIds[0])?.company_code, createdCodes[0], 'company_code preserved on update');

    console.log('2. Testing Independent Ledger ID Sequence & Combined 7-digit Code...');
    // Explicit 125 and 738 companies per spec examples
    const r125 = sysDb.prepare('INSERT INTO companies (name,station,file,company_code) VALUES (?,?,?,?)')
      .run('JEWELLERY COMPANY', 'JWL', 'companies/co125.db', '125');
    const id125 = Number(r125.lastInsertRowid);
    const r738 = sysDb.prepare('INSERT INTO companies (name,station,file,company_code) VALUES (?,?,?,?)')
      .run('ELECTRONICS COMPANY', 'ELC', 'companies/co738.db', '738');
    const id738 = Number(r738.lastInsertRowid);

    const db125 = companyDb(companyRow(id125)!);
    const db738 = companyDb(companyRow(id738)!);
    // Clear initial system ledgers in test DB to test exact 1001 start
    db125.exec('DELETE FROM ledgers');
    db738.exec('DELETE FROM ledgers');
    sysDb.prepare('DELETE FROM company_ledger_sequences WHERE company_id IN (?,?)').run(id125, id738);

    const p125 = previewNextLedgerCodes(id125);
    assert.equal(p125.next_ledger_code, '1001');
    assert.equal(p125.next_unique_ledger_code, '1251001');

    const insLedger = (cid: number, d: any, name: string) =>
      createLedgerAtomic(cid, d, (c: any) => {
        const res = d.prepare('INSERT INTO ledgers (name,group_id,company_id,ledger_code,unique_ledger_code) VALUES (?,1,?,?,?)')
          .run(name, c.company_id, c.ledger_code, c.unique_ledger_code);
        return { id: Number(res.lastInsertRowid), ...c };
      }).result;

    const l1 = insLedger(id125, db125, 'Ledger 1');
    const l2 = insLedger(id125, db125, 'Ledger 2');
    const l3 = insLedger(id125, db125, 'Ledger 3');
    assert.equal(l1.unique_ledger_code, '1251001');
    assert.equal(l2.unique_ledger_code, '1251002');
    assert.equal(l3.unique_ledger_code, '1251003');

    const e1 = insLedger(id738, db738, 'Ledger 1');
    const e2 = insLedger(id738, db738, 'Ledger 2');
    assert.equal(e1.ledger_code, '1001');
    assert.equal(e1.unique_ledger_code, '7381001');
    assert.equal(e2.unique_ledger_code, '7381002');

    // Delete Ledger 2 (1002) and ensure 1002 is NOT reused
    db125.prepare('DELETE FROM ledgers WHERE id=?').run(l2.id);
    const l4 = insLedger(id125, db125, 'Ledger 4');
    assert.equal(l4.ledger_code, '1004', 'Deleted ledger ID 1002 must not be reused');
    assert.equal(l4.unique_ledger_code, '1251004');

    // Modify Ledger 1 -> IDs remain unchanged, manual update rejected
    db125.prepare('UPDATE ledgers SET name=? WHERE id=?').run('Ledger 1 Renamed', l1.id);
    const l1After = db125.prepare('SELECT * FROM ledgers WHERE id=?').get(l1.id) as any;
    assert.equal(l1After.unique_ledger_code, '1251001');

    assert.throws(() => {
      db125.prepare('UPDATE ledgers SET ledger_code=? WHERE id=?').run('9999', l1.id);
    }, /permanent/i, 'Modifying ledger_code must be rejected');

    assert.throws(() => {
      db125.prepare('INSERT INTO ledgers (name,group_id,company_id,ledger_code,unique_ledger_code) VALUES (?,1,?,?,?)')
        .run('Dup Code', id125, '1001', '1251001');
    }, /UNIQUE constraint failed/i, 'Duplicate (company_id, ledger_code) / unique_ledger_code must be rejected');

    console.log('3. Testing Concurrency & Rollback Consistency...');
    const concResults = await Promise.all(
      Array.from({ length: 10 }, (_, idx) =>
        Promise.resolve().then(() => insLedger(id125, db125, `Concurrent ${idx}`))
      ),
    );
    const concCodes = concResults.map((x) => x.ledger_code);
    assert.equal(new Set(concCodes).size, 10, '10 concurrent ledger inserts must get 10 distinct IDs');
    assert.deepEqual(concCodes, ['1005', '1006', '1007', '1008', '1009', '1010', '1011', '1012', '1013', '1014']);

    // Failed insert (duplicate name) must roll back sequence
    assert.throws(() => insLedger(id125, db125, 'Ledger 1 Renamed'), /UNIQUE constraint failed/i);
    const afterFail = insLedger(id125, db125, 'After Fail');
    assert.equal(afterFail.ledger_code, '1015', 'Failed ledger insert must roll back sequence cleanly');

    console.log('4. Testing Legacy Data Migration & Idempotency...');
    const rLeg = sysDb.prepare('INSERT INTO companies (name,station,file,company_code) VALUES (?,?,?,NULL)')
      .run('LEGACY CO', 'LEG', 'companies/legacy.db');
    const idLeg = Number(rLeg.lastInsertRowid);
    const dbLeg = companyDb({ id: idLeg, name: 'LEGACY CO', station: 'LEG', address1: '', address2: '', gstin: '', state: '', file: 'companies/legacy.db', company_code: null });
    // Insert a legacy ledger with NULL codes and opening balance
    dbLeg.prepare('INSERT INTO ledgers (name,group_id,opening,opening_type) VALUES (?,1,5000,\'Dr\')').run('Legacy Party');
    const mig1 = migrateCompanyAndLedgerCodes(idLeg);
    assert.equal(mig1.companiesUpdated, 1);
    assert.ok(mig1.ledgersUpdated >= 1);
    const legCo = companyRow(idLeg)!;
    assert.match(legCo.company_code!, /^[1-9]\d{2}$/);
    const legLedgers = dbLeg.prepare('SELECT * FROM ledgers ORDER BY id').all() as any[];
    assert.equal(legLedgers[0].ledger_code, '1001');
    assert.equal(legLedgers[0].unique_ledger_code, `${legCo.company_code}1001`);
    assert.equal(legLedgers.find((x) => x.name === 'Legacy Party').opening, 5000);

    // Idempotency check
    const mig2 = migrateCompanyAndLedgerCodes(idLeg);
    assert.equal(mig2.companiesUpdated, 0);
    assert.equal(mig2.ledgersUpdated, 0);

    console.log('ALL TESTS PASSED SUCCESSFULLY!');
  } finally {
    process.chdir(origCwd);
    try { rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

runTests();
