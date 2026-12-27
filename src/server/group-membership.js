import {chatMember,groupCreator,privateGroupKey,roomExclusionKey} from './conversations.js';
import {activeRoleSql} from './staff-rights.js';
import {participationSql} from './role-profiles.js';
import {mayPostSql} from './chat-moderation.js';

// This private order never grants access. ids maps hex(member) to a join number.
// version is the high-water mark, independent of the roster concurrency token.
const prefix="'membership:'||t.id";
const activeGroup="t.kind='private_group' AND t.workspace='brew'";
const order="o.workspace='brew' AND o.region='global' AND o.kind="+prefix;
const oneGroup="t.id=? AND EXISTS(SELECT 1 FROM settings WHERE id=?)";
const columns='chat_topic_orders(workspace,kind,region,ids,version)';

// Immediately after a successful INSERT of a new private group, before its
// markers. json_each uses the same order as the membership INSERT.
export function newMembershipOrder(db,id,roster){
  return db.prepare(`INSERT INTO ${columns}
    SELECT 'brew','membership:'||?,'global',
      (SELECT json_group_object(hex(value),key+1) FROM json_each(?)),json_array_length(?)
    WHERE changes()=1`).bind(id,roster,roster);
}

// Old groups have no join dates. Freeze their surviving insertion order once,
// before the first authorized edit. Later changes never consult rowid again.
function capture(db,scope,args){
  return db.prepare(`INSERT INTO ${columns}
    SELECT 'brew','membership:'||room,'global',json_group_object(person,position),COUNT(*)
    FROM (SELECT t.id room,hex(p.id) person,row_number() OVER(PARTITION BY t.id ORDER BY marker.rowid) position
      FROM topics t JOIN members p JOIN settings marker ON marker.id=${privateGroupKey('p.id','t.id')}
      WHERE ${activeGroup} AND ${scope}
        AND NOT EXISTS(SELECT 1 FROM chat_topic_orders o WHERE ${order}))
    GROUP BY room`).bind(...args);
}

export const captureGroupOrder=(db,id,next)=>capture(db,oneGroup,[id,next]);

export function inviteMembership(db,id,next,roster){
  return [captureGroupOrder(db,id,next),
    db.prepare(`UPDATE chat_topic_orders AS o SET (ids,version)=(
      SELECT json_patch(o.ids,json_group_object(person,o.version+position)),o.version+COUNT(*)
        FROM (SELECT hex(requested.value) person,row_number() OVER(ORDER BY requested.key) position
          FROM json_each(?) requested WHERE NOT EXISTS(
            SELECT 1 FROM settings WHERE id=${privateGroupKey('requested.value','?')})))
      WHERE o.workspace='brew' AND o.region='global' AND o.kind='membership:'||?
        AND EXISTS(SELECT 1 FROM settings WHERE id=?)`).bind(roster,id,id,next)];
}

// The scope identifies only groups touched by this successful operation.
// Select while the departing member's approval, role and membership still exist.
// A mute can disqualify a candidate, but cannot take existing management away.
export function leaveMembership(db,target,{id,next,archive,revision}){
  const scope=id?oneGroup:`EXISTS(SELECT 1 FROM settings WHERE id=${privateGroupKey('?','t.id')})
    AND EXISTS(SELECT 1 FROM board_entries WHERE id=? AND kind='staff-archive' AND signature=?)`;
  const args=id?[id,next]:[target,archive,revision];
  return [capture(db,scope,args),
    db.prepare(`INSERT OR IGNORE INTO settings(id)
      WITH roster AS (
        SELECT t.id room,p.id person,json_extract(o.ids,'$."'||hex(p.id)||'"') tenure,p.id=? leaving,
          (p.id IS ${groupCreator('t')} OR EXISTS(SELECT 1 FROM settings
             WHERE id='private-group-admin/'||hex(p.id)||'/'||t.id)) manages,
          (${chatMember} AND ${activeRoleSql('p.role')}) active,
          (${participationSql('p.id')} AND ${mayPostSql('p.id',"'global'")}
            AND NOT EXISTS(SELECT 1 FROM settings WHERE id=${roomExclusionKey('p.id','t.id')})) can_post
        FROM topics t JOIN chat_topic_orders o ON ${order}
          JOIN members p JOIN settings marker ON marker.id=${privateGroupKey('p.id','t.id')}
        WHERE ${activeGroup} AND ${scope}
      ), eligible AS (
        SELECT room,person,tenure,row_number() OVER(PARTITION BY room ORDER BY tenure) priority
        FROM roster WHERE NOT leaving AND active AND can_post AND tenure IS NOT NULL
          AND room IN (SELECT room FROM roster WHERE leaving AND manages)
          AND room NOT IN (SELECT room FROM roster WHERE NOT leaving AND active AND manages)
      )
      SELECT 'private-group-admin/'||hex(person)||'/'||room FROM eligible WHERE priority=1
      UNION ALL SELECT 'private-group-transfer/'||hex(room)||'/'||?||'/'||tenure FROM eligible WHERE priority=1`)
      .bind(target,...args,crypto.randomUUID()),
    db.prepare(`UPDATE chat_topic_orders SET ids=json_remove(ids,'$."'||hex(?)||'"')
      WHERE workspace='brew' AND region='global' AND kind IN (
        SELECT ${prefix} FROM topics t WHERE ${activeGroup} AND ${scope})`).bind(target,...args)];
}
