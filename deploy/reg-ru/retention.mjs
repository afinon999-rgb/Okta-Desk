// A published invoice lives for three calendar months from its upload, in Moscow time.
// SQLite's floor modifier clamps 31 August to 30 November and 30 November to the last day of February.
const sql = `SELECT id FROM board_entries
  WHERE kind='invoices' AND status='ready' AND created_at <= ?
    AND unixepoch(created_at/1000.0, 'unixepoch', '+3 hours', '+3 months', 'floor', '-3 hours', 'subsec') <= ?
  ORDER BY created_at,id LIMIT 100`;

export async function expireInvoices(env, now = Date.now()) {
  const db = env.DB;
  const old = await db.prepare(sql).bind(now - 88 * 86400000, now / 1000).all();
  // Persist intent before I/O. If the store is down, the next tick resumes exactly these removals.
  if (old.results.length) await db.batch(old.results.map(({id}) =>
    db.prepare("UPDATE board_entries SET status='expired' WHERE id=? AND kind='invoices' AND status='ready'").bind(id)));
  const pending = await db.prepare("SELECT id FROM board_entries WHERE kind='invoices' AND status='expired' ORDER BY created_at,id LIMIT 100").all();
  for (const {id} of pending.results) {
    const files = await db.prepare('SELECT object_key FROM board_uploads WHERE entry_id=? AND object_key IS NOT NULL').bind(id).all();
    const keys = files.results.map(f => f.object_key);
    if (keys.length) await env.BUCKET.delete(keys);
    await db.batch([
      ...keys.map(key => db.prepare('DELETE FROM file_inspections WHERE object_key=?').bind(key)),
      db.prepare("DELETE FROM board_entries WHERE kind='invoices' AND status='expired' AND id=?").bind(id)
    ]);
  }
  return pending.results.length;
}
