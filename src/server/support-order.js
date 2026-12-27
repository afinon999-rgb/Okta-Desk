// SQL for UPDATE support_reports AS r. Bind the request time once. Only the
// latest message by seq matters for author_replied. A tie belongs to a message
// sent after the card update, so the next card write must pass it by 1 ms.
// Resolve this inside the guarded UPDATE, even if an upload started earlier.
export const reportUpdatedAt=`MAX(?,r.updated_at,COALESCE((
  SELECT msg.created_at+1 FROM support_report_messages msg
  WHERE msg.report_id=r.id ORDER BY msg.seq DESC LIMIT 1
),r.updated_at))`;
