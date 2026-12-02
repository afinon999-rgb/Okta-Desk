import {isLeader} from '../roles.js';

export function homeNotes(db,viewer){
  if(!viewer.staff_access||!isLeader(viewer))return null;
  return db.prepare(`SELECT id,substr(body,1,145) AS excerpt,due_at FROM personal_notes
    WHERE author=? AND done=0 ORDER BY due_at IS NULL,due_at,updated_at DESC,id LIMIT 3`).bind(viewer.id);
}

// Find the next open occurrence for each assignment, including overdue one-time work.
export function homeTasks(db,viewer,day){
  return db.prepare(`WITH due AS (
    SELECT t.id,t.branch,t.title,t.time,t.repeat_mode,
      CASE WHEN t.repeat_mode='once' THEN t.start_date
           ELSE max(t.start_date,CASE WHEN c.task_id IS NULL THEN ? ELSE date(?,'+1 day') END) END AS first_day
      FROM tasks t LEFT JOIN completions c ON c.task_id=t.id
        AND c.day=CASE WHEN t.repeat_mode='once' THEN t.start_date ELSE ? END
      WHERE t.workspace=? AND t.person_id=? AND (t.repeat_mode<>'once' OR c.task_id IS NULL)
    )
    SELECT id,branch,title,time,
      CASE WHEN repeat_mode='weekdays' AND strftime('%w',first_day)='6' THEN date(first_day,'+2 days')
           WHEN repeat_mode='weekdays' AND strftime('%w',first_day)='0' THEN date(first_day,'+1 day')
           ELSE first_day END AS day
      FROM due ORDER BY day,time,title,id LIMIT 4`).bind(day,day,day,viewer.active_format,viewer.id);
}
