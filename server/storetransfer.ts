// STORE TRANSFER (Transactions → Stock Issue → party "STORE T/F"): moves stock from one store to another.
// It never touches a ledger or the total stock — only where the stock lies.
//
// Stock of a product in a store =
//   its own store (item master)  → total stock − what lies in the other stores
//   any other store              → transfers in − transfers out ± bills made from that store
//                                  (bill_items.store_id, set only when the goods had been moved there)
import type { Express, Request, Response, NextFunction } from 'express';
import type { SQLInputValue } from 'node:sqlite';
import { db, tx, type Row } from './db.ts';

type H = (req: Request, res: Response) => unknown;
interface Deps {
  h: (fn: H) => (req: Request, res: Response, next: NextFunction) => void;
  isoDate: (v: unknown) => string;
  stockSql: string; batchSql: string; itemStore: string; inTypes: string; outTypes: string;
  jwRefRows: (where: string, ...args: SQLInputValue[]) => Row[];
}
interface Move { item_id: number; batch_id: number; store_id: number; q: number; g: number }
interface StoreLevel { qty: number; gross: number; batches: Map<number, number> }

const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const r2 = (n: number) => Math.round(n * 100) / 100;
const r3 = (n: number) => Math.round(n * 1000) / 1000;
const EPS = 0.0005;

export function registerStoreTransfers(app: Express, d: Deps) {
  const { h, isoDate } = d;
  const sign = `CASE WHEN b.type IN (${d.inTypes}) THEN 1 WHEN b.type IN (${d.outTypes}) THEN -1 ELSE 0 END`;

  // ------------------------------------------------------------ store-wise stock
  /** What moved in / out of each store by transfers and by bills made from a store that is not the product's own. */
  function moves(itemId = 0, exclude = 0): Move[] {
    const one = itemId ? 'AND x.item_id=:item' : '';
    return db.prepare(`SELECT item_id, batch_id, store_id, SUM(q) AS q, SUM(g) AS g FROM (
        SELECT x.item_id, COALESCE(x.batch_id,0) AS batch_id, t.to_store AS store_id, x.qty AS q, x.gross AS g
          FROM store_transfer_items x JOIN store_transfers t ON t.id=x.transfer_id WHERE t.id<>:ex ${one}
        UNION ALL
        SELECT x.item_id, COALESCE(x.batch_id,0), t.from_store, -x.qty, -x.gross
          FROM store_transfer_items x JOIN store_transfers t ON t.id=x.transfer_id WHERE t.id<>:ex ${one}
        UNION ALL
        SELECT x.item_id, COALESCE(x.batch_id,0), x.store_id, (${sign})*(x.qty+x.free), (${sign})*COALESCE(json_extract(x.jw,'$.gross'),0)
          FROM bill_items x JOIN bills b ON b.id=x.bill_id WHERE x.store_id IS NOT NULL ${one}
      ) GROUP BY item_id, batch_id, store_id`).all(itemId ? { ex: exclude, item: itemId } : { ex: exclude }) as unknown as Move[];
  }
  const anyMoves = () => !!db.prepare('SELECT 1 FROM store_transfer_items LIMIT 1').get() || !!db.prepare('SELECT 1 FROM bill_items WHERE store_id IS NOT NULL LIMIT 1').get();
  const hasMoves = (itemId: number) => !!db.prepare('SELECT 1 FROM store_transfer_items WHERE item_id=? LIMIT 1').get(itemId)
    || !!db.prepare('SELECT 1 FROM bill_items WHERE item_id=? AND store_id IS NOT NULL LIMIT 1').get(itemId);
  const storeName = (id: number) => (db.prepare('SELECT name FROM stores WHERE id=?').get(id) as { name: string } | undefined)?.name ?? 'MAIN STORE';
  const homeOf = (itemId: number) => (db.prepare(`SELECT ${d.itemStore} AS s FROM items i WHERE i.id=?`).get(itemId) as { s: number } | undefined)?.s ?? 1;

  /** Quantity per item per store, only for the items that were ever moved: item → store → qty / gross weight (own store left out). */
  function awayMap(list: Move[], home: (item: number) => number) {
    const out = new Map<number, Map<number, { qty: number; gross: number }>>();
    for (const m of list) {
      const by = out.get(m.item_id) ?? new Map<number, { qty: number; gross: number }>();
      out.set(m.item_id, by);
      if (m.store_id === home(m.item_id)) continue;
      const cur = by.get(m.store_id) ?? { qty: 0, gross: 0 };
      cur.qty = r3(cur.qty + num(m.q)); cur.gross = r3(cur.gross + num(m.g));
      by.set(m.store_id, cur);
    }
    return out;
  }
  interface ItemRow { id: number; name: string; pack: string; unit: string; company: string; details: string; store_id: number; stock: number; opening_stock: number; min_stock: number; mrp: number; sale_rate: number; purchase_rate: number; gst_rate: number }
  const allItems = () => db.prepare(`${d.stockSql} ORDER BY i.name`).all() as unknown as ItemRow[];
  /** Stock of `it` in the stores of `set` (away = its part of awayMap). */
  function stockIn(it: ItemRow, away: Map<number, { qty: number }> | undefined, set: Set<number>) {
    if (!away) return set.has(it.store_id) ? it.stock : 0;
    let q = 0, others = 0;
    for (const [s, v] of away) { others += v.qty; if (set.has(s)) q += v.qty; }
    if (set.has(it.store_id)) q += it.stock - others;
    return r3(q);
  }

  /** The products of a store with the stock lying there: kept there by the item master, or moved there. */
  function itemsOfStore(storeId: number) {
    if (!anyMoves()) return db.prepare(`${d.stockSql} WHERE ${d.itemStore}=? ORDER BY i.name`).all(storeId);
    const items = allItems();
    const home = new Map(items.map((i) => [i.id, i.store_id]));
    const away = awayMap(moves(), (id) => home.get(id) ?? 1);
    const set = new Set([storeId]);
    return items.filter((i) => i.store_id === storeId || away.get(i.id)?.has(storeId))
      .map((i) => ({ ...i, total_stock: i.stock, stock: stockIn(i, away.get(i.id), set) }));
  }

  /** One product, store by store and batch by batch. Batch 0 = stock that carries no batch. */
  function levels(itemId: number, exclude = 0) {
    const it = db.prepare(`${d.stockSql} WHERE i.id=?`).get(itemId) as unknown as ItemRow | undefined;
    if (!it) throw new Error('Product not found');
    const batches = db.prepare(`SELECT * FROM (${d.batchSql}) bs WHERE bs.item_id=? ORDER BY CASE WHEN COALESCE(bs.expiry,'')='' THEN 1 ELSE 0 END, bs.expiry, bs.id`).all(itemId) as unknown as (Row & { id: number; stock: number })[];
    const stores = new Map<number, StoreLevel>();
    const at = (s: number) => { let l = stores.get(s); if (!l) { l = { qty: 0, gross: 0, batches: new Map() }; stores.set(s, l); } return l; };
    const own = at(it.store_id);
    own.qty = num(it.stock);
    for (const b of batches) if (b.id) own.batches.set(b.id, num(b.stock));
    for (const m of moves(itemId, exclude)) {
      if (m.store_id === it.store_id) continue;
      const l = at(m.store_id);
      l.qty += m.q; l.gross += m.g; own.qty -= m.q;
      if (m.batch_id) {
        l.batches.set(m.batch_id, (l.batches.get(m.batch_id) ?? 0) + m.q);
        own.batches.set(m.batch_id, (own.batches.get(m.batch_id) ?? 0) - m.q);
      }
    }
    for (const l of stores.values()) {
      l.qty = r3(l.qty);
      let left = l.qty;
      for (const [k, q] of l.batches) { l.batches.set(k, r3(q)); left -= q; }
      l.batches.set(0, r3(left));
    }
    return { it, batches, stores };
  }

  /** Batch window: the batches of a product with the stock lying in these stores. */
  function batchesOfStores(itemId: number, set: Set<number>) {
    const { batches, stores } = levels(itemId);
    const q = (batch: number) => r3([...stores].reduce((s, [id, l]) => s + (set.has(id) ? l.batches.get(batch) ?? 0 : 0), 0));
    return batches.map((b) => ({ ...b, total_stock: b.stock, stock: q(b.id) }));
  }

  /** The store a bill line's goods leave / come into: null = the product's own store. */
  function lineStore(billStore: unknown, itemId: number): number | null {
    const s = Number(billStore);
    if (!(s > 0) || s === homeOf(itemId)) return null;
    return db.prepare('SELECT 1 FROM store_transfer_items x JOIN store_transfers t ON t.id=x.transfer_id WHERE x.item_id=? AND t.to_store=? LIMIT 1').get(itemId, s) ? s : null;
  }

  /** Items that were moved between stores: what lies where (Current Stock's store filter). */
  app.get('/api/items/store-stock', h(() => {
    if (!anyMoves()) return [];
    const names = new Map((db.prepare('SELECT id, name FROM stores').all() as { id: number; name: string }[]).map((s) => [s.id, s.name]));
    const homes = new Map((db.prepare(`SELECT i.id, ${d.itemStore} AS s FROM items i`).all() as { id: number; s: number }[]).map((r) => [r.id, r.s]));
    return [...awayMap(moves(), (id) => homes.get(id) ?? 1)].map(([item_id, by]) => ({
      item_id, stores: [...by].map(([id, v]) => ({ id, name: names.get(id) ?? 'MAIN STORE', qty: v.qty, gross: v.gross })),
    }));
  }));

  // ------------------------------------------------------------ challan series + number
  const seriesList = () => db.prepare('SELECT id, code, name FROM store_transfer_series ORDER BY code').all() as { id: number; code: string; name: string }[];
  function nextNo(code: string) {
    const last = (db.prepare(`SELECT MAX(CAST(substr(no,?) AS INTEGER)) AS n FROM store_transfers WHERE no GLOB ?`)
      .get(code.length + 1, `${code}[0-9][0-9][0-9][0-9][0-9][0-9]`) as { n: number | null }).n ?? 0;
    return `${code}${String(last + 1).padStart(6, '0')}`;
  }
  const seriesBody = (b: Row, id = 0) => {
    const code = String(b.code ?? '').trim().toUpperCase(), name = String(b.name ?? '').trim().toUpperCase();
    if (!/^[A-Z0-9]{1,4}$/.test(code)) throw new Error('Series code must be 1 to 4 letters / numbers');
    if (!name) throw new Error('Enter the Series name');
    if (db.prepare('SELECT 1 FROM store_transfer_series WHERE code=? AND id<>?').get(code, id)) throw new Error(`Series "${code}" already exists`);
    return { code, name };
  };
  app.get('/api/store-transfers/series', h(() => seriesList()));
  app.post('/api/store-transfers/series', h((req) => {
    const s = seriesBody(req.body ?? {});
    return { id: Number(db.prepare('INSERT INTO store_transfer_series (code,name) VALUES (?,?)').run(s.code, s.name).lastInsertRowid) };
  }));
  app.put('/api/store-transfers/series/:id', h((req) => {
    const id = Number(req.params.id);
    const s = seriesBody(req.body ?? {}, id);
    if (!db.prepare('UPDATE store_transfer_series SET code=?, name=? WHERE id=?').run(s.code, s.name, id).changes) throw new Error('Series not found');
    return { ok: true };
  }));
  app.delete('/api/store-transfers/series/:id', h((req) => {
    if (seriesList().length < 2) throw new Error('At least one series is needed');
    if (!db.prepare('DELETE FROM store_transfer_series WHERE id=?').run(Number(req.params.id)).changes) throw new Error('Series not found');
    return { ok: true };
  }));
  app.get('/api/store-transfers/next-no', h((req) => {
    const code = String(req.query.series ?? '').trim().toUpperCase() || (seriesList()[0]?.code ?? 'ST00');
    return { no: nextNo(code) };
  }));

  // ------------------------------------------------------------ picking the goods
  const storePair = (q: Record<string, unknown>) => {
    const from = Number(q.from_store), to = Number(q.to_store);
    for (const [id, label] of [[from, 'FROM'], [to, 'TO']] as [number, string][]) {
      if (!db.prepare('SELECT 1 FROM stores WHERE id=?').get(id)) throw new Error(`Select the ${label} store`);
    }
    if (from === to) throw new Error('FROM store and TO store cannot be the same');
    return { from, to };
  };
  /** STORE:<from> list: every product with its stock in the FROM and the TO store. `edit` = the challan being altered (its own goods count as not moved). */
  function itemsFromTo(from: number, to: number, edit: number) {
    const items = allItems();
    const home = new Map(items.map((i) => [i.id, i.store_id]));
    const away = awayMap(moves(0, edit), (id) => home.get(id) ?? 1);
    const F = new Set([from]), T = new Set([to]);
    return items.map((i) => ({ ...i, from_stock: stockIn(i, away.get(i.id), F), to_stock: stockIn(i, away.get(i.id), T) }));
  }
  app.get('/api/store-transfers/items', h((req) => {
    const { from, to } = storePair(req.query);
    return itemsFromTo(from, to, Number(req.query.edit) || 0);
  }));
  /** Batches of a product lying in a store; batch 0 = stock without a batch. */
  function storeBatches(itemId: number, store: number, edit: number) {
    const { it, batches, stores } = levels(itemId, edit);
    const lvl = stores.get(store);
    const rows = batches.filter((b) => b.id).map((b) => ({ batch_id: b.id, batch: String(b.batch ?? ''), expiry: String(b.expiry ?? ''), mrp: num(b.mrp) || num(it.mrp), rate: num(b.rate) || num(it.sale_rate), stock: lvl?.batches.get(b.id) ?? 0 }));
    const loose = lvl?.batches.get(0) ?? 0;
    if (!rows.length || loose > EPS) {
      const p = batches.find((b) => !b.id);
      rows.push({ batch_id: 0, batch: p && String(p.batch) !== 'OPENING' ? String(p.batch) : '', expiry: String(p?.expiry ?? ''), mrp: num(it.mrp), rate: num(it.sale_rate), stock: loose });
    }
    return { stock: lvl?.qty ?? 0, rows };
  }
  app.get('/api/store-transfers/batches', h((req) => storeBatches(Number(req.query.item), Number(req.query.store), Number(req.query.edit) || 0)));

  /** SELECT options other than Manual: the lines Marg fills in by itself, never more than the FROM store has. */
  app.get('/api/store-transfers/load', h((req) => {
    const { from, to } = storePair(req.query);
    const edit = Number(req.query.edit) || 0, mode = String(req.query.mode);
    const wholesale = req.query.kind === 'WHOLESALE';
    const list = itemsFromTo(from, to, edit).filter((i) => i.from_stock > EPS);
    const want: { item: (typeof list)[number]; qty: number; batch_id?: number }[] = [];
    const period = () => {
      const f = isoDate(req.query.from), t = isoDate(req.query.to);
      if (f > t) throw new Error('From date is after To date');
      const sum = (types: string) => new Map((db.prepare(`SELECT bi.item_id AS id, SUM(bi.qty+bi.free) AS q FROM bill_items bi JOIN bills b ON b.id=bi.bill_id
        WHERE b.type IN (${types}) AND b.date BETWEEN ? AND ? GROUP BY bi.item_id`).all(f, t) as { id: number; q: number }[]).map((r) => [r.id, r.q]));
      return { sold: sum(`'SALE','SALE_CHALLAN','COUNTER_SALE'`), bought: sum(`'PURCHASE','PURCHASE_CHALLAN'`) };
    };
    if (mode === 'balance') for (const item of list) want.push({ item, qty: item.from_stock });
    else if (mode === 'minimum') for (const item of list) want.push({ item, qty: num(item.min_stock) - item.to_stock });
    else if (mode === 'issue') { const p = period(); for (const item of list) want.push({ item, qty: p.sold.get(item.id) ?? 0 }); }
    else if (mode === 'receive-issue') {
      const p = period();
      for (const item of list) if (p.sold.get(item.id) && p.bought.get(item.id)) want.push({ item, qty: p.bought.get(item.id)! - p.sold.get(item.id)! });
    } else if (mode === 'bill') {
      const byId = new Map(list.map((i) => [i.id, i]));
      const lines = db.prepare(`SELECT bi.item_id, COALESCE(bi.batch_id,0) AS batch_id, SUM(bi.qty+bi.free) AS q FROM bill_items bi JOIN bills b ON b.id=bi.bill_id
        WHERE b.id=? AND b.type IN ('PURCHASE','PURCHASE_CHALLAN') GROUP BY bi.item_id, bi.batch_id ORDER BY MIN(bi.id)`).all(Number(req.query.bill_id)) as { item_id: number; batch_id: number; q: number }[];
      if (!lines.length) throw new Error('Select a purchase bill');
      for (const l of lines) { const item = byId.get(l.item_id); if (item) want.push({ item, qty: l.q, batch_id: l.batch_id }); }
    } else throw new Error('Choose what to load');
    const out: Row[] = [];
    for (const w of want) {
      let left = r3(Math.min(w.qty, w.item.from_stock));
      if (left <= EPS) continue;
      const bs = storeBatches(w.item.id, from, edit).rows.filter((b) => b.stock > EPS);
      if (w.batch_id) bs.sort((a, b) => Number(b.batch_id === w.batch_id) - Number(a.batch_id === w.batch_id));
      for (const b of w.batch_id && bs[0]?.batch_id === w.batch_id ? bs.slice(0, 1) : bs) {
        const q = r3(Math.min(left, b.stock));
        if (q <= EPS) break;
        out.push({ item_id: w.item.id, item_name: w.item.name, details: w.item.details, unit: w.item.unit, pack: w.item.pack, gst_rate: w.item.gst_rate,
          batch_id: b.batch_id, batch: b.batch, expiry: b.expiry, mrp: b.mrp, rate: wholesale ? b.rate : b.mrp || b.rate, qty: q, from_stock: w.item.from_stock, to_stock: w.item.to_stock, batch_stock: b.stock });
        left = r3(left - q);
      }
    }
    return out;
  }));

  // ------------------------------------------------------------ save / modify / delete
  const HEAD = `SELECT t.*, f.name AS from_name, g.name AS to_name, m.name AS mr_name FROM store_transfers t
    LEFT JOIN stores f ON f.id=t.from_store LEFT JOIN stores g ON g.id=t.to_store LEFT JOIN salesmen m ON m.id=t.mr_id`;
  const linesOf = (id: number) => db.prepare(`SELECT x.*, i.name AS item_name, i.unit, i.pack, i.details, i.hsn FROM store_transfer_items x JOIN items i ON i.id=x.item_id
    WHERE x.transfer_id=? ORDER BY x.id`).all(id) as Row[];
  const getOne = (id: number) => {
    const t = db.prepare(`${HEAD} WHERE t.id=?`).get(id) as Row | undefined;
    if (!t) throw new Error('Store Transfer not found');
    return { ...t, lines: linesOf(id) };
  };

  /** No store may go below zero because of this change (one that was already below may stay so). */
  function guarded<T>(items: Set<number>, from: number, change: () => T): T {
    const snap = () => new Map([...items].map((id) => [id, levels(id)]));
    const before = snap();
    const out = change();
    for (const [id, now] of snap()) {
      const was = before.get(id)!;
      for (const [store, l] of now.stores) {
        const old = was.stores.get(store);
        const fail = (stock: number, had: number, batch = '') => {
          if (stock >= -EPS || stock >= had - EPS) return;
          const what = `${String(now.it.name)}${batch ? ` (batch ${batch})` : ''}`;
          throw new Error(store === from
            ? `${what}: only ${Math.max(0, had)} in ${storeName(store)}`
            : `${what}: goods have already been sold or moved out of ${storeName(store)} — stock there would become ${stock}`);
        };
        fail(l.qty, old?.qty ?? 0);
        for (const [b, q] of l.batches) {
          const row = now.batches.find((x) => x.id === b);
          fail(q, old?.batches.get(b) ?? 0, b ? String(row?.batch ?? '') || `#${b}` : '-');
        }
      }
    }
    return out;
  }

  /** Weight that goes with a jewellery line: by its tag (Ref.), else the item master's own weight per piece. */
  function grossOf(itemId: number, batch: string, qty: number) {
    if (batch) {
      const ref = d.jwRefRows('AND bi.item_id=? AND UPPER(TRIM(bi.batch))=?', itemId, batch)[0];
      if (ref) return r3(num(ref.gross) / Math.max(1, num(ref.sets)) * qty);
    }
    const it = db.prepare(`SELECT opening_stock, COALESCE(json_extract(details,'$.jw_gw'), json_extract(details,'$.jw_weight'), 0) AS g FROM items WHERE id=?`).get(itemId) as { opening_stock: number; g: number };
    return r3(num(it.g) / Math.max(1, num(it.opening_stock)) * qty);
  }

  function save(b: Row, by: string, id = 0) {
    const { from, to } = storePair(b);
    const date = isoDate(b.date);
    const kind = b.kind === 'WHOLESALE' ? 'WHOLESALE' : 'RETAIL';
    const tax = b.tax ? 1 : 0;
    const mr = Number(b.mr_id) > 0 ? Number(b.mr_id) : null;
    if (mr && !db.prepare('SELECT 1 FROM salesmen WHERE id=?').get(mr)) throw new Error('M.R. not found');
    const raw = (Array.isArray(b.lines) ? b.lines : []) as Row[];
    const lines = raw.filter((l) => Number(l.item_id) > 0 && num(l.qty) !== 0).map((l) => {
      const it = db.prepare('SELECT id, name, mrp, gst_rate FROM items WHERE id=?').get(Number(l.item_id)) as Row | undefined;
      if (!it) throw new Error('Product not found');
      const qty = r3(num(l.qty)), rate = num(l.rate), disc = num(l.disc_pct);
      if (qty <= 0) throw new Error(`${it.name}: quantity must be more than 0`);
      if (rate < 0) throw new Error(`${it.name}: rate cannot be negative`);
      if (disc < 0 || disc > 100) throw new Error(`${it.name}: discount must be between 0 and 100`);
      const bid = Number(l.batch_id) > 0 ? Number(l.batch_id) : null;
      const bt = bid ? db.prepare('SELECT batch, expiry, mrp FROM batches WHERE id=? AND item_id=?').get(bid, Number(it.id)) as Row | undefined : undefined;
      if (bid && !bt) throw new Error(`${it.name}: batch not found`);
      const batch = String(bt?.batch ?? l.batch ?? '').trim().toUpperCase();
      const gross = r2(qty * rate), amount = r2(gross * (1 - disc / 100));
      const gst = num(it.gst_rate);
      return { item_id: Number(it.id), batch_id: bid, batch, expiry: String(bt?.expiry ?? l.expiry ?? ''), qty, rate, disc, mrp: num(bt?.mrp) || num(it.mrp), gst, amount, value: gross, taxAmt: tax ? r2(amount * gst / 100) : 0, gross: grossOf(Number(it.id), batch, qty) };
    });
    if (!lines.length) throw new Error('Enter at least one product with quantity');
    return tx(() => {
      const old = id ? getOne(id) as Row & { lines: Row[] } : null;
      const no = String(b.no ?? '').trim().toUpperCase() || (old ? String(old.no) : nextNo(String(b.series ?? '').trim().toUpperCase() || (seriesList()[0]?.code ?? 'ST00')));
      if (no.length > 20) throw new Error('Challan No. is too long');
      if (db.prepare('SELECT 1 FROM store_transfers WHERE no=? AND id<>?').get(no, id)) throw new Error(`Challan No. ${no} already exists`);
      const sum = (f: (l: (typeof lines)[number]) => number) => r2(lines.reduce((s, l) => s + f(l), 0));
      const gross = sum((l) => l.value), taxable = sum((l) => l.amount), taxAmt = sum((l) => l.taxAmt);
      const head = [no, date, kind, mr, from, to, tax, String(b.remark ?? '').trim().slice(0, 200), r3(lines.reduce((s, l) => s + l.qty, 0)), gross, r2(gross - taxable), taxable, taxAmt, r2(taxable + taxAmt)] as SQLInputValue[];
      const touched = new Set([...lines.map((l) => l.item_id), ...(old?.lines ?? []).map((l) => Number(l.item_id))]);
      return guarded(touched, from, () => {
        let tid = id;
        if (tid) {
          db.prepare(`UPDATE store_transfers SET no=?,date=?,kind=?,mr_id=?,from_store=?,to_store=?,tax=?,remark=?,qty=?,gross=?,discount=?,taxable=?,tax_amt=?,net=?,
            modified_by=?, modified_at=datetime('now','localtime'), modify_count=modify_count+1 WHERE id=?`).run(...head, by, tid);
          db.prepare('DELETE FROM store_transfer_items WHERE transfer_id=?').run(tid);
        } else {
          tid = Number(db.prepare(`INSERT INTO store_transfers (no,date,kind,mr_id,from_store,to_store,tax,remark,qty,gross,discount,taxable,tax_amt,net,created_by)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(...head, by).lastInsertRowid);
        }
        const ins = db.prepare(`INSERT INTO store_transfer_items (transfer_id,item_id,batch_id,batch,expiry,qty,rate,disc_pct,mrp,gst_rate,amount,tax,gross) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`);
        for (const l of lines) ins.run(tid, l.item_id, l.batch_id, l.batch, l.expiry, l.qty, l.rate, l.disc, l.mrp, l.gst, l.amount, l.taxAmt, l.gross);
        return { id: tid, no, net: r2(taxable + taxAmt) };
      });
    });
  }
  const who = (req: Request) => String((req as unknown as { auth?: { name?: string } }).auth?.name ?? '');
  app.get('/api/store-transfers', h((req) => {
    const { from = '0000-01-01', to = '9999-12-31' } = req.query as Record<string, string>;
    return db.prepare(`${HEAD} WHERE t.date BETWEEN ? AND ? ORDER BY t.date DESC, t.id DESC`).all(from, to);
  }));
  /** Purchase bills to load from (SELECT → Bill Bases). */
  app.get('/api/store-transfers/purchase-bills', h(() => db.prepare(`SELECT b.id, b.no, COALESCE(b.ref_no,'') AS ref_no, b.date, COALESCE(l.name,'') AS party,
      (SELECT COUNT(*) FROM bill_items bi WHERE bi.bill_id=b.id) AS items
    FROM bills b LEFT JOIN ledgers l ON l.id=b.party_id WHERE b.type IN ('PURCHASE','PURCHASE_CHALLAN') ORDER BY b.date DESC, b.id DESC LIMIT 2000`).all()));
  app.get('/api/store-transfers/last', h(() => db.prepare('SELECT id, no, date, net FROM store_transfers ORDER BY id DESC LIMIT 1').get() ?? null));
  app.get('/api/store-transfers/:id', h((req) => getOne(Number(req.params.id))));
  app.post('/api/store-transfers', h((req) => save(req.body ?? {}, who(req))));
  app.put('/api/store-transfers/:id', h((req) => { getOne(Number(req.params.id)); return save(req.body ?? {}, who(req), Number(req.params.id)); }));
  app.delete('/api/store-transfers/:id', h((req) => tx(() => {
    const t = getOne(Number(req.params.id)) as Row & { lines: Row[] };
    return guarded(new Set(t.lines.map((l) => Number(l.item_id))), 0, () => {
      db.prepare('DELETE FROM store_transfer_items WHERE transfer_id=?').run(Number(t.id));
      db.prepare('DELETE FROM store_transfers WHERE id=?').run(Number(t.id));
      return { ok: true };
    });
  })));

  // ------------------------------------------------------------ reports
  app.get('/api/reports/store-transfers', h((req) => {
    const { from = '0000-01-01', to = '9999-12-31' } = req.query as Record<string, string>;
    return db.prepare(`SELECT t.id, t.no, t.date, t.remark, t.kind, f.name AS from_name, g.name AS to_name, m.name AS mr_name, t.created_by,
        i.name AS item_name, i.unit, i.pack, x.item_id, x.batch, x.expiry, x.qty, x.rate, x.disc_pct, x.mrp, x.amount, x.tax
      FROM store_transfer_items x JOIN store_transfers t ON t.id=x.transfer_id JOIN items i ON i.id=x.item_id
      LEFT JOIN stores f ON f.id=t.from_store LEFT JOIN stores g ON g.id=t.to_store LEFT JOIN salesmen m ON m.id=t.mr_id
      WHERE t.date BETWEEN ? AND ? ORDER BY t.date, t.id, x.id`).all(from, to);
  }));
  app.get('/api/reports/store-stock', h(() => {
    const stores = db.prepare('SELECT id, name, status FROM stores ORDER BY is_system DESC, name').all() as { id: number; name: string; status: string }[];
    const items = allItems();
    const home = new Map(items.map((i) => [i.id, i.store_id]));
    const away = awayMap(moves(), (id) => home.get(id) ?? 1);
    return { stores, rows: items.map((i) => ({ id: i.id, name: i.name, pack: i.pack, unit: i.unit, company: i.company, mrp: i.mrp, sale_rate: i.sale_rate, purchase_rate: i.purchase_rate, stock: i.stock,
      by: Object.fromEntries(stores.map((s) => [s.id, stockIn(i, away.get(i.id), new Set([s.id]))]).filter(([, q]) => Math.abs(q) > EPS)) })) };
  }));

  // ------------------------------------------------------------ used by index.ts
  /** ITEM REGISTER: this product's transfers. */
  const registerRows = (itemId: number) => db.prepare(`SELECT t.id AS transfer_id, t.no, t.date, t.from_store, t.to_store, f.name AS from_name, g.name AS to_name,
      x.batch, x.expiry, x.qty, x.rate, x.disc_pct, x.mrp, x.amount
    FROM store_transfer_items x JOIN store_transfers t ON t.id=x.transfer_id LEFT JOIN stores f ON f.id=t.from_store LEFT JOIN stores g ON g.id=t.to_store
    WHERE x.item_id=? ORDER BY t.date, t.id, x.id`).all(itemId) as Row[];
  /** Is this store used by a transfer or by a bill of moved goods? */
  const storeUsed = (id: number) => (db.prepare('SELECT COUNT(*) AS n FROM store_transfers WHERE from_store=? OR to_store=?').get(id, id) as { n: number }).n;
  /** "MAIN STORE|SHOP" (query ?stores=) → ids; null = every store. */
  const storeSet = (v: unknown): Set<number> | null => {
    const names = String(v ?? '').split('|').map((s) => s.trim().toUpperCase()).filter(Boolean);
    if (!names.length) return null;
    return new Set((db.prepare('SELECT id, name FROM stores').all() as { id: number; name: string }[]).filter((s) => names.includes(s.name.toUpperCase())).map((s) => s.id));
  };
  return { itemsOfStore, batchesOfStores, lineStore, hasMoves, homeOf, registerRows, storeUsed, storeSet };
}
