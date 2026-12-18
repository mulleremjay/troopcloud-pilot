import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import worker from '../worker.js';

const digest = value => createHash('sha256').update(value).digest('base64');
function fixture(t){
  const db=new DatabaseSync(':memory:'); t.after(()=>db.close());
  db.exec(readFileSync(new URL('../schema.sql',import.meta.url),'utf8'));
  for(const [id,role] of [[1,'supervisor'],[2,'supervisor'],[3,'staff']]){
    db.prepare("INSERT INTO users (id,name,surname,mobile,email,password_hash,password_salt,role,status) VALUES (?,'Test','User','','user-'||?||'@example.invalid','','',?,'active')").run(id,id,role);
    db.prepare('INSERT INTO sessions (token,user_id,expires_at) VALUES (?,?,?)').run(digest('session-'+id),id,new Date(Date.now()+3600000).toISOString());
  }
  db.prepare("INSERT INTO user_mfa (user_id,secret_ciphertext,enabled) VALUES (1,'unused',1)").run();
  db.prepare('INSERT INTO mfa_recovery_codes (user_id,code_hash) VALUES (1,?)').run(digest('ABCDEFGH'));
  const env={DB:{prepare(sql){const stmt=db.prepare(sql);const bind=(...args)=>({first:async()=>stmt.get(...args)??null,all:async()=>({results:stmt.all(...args)}),run:async()=>{const result=stmt.run(...args);return {meta:{...result,last_row_id:result.lastInsertRowid}}}});return {...bind(),bind}}}};
  const request=(user,path,body)=>worker.fetch(new Request('https://troopcloud.test'+path,{method:'POST',headers:{Cookie:'tc_session=session-'+user,'Content-Type':'application/json'},body:JSON.stringify(body)}),env,{});
  return {db,request};
}

test('only the Owner with MFA can create a supervisor without a phone',async t=>{
  const {db,request}=fixture(t), data={name:'New',surname:'Supervisor',email:'new@example.invalid'};
  assert.equal((await request(2,'/api/supervisor/accounts',{...data,mfaCode:'ABCDEFGH'})).status,403);
  assert.equal((await request(3,'/api/supervisor/accounts',{...data,mfaCode:'ABCDEFGH'})).status,404);
  assert.equal((await request(1,'/api/supervisor/accounts',{...data,mfaCode:'wrong'})).status,403);
  assert.equal((await request(1,'/api/supervisor/accounts',{...data,mfaCode:'ABCDEFGH'})).status,201);
  const row=db.prepare('SELECT * FROM users WHERE email=?').get(data.email);
  assert.equal(row.mobile,''); assert.equal(row.role,'supervisor'); assert.equal(row.status,'active');
  assert.equal(row.profile_completed,0); assert.ok(row.password_hash); assert.ok(row.password_salt);
  assert.equal(db.prepare("SELECT count(*) AS count FROM audit_log WHERE action='supervisor.created' AND actor_user_id=1 AND target_id=?").get(row.id).count,1);
  assert.equal((await request(1,'/api/supervisor/accounts',{...data,mfaCode:'ABCDEFGH'})).status,403);
});

test('supervisor profile can omit phone numbers but staff still require them',async t=>{
  const {db,request}=fixture(t);
  const body={region:'Cape Town',hasTransport:true,emergencyName:'',emergencyPhone:'',experience:'',termsAccepted:true};
  assert.equal((await request(2,'/api/profile',body)).status,200);
  assert.equal(db.prepare('SELECT mobile FROM users WHERE id=2').get().mobile,'');
  assert.equal((await request(3,'/api/profile',body)).status,400);
  assert.equal((await request(2,'/api/profile',{...body,mobile:'invalid'})).status,400);
});
