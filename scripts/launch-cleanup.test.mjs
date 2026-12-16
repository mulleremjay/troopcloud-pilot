import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {launchCleanup} from './launch-cleanup.mjs';

const schema=readFileSync(new URL('../schema.sql',import.meta.url),'utf8');
const uuid='1c882970-2731-4318-955e-00f490ecf631';
const ownerFiles=['account/legacy-owner.jpg','bank-confirmations/5/'+uuid];
const testFiles=['event-images/1/'+uuid,'profile-images/1/'+uuid,'older-test-photo.png','event-chat/2/'+uuid];

function fixture(t) {
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec(schema);
  db.exec(`
    INSERT INTO users (id,name,surname,mobile,email,password_hash,password_salt,role,status,tier,profile_completed)
      VALUES (1,'Test','Crew','','crew@example.invalid','test','test','staff','active',1,1),
        (5,'Launch','Owner','','owner@example.invalid','owner-hash','owner-salt','supervisor','active',3,1),
        (7,'Test','Supervisor','','supervisor@example.invalid','test','test','supervisor','active',3,1);
    INSERT INTO sessions (token,user_id,expires_at) VALUES ('owner-session',5,'2027-01-01'),('test-session',1,'2027-01-01');
    INSERT INTO user_mfa (user_id,secret_ciphertext,enabled) VALUES (5,'owner-authenticator',1),(7,'test-authenticator',1);
    INSERT INTO mfa_recovery_codes (user_id,code_hash) VALUES (5,'owner-code'),(7,'test-code');
    INSERT INTO push_preferences (user_id,enabled) VALUES (5,1),(1,1);
    INSERT INTO owner_access (user_id,granted_by) VALUES (7,5);
    INSERT INTO audit_log (actor_user_id,action,target_type,target_id) VALUES
      (5,'mfa.enabled','user',5),(5,'event.created','event',1),(7,'mfa.enabled','user',7);
    INSERT INTO shift_assignments (event_id,role_id,user_id,status) VALUES (1,1,1,'confirmed');
    INSERT INTO incidents (event_id,reported_by,category,priority,title) VALUES (1,1,'other','can_wait','Test incident');
    INSERT INTO notification_log (user_id,channel,subject,body) VALUES (5,'push','Test notification','Test');
    UPDATE events SET created_by=5,supervisor_id=7 WHERE id=1;
  `);
  const photo=db.prepare('UPDATE users SET photo_key=? WHERE id=?');
  photo.run(ownerFiles[0],5);
  photo.run(testFiles[2],1);
  db.prepare('UPDATE events SET image_key=? WHERE id=1').run(testFiles[0]);
  db.prepare("INSERT INTO staff_documents (user_id,kind,object_key,original_name,content_type,size_bytes) VALUES (5,'bank',?,'document.pdf','application/pdf',1)")
    .run(ownerFiles[1]);
  const files=new Set([...ownerFiles,...testFiles,'unclassified']);
  const report=[];
  function d1(batch) {
    db.exec('BEGIN');
    try {
      const results=batch.map(({sql,params})=>db.prepare(sql).all(...params));
      db.exec('COMMIT');
      return results;
    } catch(error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  const clients={d1,listObjects:()=>[...files],deleteObject:key=>files.delete(key),report:message=>report.push(message)};
  return {db,files,report,clients};
}

test('launch cleanup preserves the Owner account, session, MFA and files',async t=>{
  const {db,files,clients}=fixture(t);
  const ownerRows=()=>['users','sessions','user_mfa','mfa_recovery_codes','staff_documents','push_preferences'].map(table=>
    db.prepare('SELECT * FROM '+table+' WHERE '+(table==='users'?'id':'user_id')+'=5').all());
  const ownerBefore=ownerRows();
  const expectedPlan=await launchCleanup({...clients,mode:'preview'});
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM users').get().count,3);
  assert.equal(files.size,7);

  await launchCleanup({...clients,mode:'apply',expectedPlan});
  assert.deepEqual(ownerRows(),ownerBefore);
  assert.deepEqual(db.prepare('SELECT id FROM users').all().map(row=>row.id),[5]);
  for (const table of ['events','shift_assignments','incidents','notification_log','owner_access']) {
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM '+table).get().count,0);
  }
  assert.deepEqual(db.prepare('SELECT action FROM audit_log').all().map(row=>row.action),['mfa.enabled']);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
  assert.deepEqual([...files],[...ownerFiles,'unclassified']);
});

test('cleanup stops before changing anything if files change after preview',async t=>{
  const {db,files,clients}=fixture(t);
  const expectedPlan=await launchCleanup({...clients,mode:'preview'});
  files.add('incident-photos/1/'+uuid);
  await assert.rejects(launchCleanup({...clients,mode:'apply',expectedPlan}),/inventory changed after preview/);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM users').get().count,3);
  assert.equal(files.size,8);
});

test('the database batch stops before deleting if an account arrives after inventory',async t=>{
  const {db,files,clients}=fixture(t);
  const expectedPlan=await launchCleanup({...clients,mode:'preview'});
  const d1=batch=>{
    if (batch.length>2) db.exec("INSERT INTO users (name,surname,mobile,email,password_hash,password_salt) VALUES ('New','Crew','','new@example.invalid','test','test')");
    return clients.d1(batch);
  };
  await assert.rejects(launchCleanup({...clients,d1,mode:'apply',expectedPlan}),/integer overflow/);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM users').get().count,4);
  assert.ok(db.prepare('SELECT 1 FROM events WHERE id=1').get());
  assert.equal(files.size,7);
});

test('cleanup requires an active Owner and R2 access before deleting records',async t=>{
  const {db,files,clients}=fixture(t);
  const expectedPlan=await launchCleanup({...clients,mode:'preview'});
  const listObjects=()=>{throw new Error('Test R2 access failure.');};
  await assert.rejects(launchCleanup({...clients,listObjects,mode:'apply',expectedPlan}),/R2 access failure/);
  db.exec("UPDATE users SET status='disabled' WHERE id=5");
  await assert.rejects(launchCleanup({...clients,mode:'apply',expectedPlan}),/active Owner/);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM users').get().count,3);
  assert.equal(files.size,7);
});
