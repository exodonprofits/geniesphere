/**
 * Grocery Genie's public interface for other modules (ARCHITECTURE.md:
 * "Nutrition emits ingredient requirements -> Grocery consumes"). Other
 * modules call this instead of writing shopping tables themselves.
 *
 *   await GenieSphere.grocery.activeListId(householdId)
 *   await GenieSphere.grocery.addItems(householdId, [{ name, quantity }])
 *     -> { added, skipped }   // skipped = already on the list (not checked off)
 *
 * Stores (0023, ADR-033): everyone in the household manages them; advisers
 * never see Grocery. An item added without a store goes under the store it
 * went to last time (the database remembers, for items from any module).
 *   await GenieSphere.grocery.listStores(householdId)   -> [{ id, name, note, position }]
 *   await GenieSphere.grocery.addStore(householdId, { name, note })
 *   await GenieSphere.grocery.updateStore(storeId, { name, note })
 *   await GenieSphere.grocery.removeStore(storeId)       // its items go to "Any store"
 *   await GenieSphere.grocery.setItemStore(itemId, storeId|null)   // null forgets it
 *   GenieSphere.grocery.storeLabel(store)                -> 'Costco · Randall Rd'
 *
 * Requires gs-client.js. Tables: shopping_lists, shopping_items (0004),
 * household_stores (0023).
 */
(function () {
  window.GenieSphere = window.GenieSphere || {};

  function db() { return window.GenieSphere.getSupabase(); }
  function key(name) { return String(name || '').trim().toLowerCase().replace(/\s+/g, ' '); }

  // The household's current list; created on first use.
  async function activeListId(householdId) {
    var found = await db().from('shopping_lists')
      .select('id').eq('household_id', householdId).is('archived_at', null)
      .order('created_at', { ascending: true }).limit(1);
    if (found.error) throw found.error;
    if (found.data.length) return found.data[0].id;
    var created = await db().from('shopping_lists')
      .insert({ household_id: householdId, title: 'Shopping list' }).select('id').single();
    if (created.error) throw created.error;
    return created.data.id;
  }

  async function addItems(householdId, items) {
    var listId = await activeListId(householdId);
    var existing = await db().from('shopping_items')
      .select('name').eq('shopping_list_id', listId).eq('checked', false);
    if (existing.error) throw existing.error;
    var onList = {};
    (existing.data || []).forEach(function (row) { onList[key(row.name)] = true; });

    var rows = [];
    var skipped = 0;
    (items || []).forEach(function (item) {
      var name = String(item.name || '').trim().slice(0, 200);
      if (!name) return;
      if (onList[key(name)]) { skipped++; return; }
      onList[key(name)] = true;
      var quantity = String(item.quantity || '').trim().slice(0, 60);
      rows.push({ shopping_list_id: listId, household_id: householdId, name: name, quantity: quantity || null });
    });
    if (rows.length) {
      var inserted = await db().from('shopping_items').insert(rows);
      if (inserted.error) throw inserted.error;
    }
    return { added: rows.length, skipped: skipped, listId: listId };
  }

  var STORE_COLS = 'id, name, note, position, created_at';
  function check(res) { if (res.error) throw res.error; return res.data; }
  function clean(v, max) { var t = String(v == null ? '' : v).trim().replace(/\s+/g, ' ').slice(0, max); return t || null; }
  function friendly(err) {
    if (err && err.code === '23505') return new Error('That store is already on your list.');
    return err;
  }

  async function listStores(householdId) {
    var rows = check(await db().from('household_stores').select(STORE_COLS)
      .eq('household_id', householdId).eq('active', true).order('position', { ascending: true }).order('name', { ascending: true }));
    return rows || [];
  }
  async function addStore(householdId, s) {
    var name = clean(s.name, 60);
    if (!name) throw new Error('Name the store, e.g. “Costco”.');
    var res = await db().from('household_stores').insert({ household_id: householdId, name: name, note: clean(s.note, 60) }).select(STORE_COLS);
    if (res.error) throw friendly(res.error);
    return res.data[0];
  }
  async function updateStore(storeId, s) {
    var name = clean(s.name, 60);
    if (!name) throw new Error('Name the store, e.g. “Costco”.');
    var res = await db().from('household_stores').update({ name: name, note: clean(s.note, 60) }).eq('id', storeId).select('id');
    if (res.error) throw friendly(res.error);
  }
  // The database moves its items to "Any store" (0023 trigger).
  async function removeStore(storeId) {
    check(await db().from('household_stores').update({ active: false }).eq('id', storeId));
  }
  async function setItemStore(itemId, storeId) {
    check(await db().from('shopping_items').update({ store_id: storeId || null }).eq('id', itemId));
  }
  function storeLabel(store) { return store ? store.name + (store.note ? ' · ' + store.note : '') : 'Any store'; }

  window.GenieSphere.grocery = {
    activeListId: activeListId, addItems: addItems,
    listStores: listStores, addStore: addStore, updateStore: updateStore, removeStore: removeStore,
    setItemStore: setItemStore, storeLabel: storeLabel
  };
})();
