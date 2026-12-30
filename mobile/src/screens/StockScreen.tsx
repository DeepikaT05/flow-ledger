import React, { useCallback, useState } from 'react';
import { View, Text, ScrollView, FlatList, RefreshControl, TouchableOpacity, StyleSheet, Alert } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { Screen, TopBar, SearchBar, StatStrip, Segmented, Badge, Empty, ErrorBox, Loading, Btn } from '../components/ui';
import { Scanner } from '../components/Scanner';
import { useAuth } from '../context/AuthContext';
import { codeOf, findByCode } from '../utils/codes';
import { ItemService } from '../api/services';
import { Batch, Item, Store } from '../types';
import { MODULE, C, R } from '../theme';
import { amt, money } from '../utils/format';
import { fifoOrder } from '../utils/fifo';

/** Items & Stock: every item with stock, rates, GST and QR code; new items, add stock, batches FIFO. */
export const StockScreen: React.FC<{ navigation: any }> = ({ navigation }) => {
  const accent = MODULE.sale;
  const { can } = useAuth();
  const [scan, setScan] = useState(false);
  const [items, setItems] = useState<Item[]>([]);
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState('all');
  const [open, setOpen] = useState<number | null>(null);
  const [batches, setBatches] = useState<Record<number, Batch[]>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [stores, setStores] = useState<Store[]>([]);
  const [storeId, setStoreId] = useState(0);   // 0 = all stores together

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    setBatches({});
    setOpen(null);
    ItemService.stores().then((s) => setStores(s.filter((x) => x.status !== 'Inactive'))).catch(() => {});
    try { setItems(await ItemService.list(storeId)); } catch (e: any) { setError(e.message); } finally { setLoading(false); }
  }, [storeId]);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  const toggle = async (it: Item) => {
    setOpen((o) => (o === it.id ? null : it.id));
    if (!batches[it.id]) {
      const bs = await ItemService.batches(it.id, storeId).catch(() => [] as Batch[]);
      setBatches((m) => ({ ...m, [it.id]: bs }));
    }
  };

  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const shown = items.filter((i) => {
    const st = Number(i.stock ?? 0);
    if (filter === 'in' && st <= 0) return false;
    if (filter === 'out' && st > 0) return false;
    return words.every((w) => `${i.name} ${i.company ?? ''} ${i.pack ?? ''} ${i.hsn ?? ''} ${codeOf(i)}`.toLowerCase().includes(w));
  });
  const units = shown.reduce((s, i) => s + Math.max(0, Number(i.stock ?? 0)), 0);
  const value = shown.reduce((s, i) => s + Math.max(0, Number(i.stock ?? 0)) * Number(i.sale_rate ?? 0), 0);

  return (
    <Screen accent={accent}>
      <TopBar title="Items & Stock" subtitle="Stock · rate · GST · QR code · batches" accent={accent} onBack={() => navigation.goBack()}
        right={can(['masters.item']) ? { label: '+ New Item', onPress: () => navigation.navigate('ItemEntry', {}) } : undefined}>
        <View style={{ marginTop: 12, flexDirection: 'row', gap: 8 }}>
          <View style={{ flex: 1 }}><SearchBar value={q} onChange={setQ} placeholder="Item, company, pack, code…" onDark /></View>
          <TouchableOpacity onPress={() => setScan(true)} style={st.scanBtn}><Text style={{ fontSize: 20 }}>📷</Text></TouchableOpacity>
        </View>
        <StatStrip items={[{ label: 'Items', value: String(shown.length) }, { label: 'Units', value: String(units) }, { label: 'Sale Value', value: money(value) }]} />
      </TopBar>
      <View style={{ paddingHorizontal: 14, paddingTop: 12 }}>
        <Segmented value={filter} onChange={setFilter} color={accent.main}
          options={[{ key: 'all', label: 'All' }, { key: 'in', label: 'In Stock' }, { key: 'out', label: 'Out of Stock' }]} />
        {stores.length > 1 ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginTop: 8 }}>
            {[{ id: 0, name: 'ALL STORES' }, ...stores].map((s) => (
              <TouchableOpacity key={s.id} onPress={() => setStoreId(s.id)} style={[st.chip, s.id === storeId && { backgroundColor: accent.main, borderColor: accent.main }]}>
                <Text style={{ fontSize: 12, fontWeight: '700', color: s.id === storeId ? C.white : C.text }}>{s.name}</Text>
              </TouchableOpacity>
            ))}
          </ScrollView>
        ) : null}
      </View>
      {error ? <ErrorBox message={error} onRetry={load} /> : null}
      {loading && !items.length ? <Loading color={accent.main} /> : (
        <FlatList
          data={shown}
          keyExtractor={(i) => String(i.id)}
          refreshControl={<RefreshControl refreshing={loading} onRefresh={load} colors={[accent.main]} />}
          contentContainerStyle={{ padding: 14, paddingBottom: 40 }}
          renderItem={({ item: i }) => {
            const stock = Number(i.stock ?? 0);
            const bs = fifoOrder(batches[i.id] ?? []);
            return (
              <TouchableOpacity style={st.row} activeOpacity={0.75} onPress={() => toggle(i)}>
                <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                  <View style={{ flex: 1, marginRight: 8 }}>
                    <Text style={st.name} numberOfLines={2}>{i.name}</Text>
                    <Text style={st.meta}>{[i.company, i.pack, i.hsn && `HSN ${i.hsn}`].filter(Boolean).join(' · ')}</Text>
                    <Text style={st.meta}>Rate ₹{amt(i.sale_rate)} · MRP ₹{amt(i.mrp)} · GST {i.gst_rate ?? 0}%</Text>
                    {codeOf(i) ? <Text style={[st.meta, { color: accent.dark, fontWeight: '700' }]}>▣ {codeOf(i)}</Text> : null}
                  </View>
                  <View style={{ alignItems: 'flex-end' }}>
                    <Text style={[st.stock, { color: stock > 0 ? C.cr : C.danger }]}>{stock}</Text>
                    <Text style={st.meta}>{i.unit || 'stock'}</Text>
                  </View>
                </View>
                {open === i.id ? (
                  <View style={st.batches}>
                    <View style={{ flexDirection: 'row', gap: 8, marginBottom: 10 }}>
                      <Btn small ghost label="▣ QR / Edit" color={accent.main} style={{ flex: 1 }} onPress={() => navigation.navigate('ItemEntry', { id: i.id })} />
                      {can(['purchase.bill']) ? (
                        <Btn small label="+ Stock (Purchase)" color={MODULE.purchase.main} style={{ flex: 1.3 }}
                          onPress={() => navigation.navigate('BillEntry', { type: 'PURCHASE', addItemId: i.id })} />
                      ) : null}
                    </View>
                    <Text style={st.bHead}>Batches (FIFO — billed in this order)</Text>
                    {!batches[i.id] ? <Text style={st.meta}>Loading…</Text> : !bs.length ? <Text style={st.meta}>No stock in any batch</Text> : bs.map((b, n) => (
                      <View key={`${b.id}-${b.batch}`} style={st.bRow}>
                        <Badge label={String(n + 1)} color={accent.main} soft />
                        <Text style={{ flex: 1, marginLeft: 8, fontWeight: '700', color: C.text }}>{b.batch || 'Opening'}</Text>
                        <Text style={st.meta}>Exp {b.expiry || '—'} · ₹{amt(b.rate)}  </Text>
                        <Text style={{ fontWeight: '800', color: C.cr }}>{b.stock}</Text>
                      </View>
                    ))}
                  </View>
                ) : null}
              </TouchableOpacity>
            );
          }}
          ListEmptyComponent={!loading && !error ? <Empty icon="📦" title="No items" sub="Try another search or filter." /> : null}
        />
      )}
      <Scanner
        visible={scan}
        accent={accent}
        title="Scan to find item"
        onClose={() => setScan(false)}
        onCode={(code) => {
          const it = findByCode(items, code);
          if (it) { setQ(''); setFilter('all'); toggle(it); setQ(it.name); return; }
          Alert.alert('Not found', `No item has code ${code}.`, [
            { text: 'Cancel', style: 'cancel' },
            ...(can(['masters.item']) ? [{ text: 'Create New Item', onPress: () => navigation.navigate('ItemEntry', { barcode: code }) }] : []),
          ]);
        }}
      />
    </Screen>
  );
};

const st = StyleSheet.create({
  chip: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 16, borderWidth: 1, borderColor: C.line, backgroundColor: C.white, marginRight: 6 },
  scanBtn: { width: 46, borderRadius: R.md, backgroundColor: 'rgba(255,255,255,0.2)', alignItems: 'center', justifyContent: 'center' },
  row: { backgroundColor: C.white, borderRadius: R.md, padding: 12, marginBottom: 8, borderWidth: 1, borderColor: C.line },
  name: { fontSize: 15, fontWeight: '800', color: C.text },
  meta: { fontSize: 12, color: C.sub, marginTop: 2 },
  stock: { fontSize: 20, fontWeight: '900' },
  batches: { marginTop: 10, paddingTop: 8, borderTopWidth: 1, borderTopColor: C.line },
  bHead: { fontSize: 11, fontWeight: '800', color: C.sub, letterSpacing: 0.6, marginBottom: 6, textTransform: 'uppercase' },
  bRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 4 },
});
