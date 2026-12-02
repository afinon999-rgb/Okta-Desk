import { DatabaseSync } from 'node:sqlite';
import { readFileSync,readdirSync } from 'node:fs';
export function database(file=':memory:'){
 const sql=new DatabaseSync(file);sql.exec('PRAGMA foreign_keys=ON; CREATE TABLE IF NOT EXISTS _local_migrations(name TEXT PRIMARY KEY)');
 for(const name of readdirSync(new URL('../drizzle/',import.meta.url)).filter(x=>x.endsWith('.sql')).sort()){
   if(sql.prepare('SELECT 1 FROM _local_migrations WHERE name=?').get(name))continue;
   sql.exec('BEGIN');try{sql.exec(readFileSync(new URL('../drizzle/'+name,import.meta.url),'utf8'));sql.prepare('INSERT INTO _local_migrations(name) VALUES(?)').run(name);sql.exec('COMMIT');}catch(e){sql.exec('ROLLBACK');throw e;}
 }
 function statement(text,args=[]){
  const read=/^\s*(SELECT|WITH|PRAGMA)/i.test(text);
  function execute(){
    const st=sql.prepare(text),bind=args.map(a=>a instanceof ArrayBuffer?new Uint8Array(a):a);
    if(read)return {results:st.all(...bind),meta:{changes:0}};
    const ret=st.run(...bind);return {results:[],meta:{changes:Number(ret.changes)}};
  }
  return {bind:(...values)=>statement(text,values),all:async()=>execute(),run:async()=>execute(),first:async column=>{const first=execute().results[0];return first?(column?first[column]:first):null;},execute};
 }
 return {prepare:text=>statement(text),batch:async statements=>{sql.exec('BEGIN');try{const values=statements.map(s=>s.execute());sql.exec('COMMIT');return values;}catch(e){sql.exec('ROLLBACK');throw e;}},close:()=>sql.close()};
}
