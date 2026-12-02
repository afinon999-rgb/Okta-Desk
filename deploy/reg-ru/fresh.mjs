import path from 'node:path';
import {mkdir, rm, writeFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {randomUUID} from 'node:crypto';
import {database} from '../../scripts/local-db.mjs';
import {normalizeEmail, hashPassword} from '../../src/server/local-auth.js';
import {seed} from '../../src/server/seed.js';
import baseline from './workspace-settings.json' with {type:'json'};

export async function initializeFresh(destination, email, password) {
  if (!path.isAbsolute(destination) || !normalizeEmail(email)) throw Error('Use a new absolute data directory and the owner email');
  email = normalizeEmail(email);
  const passwordHash = await hashPassword(password);
  await mkdir(destination, {mode:0o700}); // Exclusive: existing directories, including an active database, are always rejected.
  let db;
  try {
    db = database(path.join(destination, 'desk.sqlite'));
    await seed(db);
    const ownerId = 'mail:' + randomUUID();
    const rows = [
      db.prepare("INSERT INTO members(id,name,role,joined_at,home_format,active_format,dual_access,role_confirmed) VALUES(?,'Владелец','manager',?,'brew','brew',1,1)").bind(ownerId,Date.now()),
      db.prepare("INSERT INTO staff_registration(member_id,email,full_name,birth_date,gender,approval_status) VALUES(?,?,'','','','approved')").bind(ownerId,email),
      db.prepare('INSERT INTO local_accounts(member_id,email,password_hash) VALUES(?,?,?)').bind(ownerId,email,passwordHash),
      db.prepare('INSERT INTO settings(id) VALUES(?)').bind('owner/'+ownerId),
      db.prepare('DELETE FROM tasks WHERE sample=1'), db.prepare('DELETE FROM materials WHERE sample=1')
    ];
    for (const r of baseline.role_profiles) rows.push(db.prepare('INSERT INTO role_profiles(id,title,title_key,area,lead,permissions,version) VALUES(?,?,?,?,?,?,?)')
      .bind(r.id,r.title,r.title_key,r.area,r.lead,r.permissions,r.version));
    for (const r of baseline.chat_topic_orders) rows.push(db.prepare('INSERT INTO chat_topic_orders(workspace,kind,region,ids,version) VALUES(?,?,?,?,?)').bind(r.workspace,r.kind,r.region,r.ids,r.version));
    for (const r of baseline.venues) rows.push(db.prepare('INSERT INTO venues(id,workspace,city,place,address,phone,map) VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET workspace=excluded.workspace,city=excluded.city,place=excluded.place,address=excluded.address,phone=excluded.phone,map=excluded.map')
      .bind(r.id,r.workspace,r.city,r.place,r.address,r.phone,r.map));
    await db.batch(rows);
    if ((await db.prepare('PRAGMA foreign_key_check').all()).results.length) throw Error('Foreign key validation failed');
    db.close(); db = undefined;
    await writeFile(path.join(destination,'restore-complete'),'fresh\n',{flag:'wx',mode:0o600});
  } catch (error) {
    db?.close();
    await rm(destination,{recursive:true,force:true});
    throw error;
  }
}

// The packaged CLI runs offline, with a password supplied by a hidden terminal prompt or secret file descriptor.
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.umask(0o077);
  if (process.stdin.isTTY) throw Error('Use the init-owner.py password prompt');
  process.stdin.setEncoding('utf8');
  let input = '';
  for await (const chunk of process.stdin) {
    input += chunk;
    if (input.length > 514) throw Error('Owner password input is too long');
  }
  await initializeFresh(process.argv[2],process.env.TEAM_OWNER_EMAIL,input.replace(/\r?\n$/, ''));
  console.log('Чистая база Okta-Desk готова. Учётная запись владельца активна.');
}
