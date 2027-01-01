// D1 schema, event log and small settings. Message text, file bytes and tokens never enter these tables.
import {now,sleep,WEEK,packed} from './core.js';

const schema='3';
const tables=[
  // Receipts shared with every earlier release. Keep the key format: it is what prevents duplicates.
  'CREATE TABLE IF NOT EXISTS sent(k TEXT PRIMARY KEY,state TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS mc_login(space TEXT,actor TEXT,login TEXT,expires INTEGER,PRIMARY KEY(space,actor,login))',
  'CREATE TABLE IF NOT EXISTS mc_slack_tokens(ref TEXT PRIMARY KEY,space TEXT NOT NULL,actor TEXT NOT NULL,secret TEXT NOT NULL,ver INTEGER NOT NULL DEFAULT 1,lease TEXT,until INTEGER NOT NULL DEFAULT 0)',
  'CREATE TABLE IF NOT EXISTS mc_slack_links(job TEXT PRIMARY KEY,ref TEXT NOT NULL)',
  'CREATE INDEX IF NOT EXISTS mc_slack_by_ref ON mc_slack_links(ref)',
  'CREATE TABLE IF NOT EXISTS mc_index(space TEXT,actor TEXT,email TEXT,items TEXT,seen INTEGER,PRIMARY KEY(space,actor))',
  'CREATE TABLE IF NOT EXISTS mc_dm_grants(space TEXT NOT NULL,actor TEXT NOT NULL,login TEXT NOT NULL,expires INTEGER NOT NULL,secret TEXT NOT NULL,PRIMARY KEY(space,actor))',
  // One row per permission. The remaining columns served the 2.x engine and stay for rollbacks.
  'CREATE TABLE IF NOT EXISTS mc_jobs(id TEXT PRIMARY KEY,space TEXT NOT NULL,actor TEXT NOT NULL,source TEXT NOT NULL,label TEXT NOT NULL,priv INTEGER NOT NULL,secret TEXT,expiry INTEGER,cutoff TEXT,target TEXT,roster TEXT,stage TEXT,marker TEXT,flag TEXT,lease TEXT,until INTEGER,updated INTEGER)',
  'CREATE INDEX IF NOT EXISTS mc_space ON mc_jobs(space,actor)',
  'CREATE INDEX IF NOT EXISTS mc_grants ON mc_jobs(space,source,actor,expiry)',
  // One row per conversation being moved.
  "CREATE TABLE IF NOT EXISTS mc_moves(id TEXT PRIMARY KEY,space TEXT NOT NULL,kind TEXT NOT NULL,source TEXT NOT NULL,actor TEXT NOT NULL DEFAULT '',label TEXT NOT NULL,priv INTEGER NOT NULL DEFAULT 1,target TEXT,target_name TEXT,roster TEXT,stage TEXT NOT NULL DEFAULT 'scan',marker TEXT NOT NULL DEFAULT '',goal TEXT NOT NULL DEFAULT 'scan',run INTEGER NOT NULL DEFAULT 1,opts TEXT NOT NULL DEFAULT '{}',code TEXT NOT NULL DEFAULT '',flag TEXT NOT NULL DEFAULT '',stats TEXT NOT NULL DEFAULT '{}',fails INTEGER NOT NULL DEFAULT 0,next INTEGER NOT NULL DEFAULT 0,lease TEXT,until INTEGER NOT NULL DEFAULT 0,started_by TEXT,created INTEGER,started INTEGER,updated INTEGER,finished INTEGER,UNIQUE(space,kind,source,actor))",
  'CREATE INDEX IF NOT EXISTS mc_moves_run ON mc_moves(run,next)',
  "CREATE TABLE IF NOT EXISTS mc_items(move TEXT NOT NULL,ts TEXT NOT NULL,root TEXT NOT NULL,actor TEXT NOT NULL,state TEXT NOT NULL,note TEXT NOT NULL DEFAULT '',tries INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(move,ts))",
  'CREATE INDEX IF NOT EXISTS mc_items_next ON mc_items(move,state,root,ts)',
  'CREATE INDEX IF NOT EXISTS mc_items_actor ON mc_items(move,actor,state,ts)',
  "CREATE TABLE IF NOT EXISTS mc_replies(move TEXT NOT NULL,ts TEXT NOT NULL,latest TEXT NOT NULL DEFAULT '',marker TEXT NOT NULL DEFAULT '',open INTEGER NOT NULL DEFAULT 1,PRIMARY KEY(move,ts))",
  "CREATE TABLE IF NOT EXISTS mc_authors(move TEXT NOT NULL,actor TEXT NOT NULL,label TEXT NOT NULL,email TEXT NOT NULL DEFAULT '',why TEXT NOT NULL DEFAULT '',pending INTEGER NOT NULL DEFAULT 0,last TEXT NOT NULL DEFAULT '',checked TEXT NOT NULL DEFAULT '',PRIMARY KEY(move,actor))",
  'CREATE INDEX IF NOT EXISTS mc_authors_actor ON mc_authors(actor,pending)',
  // ClickUp message id and attempt time for each receipt: threads and interrupted requests need them.
  "CREATE TABLE IF NOT EXISTS mc_posts(k TEXT PRIMARY KEY,msg TEXT NOT NULL DEFAULT '',at INTEGER NOT NULL DEFAULT 0,prior TEXT NOT NULL DEFAULT '',miss TEXT NOT NULL DEFAULT '')",
  "CREATE TABLE IF NOT EXISTS mc_events(id INTEGER PRIMARY KEY,space TEXT NOT NULL,at INTEGER NOT NULL,level TEXT NOT NULL,actor TEXT NOT NULL DEFAULT '',move TEXT NOT NULL DEFAULT '',code TEXT NOT NULL DEFAULT '',text TEXT NOT NULL)",
  'CREATE INDEX IF NOT EXISTS mc_events_space ON mc_events(space,id)',
  // Messages delivered per hour, for the chart. Counts only.
  'CREATE TABLE IF NOT EXISTS mc_hours(space TEXT NOT NULL,hour INTEGER NOT NULL,sent INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(space,hour))'
];
const ready=new WeakSet();
export async function init(db){
  const raw=db.raw??db;
  if(ready.has(raw))return;
  let known={};
  const ask=()=>db.prepare("SELECT k,v FROM mc_meta WHERE k IN ('schema','reread','undm','weighed')").all();
  try{known=Object.fromEntries((await ask().catch(()=>sleep(250).then(ask))).results.map(r=>[r.k,r.v]))}
  // Only a database without this table is a new one. Whatever else went wrong, the next request looks again.
  catch(e){if(await db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE name='mc_meta'").first())throw e}
  if(known.schema!==schema){
    await db.batch(['CREATE TABLE IF NOT EXISTS mc_meta(k TEXT PRIMARY KEY,v TEXT NOT NULL)',...tables].map(sql=>db.prepare(sql)));
    // Permissions given before 3.0 keep their original, narrower terms.
    await db.prepare('ALTER TABLE mc_jobs ADD COLUMN terms INTEGER NOT NULL DEFAULT 1').run().catch(e=>{if(!/duplicate column/i.test(String(e?.message)))throw e});
    await db.batch([
      db.prepare(`INSERT OR IGNORE INTO mc_moves(id,space,kind,source,label,priv,created,updated)
        SELECT lower(hex(randomblob(16))),space,'channel',source,label,priv,?,? FROM mc_jobs WHERE secret IS NOT NULL AND expiry>? AND source!='dm' GROUP BY space,source`).bind(now(),now(),now()),
      db.prepare("INSERT OR REPLACE INTO mc_meta(k,v) VALUES('schema',?)").bind(schema),
      // A 2.6 DM permission ended with its login. Those logins cannot sign out any more, so close them here.
      db.prepare("DELETE FROM mc_dm_grants WHERE login NOT LIKE 'dm-%'"),
      // Scratch tables of the 2.x engine hold author names and addresses. An older release rebuilds them with a scan.
      ...['mc_queue','mc_author_rows','mc_author_scan','mc_author_checks','mc_create'].map(name=>db.prepare('DROP TABLE IF EXISTS '+name))
    ]);
  }
  if(!known.reread)await reread(db);
  // Up to 3.2.2 one failed read of that table set the database up again, and a permission to move conversations became
  // a channel called "DM" that nobody can read. The conversations themselves are rows of their own.
  if(!known.undm)await db.batch([db.prepare("DELETE FROM mc_moves WHERE kind='channel' AND source='dm'"),db.prepare("INSERT OR IGNORE INTO mc_meta(k,v) VALUES('undm','1')")]);
  if(!known.weighed)await weighAgain(db);
  ready.add(raw);
}
// Up to 3.2.4 nobody looked into ClickUp before a transfer. Channels that are ready or waiting, and of which nothing has
// arrived yet, get that look once. It takes a permission that can read them, so the others stay as they are until their
// start. The two minutes are for the release before this one, which would call them ready again without a look.
const weighAgain=db=>db.batch([
  db.prepare(`UPDATE mc_moves AS m SET run=1,next=?,code=CASE code WHEN 'ready' THEN '' ELSE code END
    WHERE NOT EXISTS(SELECT 1 FROM mc_meta WHERE k='weighed') AND kind='channel' AND stage='send' AND (code='ready' OR run=1) AND COALESCE(json_extract(stats,'$.ok'),0)=0
    AND EXISTS(SELECT 1 FROM mc_jobs j WHERE j.space=m.space AND j.source=m.source AND j.secret IS NOT NULL AND j.expiry>? AND j.terms>=2)`).bind(now()+120,now()),
  db.prepare("INSERT OR IGNORE INTO mc_meta(k,v) VALUES('weighed','1')")
]);
// Up to 3.2.0 a permission from 2.x could read a whole channel although it ends at its approval. What was written later is
// missing there, and nothing says so. Those channels are read once more from the start. A finished one is only checked:
// an administrator starts what turns up. The two minutes let a run of the release before this one end first.
async function reread(db){
  const old="EXISTS(SELECT 1 FROM mc_jobs j WHERE j.space=m.space AND j.source=m.source AND j.terms<2)",once="NOT EXISTS(SELECT 1 FROM mc_meta WHERE k='reread')";
  await db.batch([
    // A thread has been read when its last reply is on record.
    db.prepare(`UPDATE mc_replies SET open=1,marker='' WHERE ${once} AND move IN (SELECT id FROM mc_moves m WHERE kind='channel' AND ${old})
      AND (open=1 OR NOT EXISTS(SELECT 1 FROM mc_items i WHERE i.move=mc_replies.move AND i.ts=mc_replies.latest))`),
    db.prepare(`UPDATE mc_moves AS m SET stage='scan',marker='',lease=NULL,until=0,next=?,goal=CASE stage WHEN 'done' THEN 'scan' ELSE goal END,
      run=CASE WHEN code='ready' OR stage='done' AND code='' THEN 1 ELSE run END,code=CASE code WHEN 'ready' THEN '' ELSE code END
      WHERE ${once} AND kind='channel' AND stage!='out' AND ${old}`).bind(now()+120),
    db.prepare("INSERT OR IGNORE INTO mc_meta(k,v) VALUES('reread','1')")
  ]);
}
export const setMeta=(db,k,v)=>db.prepare('INSERT OR REPLACE INTO mc_meta(k,v) VALUES(?,?)').bind(k,String(v)).run();
export async function getMeta(db,k){return (await db.prepare('SELECT v FROM mc_meta WHERE k=?').bind(k).first())?.v}

// Levels: audit (who allowed or changed what), info, warn, error. Rows are written in one statement.
export async function record(db,space,rows){
  if(!rows.length)return;
  const list=rows.map(r=>({at:r.at||now(),level:r.level,actor:r.actor||'',move:r.move||'',code:r.code||'',text:packed(r.text)}));
  await db.prepare(`INSERT INTO mc_events(space,at,level,actor,move,code,text)
    SELECT ?,json_extract(value,'$.at'),json_extract(value,'$.level'),json_extract(value,'$.actor'),json_extract(value,'$.move'),json_extract(value,'$.code'),json_extract(value,'$.text') FROM json_each(?)`)
    .bind(space,JSON.stringify(list)).run();
  // Workers Logs get the technical part only: no names, channels or addresses.
  for(const r of list)if(r.level==='warn'||r.level==='error')console.warn(JSON.stringify({at:r.at,level:r.level,move:r.move,code:r.code}));
}
export const audit=(db,space,actor,text,move='')=>record(db,space,[{level:'audit',actor,move,text}]);

const DAY=86400;
export async function purge(db){
  const t=now();
  await db.batch([
    db.prepare('DELETE FROM mc_index WHERE seen<=?').bind(t-WEEK),
    db.prepare('DELETE FROM mc_login WHERE expires<=?').bind(t),
    db.prepare('DELETE FROM mc_dm_grants WHERE expires<=?').bind(t),
    db.prepare("UPDATE mc_jobs SET secret=NULL,updated=?,stage='closed',flag='expired' WHERE secret IS NOT NULL AND expiry<=?").bind(t,t),
    db.prepare('DELETE FROM mc_jobs WHERE secret IS NULL AND updated<?').bind(t-30*DAY),
    // Progress details go after a quiet month. Receipts stay, so nothing is ever sent twice.
    ...['mc_items','mc_replies','mc_authors'].map(name=>db.prepare('DELETE FROM '+name+' WHERE move IN (SELECT id FROM mc_moves WHERE updated<?)').bind(t-30*DAY)),
    db.prepare("DELETE FROM mc_events WHERE level!='audit' AND at<?").bind(t-60*DAY),
    db.prepare('DELETE FROM mc_hours WHERE hour<?').bind(Math.floor(t/3600)-60*24),
    db.prepare("DELETE FROM mc_meta WHERE k LIKE 'member-%' AND CAST(v AS INTEGER)<?").bind(t-DAY),
    db.prepare('DELETE FROM mc_slack_links WHERE NOT EXISTS (SELECT 1 FROM mc_jobs j WHERE j.id=mc_slack_links.job AND j.secret IS NOT NULL AND j.expiry>?)').bind(t),
    db.prepare(`DELETE FROM mc_slack_tokens WHERE NOT EXISTS
      (SELECT 1 FROM mc_login l WHERE l.login=mc_slack_tokens.ref AND l.actor=mc_slack_tokens.actor AND l.space=mc_slack_tokens.space AND l.expires>?)
      AND NOT EXISTS (SELECT 1 FROM mc_slack_links r JOIN mc_jobs j ON j.id=r.job WHERE r.ref=mc_slack_tokens.ref
      AND j.actor=mc_slack_tokens.actor AND j.space=mc_slack_tokens.space AND j.secret IS NOT NULL AND j.expiry>?)`).bind(t,t)
  ]);
}
// D1 allows 1,000 queries per invocation. A batch counts once.
export function metered(db){
  const m={raw:db.raw??db,used:0};
  const wrap=st=>({st,bind:(...a)=>wrap(st.bind(...a)),run:()=>{m.used++;return st.run()},first:(...a)=>{m.used++;return st.first(...a)},all:()=>{m.used++;return st.all()}});
  m.prepare=sql=>wrap(m.raw.prepare(sql));
  m.batch=list=>{m.used++;return m.raw.batch(list.map(x=>x.st))};
  return m;
}
