/**
 * Household tasks (Core service). One task list per household; modules add
 * tasks with a source_module (e.g. Home Genie maintenance, created by the
 * database), people add their own on the Tasks page.
 *
 *   await GenieSphere.tasks.listOpen(householdId)        -> [task]
 *   await GenieSphere.tasks.listDone(householdId, days)  -> [task] completed in the last `days`
 *   await GenieSphere.tasks.add(householdId, { title, dueDate?, assignedTo? })
 *   await GenieSphere.tasks.complete(taskId)
 *   await GenieSphere.tasks.reopen(taskId)
 *   await GenieSphere.tasks.assign(taskId, userId|null)
 *   await GenieSphere.tasks.remove(taskId)                // own (manual) tasks only
 *   GenieSphere.tasks.bucket(task, now)                   -> 'overdue'|'week'|'later'|'nodate'
 *
 * Routines (0024, ADR-035): schedules that put one task on the list on its
 * due day (source_module 'routine'); finishing it schedules the next one.
 * Owners and adults manage them; everyone sees them (RLS).
 *   await GenieSphere.tasks.listRoutines(householdId)    -> [routine] active, by next due
 *   await GenieSphere.tasks.saveRoutine(householdId, { id?, title, kind, weekdays?, monthDay?, assignedTo? })
 *   await GenieSphere.tasks.stopRoutine(routineId)       // removes its open task
 *   GenieSphere.tasks.routineLabel(routine)              -> 'Every Tue and Fri' …
 *   GenieSphere.tasks.WEEKDAYS                           ['Sun', … 'Sat'] (0 = Sunday)
 * Routine: { id, title, assigned_to, kind 'daily'|'weekly'|'biweekly'|'monthly',
 *            weekdays [0-6] | null, month_day 1-28 | 0 (last day) | null, next_due }
 *
 * Task: { id, title, notes, due_at, assigned_to, source_module, source_ref,
 *         status, completed_at, created_at }
 * Requires gs-client.js. Table: household_tasks (RLS: household members).
 */
(function () {
  window.GenieSphere = window.GenieSphere || {};
  var COLS = 'id, title, notes, due_at, assigned_to, source_module, source_ref, status, completed_at, created_at, created_by';
  function db() { return window.GenieSphere.getSupabase(); }
  function check(res) { if (res.error) throw res.error; return res.data; }

  // A date-only due date is stored at noon UTC, so it shows on the same day
  // in every US time zone.
  function dueAt(dateStr) { return dateStr ? dateStr + 'T12:00:00Z' : null; }

  function startOfDay(d) { return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }

  var ROUTINE_COLS = 'id, title, assigned_to, kind, weekdays, month_day, next_due, created_at';
  var WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  function ordinal(n) { var s = ['th', 'st', 'nd', 'rd'], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); }
  function dayList(days) {
    var names = (days || []).slice().sort(function (a, b) { return ((a + 6) % 7) - ((b + 6) % 7); }).map(function (d) { return WEEKDAYS[d]; });
    if (names.length === 7) return 'day';
    if (names.length === 5 && names.indexOf('Sat') === -1 && names.indexOf('Sun') === -1) return 'weekday';
    return names.length > 1 ? names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1] : names[0];
  }

  window.GenieSphere.tasks = {
    WEEKDAYS: WEEKDAYS,
    routineLabel: function (r) {
      if (r.kind === 'daily') return 'Every day';
      if (r.kind === 'weekly') return 'Every ' + dayList(r.weekdays);
      if (r.kind === 'biweekly') return 'Every 2 weeks on ' + dayList(r.weekdays).replace(/^day$/, 'every day');
      if (r.kind === 'monthly') return r.month_day === 0 ? 'Monthly on the last day' : 'Monthly on the ' + ordinal(r.month_day);
      return '';
    },
    async listRoutines(householdId) {
      return check(await db().from('household_routines').select(ROUTINE_COLS)
        .eq('household_id', householdId).eq('active', true).order('next_due', { ascending: true }).order('created_at', { ascending: true }));
    },
    async saveRoutine(householdId, r) {
      var title = String(r.title || '').trim().slice(0, 120);
      if (!title) throw new Error('Name the routine, e.g. “Trash out”.');
      var kind = ['daily', 'weekly', 'biweekly', 'monthly'].indexOf(r.kind) !== -1 ? r.kind : 'weekly';
      var days = (r.weekdays || []).map(Number).filter(function (d) { return d >= 0 && d <= 6; });
      if ((kind === 'weekly' || kind === 'biweekly') && !days.length) throw new Error('Pick at least one day of the week.');
      var row = { title: title, kind: kind, assigned_to: r.assignedTo || null,
        weekdays: kind === 'weekly' || kind === 'biweekly' ? days : null,
        month_day: kind === 'monthly' ? Math.min(28, Math.max(0, Number(r.monthDay) || 0)) : null };
      if (r.id) {
        var upd = check(await db().from('household_routines').update(row).eq('id', r.id).select(ROUTINE_COLS));
        if (!upd || !upd.length) throw new Error('Only an adult in the household can change routines.');
        return upd[0];
      }
      row.household_id = householdId;
      return check(await db().from('household_routines').insert(row).select(ROUTINE_COLS))[0];
    },
    async stopRoutine(routineId) {
      var out = check(await db().from('household_routines').update({ active: false }).eq('id', routineId).select('id'));
      if (!out || !out.length) throw new Error('Only an adult in the household can stop a routine.');
    },
    async listOpen(householdId) {
      return check(await db().from('household_tasks').select(COLS)
        .eq('household_id', householdId).is('completed_at', null)
        .order('due_at', { ascending: true, nullsFirst: false }).order('created_at', { ascending: true }));
    },
    async listDone(householdId, days) {
      var since = new Date(Date.now() - (days || 14) * 864e5).toISOString();
      return check(await db().from('household_tasks').select(COLS)
        .eq('household_id', householdId).gte('completed_at', since)
        .order('completed_at', { ascending: false }).limit(30));
    },
    async add(householdId, t) {
      var title = String(t.title || '').trim().slice(0, 200);
      if (!title) throw new Error('Give the task a name.');
      return check(await db().from('household_tasks').insert({
        household_id: householdId, title: title, due_at: dueAt(t.dueDate || null),
        assigned_to: t.assignedTo || null, status: 'todo'
      }).select(COLS).single());
    },
    async complete(taskId) {
      check(await db().from('household_tasks').update({ status: 'done', completed_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq('id', taskId));
    },
    async reopen(taskId) {
      check(await db().from('household_tasks').update({ status: 'todo', completed_at: null, updated_at: new Date().toISOString() }).eq('id', taskId));
    },
    async assign(taskId, userId) {
      check(await db().from('household_tasks').update({ assigned_to: userId || null, updated_at: new Date().toISOString() }).eq('id', taskId));
    },
    async remove(taskId) {
      check(await db().from('household_tasks').delete().eq('id', taskId));
    },
    bucket: function (task, now) {
      if (!task.due_at) return 'nodate';
      var today = startOfDay(now || new Date());
      var due = startOfDay(new Date(task.due_at));
      var days = Math.round((due - today) / 864e5);
      if (days < 0) return 'overdue';
      if (days <= 7) return 'week';
      return 'later';
    }
  };
})();
