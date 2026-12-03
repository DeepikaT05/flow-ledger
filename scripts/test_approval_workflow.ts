import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';

const tmp = mkdtempSync(join(tmpdir(), 'marg-approval-test-'));
const origCwd = process.cwd();
process.chdir(tmp);

async function runTests() {
  try {
    const dbMod = await import(pathToFileURL(join(origCwd, 'server', 'db.ts')).href);
    const { sysDb, companyDb, companyRow, generateUniqueCompanyCode, migrateCompanyAndLedgerCodes, createLedgerAtomic } = dbMod;

    // Create test company
    const code = generateUniqueCompanyCode();
    const r = sysDb.prepare('INSERT INTO companies (name,station,file,company_code) VALUES (?,?,?,?)')
      .run('APPROVAL TEST CO', 'TST', 'companies/app_test.db', code);
    const cid = Number(r.lastInsertRowid);
    const co = companyRow(cid)!;
    const d = companyDb(co);
    migrateCompanyAndLedgerCodes(cid);

    // 1. Create ledger in Pending Approval with account_no
    const { result: lid } = createLedgerAtomic(cid, d, (c: any) => {
      const ins = d.prepare(`INSERT INTO ledgers (name,group_id,credit_limit,account_no,company_id,ledger_code,unique_ledger_code,approval_status,created_by,created_by_name,created_at,approval_remarks)
        VALUES (?,1,5000,'AC-998877',?,?,?,'Pending Approval',2,'CASHIER1',datetime('now','localtime'),'')`)
        .run('Test Customer', c.company_id, c.ledger_code, c.unique_ledger_code);
      const id = Number(ins.lastInsertRowid);
      d.prepare("INSERT INTO ledger_approval_history (ledger_id,previous_status,new_status,action_by_id,action_by_name,remarks) VALUES (?,'','Pending Approval',2,'CASHIER1','Created')").run(id);
      return id;
    });

    const l0 = d.prepare('SELECT * FROM ledgers WHERE id=?').get(lid) as any;
    assert.equal(l0.approval_status, 'Pending Approval');
    assert.equal(l0.account_no, 'AC-998877');

    // 2. Transition through Inactive -> Rejected -> Changes Requested -> Resubmit -> Active
    const transition = (action: string, newStatus: string, remarks: string) => {
      d.exec('BEGIN IMMEDIATE');
      const cur = d.prepare('SELECT approval_status FROM ledgers WHERE id=?').get(lid) as any;
      d.prepare('UPDATE ledgers SET approval_status=?, approval_remarks=? WHERE id=?').run(newStatus, remarks, lid);
      d.prepare('INSERT INTO ledger_approval_history (ledger_id,previous_status,new_status,action_by_id,action_by_name,remarks) VALUES (?,?,?,?,?,?)')
        .run(lid, cur.approval_status, newStatus, 1, 'NK', remarks);
      d.exec('COMMIT');
    };

    transition('inactive', 'Inactive', 'Keep inactive for now');
    assert.equal((d.prepare('SELECT approval_status FROM ledgers WHERE id=?').get(lid) as any).approval_status, 'Inactive');

    transition('reject', 'Rejected', 'Invalid GSTIN');
    const lRej = d.prepare('SELECT approval_status, approval_remarks FROM ledgers WHERE id=?').get(lid) as any;
    assert.equal(lRej.approval_status, 'Rejected');
    assert.equal(lRej.approval_remarks, 'Invalid GSTIN');

    transition('request_changes', 'Changes Requested', 'Update phone number');
    assert.equal((d.prepare('SELECT approval_status FROM ledgers WHERE id=?').get(lid) as any).approval_status, 'Changes Requested');

    // Resubmit on edit
    d.prepare("UPDATE ledgers SET phone='9999999999', approval_status='Pending Approval', approval_remarks='Resubmitted' WHERE id=?").run(lid);
    d.prepare("INSERT INTO ledger_approval_history (ledger_id,previous_status,new_status,action_by_id,action_by_name,remarks) VALUES (?,'Changes Requested','Pending Approval',2,'CASHIER1','Resubmitted')").run(lid);

    transition('approve', 'Active', 'Verified');
    assert.equal((d.prepare('SELECT approval_status FROM ledgers WHERE id=?').get(lid) as any).approval_status, 'Active');

    const hist = d.prepare('SELECT * FROM ledger_approval_history WHERE ledger_id=? ORDER BY id').all(lid) as any[];
    assert.equal(hist.length, 6);
    assert.deepEqual(hist.map((x) => x.new_status), [
      'Pending Approval', 'Inactive', 'Rejected', 'Changes Requested', 'Pending Approval', 'Active',
    ]);

    console.log('APPROVAL WORKFLOW DB & HISTORY TESTS PASSED!');
  } finally {
    process.chdir(origCwd);
    try { rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

runTests();
