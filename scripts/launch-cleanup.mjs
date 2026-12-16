import {createHash} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';

const testTables = [
  'event_message_reactions','event_chat_presence','event_messages','event_reminders',
  'event_action_locks','event_creation_requests','supervisor_ratings','supervisor_feedback',
  'peer_feedback','attendance','assignment_waitlist','shift_assignments','event_roles',
  'incident_escalation_deliveries','incident_updates','incidents','events','notification_log',
  'registration_otps','owner_access_codes'
];
const ownerTables = [
  'sessions','staff_availability','password_resets','owner_access','finance_document_access',
  'staff_documents','push_subscriptions','push_preferences','user_mfa','mfa_recovery_codes'
];
const assetPrefixes = ['event-images','event-chat','incident-photos','profile-images','bank-confirmations'];
const ownership = "(SELECT id FROM users WHERE role='supervisor' ORDER BY id LIMIT 1)";
const tracked = ['users','events','incidents'];
const snapshot = 'SELECT '+ownership+' AS owner_id,'+
  '(SELECT status FROM users WHERE id='+ownership+') AS owner_status,'+
  tracked.flatMap(table=>[
    '(SELECT COUNT(*) FROM '+table+') AS '+table+'_count',
    '(SELECT COALESCE(MAX(id),0) FROM '+table+') AS '+table+'_last'
  ]).join(',');
const snapshotFields = ['owner_id',...tracked.flatMap(table=>[table+'_count',table+'_last'])];

const statement = (sql,...params) => ({sql,params:params.map(String)});

function resetStatements(before) {
  const owner = before.owner_id;
  // A changed inventory raises an error inside the batch before any row is removed.
  const guard = statement('SELECT CASE WHEN owner_status=\'active\' AND '+
    snapshotFields.map(field=>field+'=CAST(? AS INTEGER)').join(' AND ')+
    ' THEN 1 ELSE abs(-9223372036854775808) END FROM ('+snapshot+')',
    ...snapshotFields.map(field=>before[field]));
  const postcheck = statement('SELECT '+
    testTables.map(table=>'(SELECT COUNT(*) FROM '+table+')').join('+')+' AS records_left,'+
    '(SELECT COUNT(*) FROM users) AS users_left,'+ownership+' AS owner_id');
  return [
    guard,
    ...testTables.map(table=>statement('DELETE FROM '+table)),
    ...ownerTables.map(table=>statement('DELETE FROM '+table+' WHERE user_id<>?',owner)),
    statement('DELETE FROM emergency_recovery_codes WHERE created_by<>?',owner),
    statement("DELETE FROM audit_log WHERE actor_user_id IS NOT ? OR (action NOT LIKE 'mfa.%' AND action NOT LIKE 'ownership.%' AND action<>'password_reset.completed')",owner),
    statement("DELETE FROM rate_limits WHERE key LIKE 'incident-note-notify:%' OR key LIKE 'chat-push:%'"),
    statement('DELETE FROM users WHERE id<>?',owner),
    postcheck
  ];
}

function generatedUpload(key) {
  const parts = key.split('/');
  return parts.length===3 && assetPrefixes.includes(parts[0]) &&
    /^\d+$/.test(parts[1]) && /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(parts[2]);
}

export async function launchCleanup({mode,d1,listObjects,deleteObject,report,expectedPlan}) {
  if (!['preview','apply'].includes(mode)) throw new Error('Choose preview or apply.');
  const [inventory] = await d1([statement(snapshot)]);
  const before = inventory[0];
  if (!Number.isSafeInteger(before?.owner_id) || before.owner_id<1 || before.owner_status!=='active') {
    throw new Error('Cleanup stopped because the active Owner could not be identified.');
  }
  const [ownerAssets,recordedAssets] = await d1([statement(
    'SELECT photo_key AS key FROM users WHERE id=? UNION SELECT object_key FROM staff_documents WHERE user_id=?',
    before.owner_id,before.owner_id),statement(
    'SELECT photo_key AS key FROM users WHERE id<>? UNION SELECT object_key FROM staff_documents WHERE user_id<>?'+
    ' UNION SELECT image_key FROM events UNION SELECT image_key FROM event_messages UNION SELECT photo_key FROM incidents',
    before.owner_id,before.owner_id)]);
  const protectedKeys = new Set(ownerAssets.map(asset=>asset.key).filter(Boolean));
  const recordedKeys = new Set(recordedAssets.map(asset=>asset.key).filter(Boolean));
  const listed = await listObjects();
  const ownerFilePrefixes=['profile-images/'+before.owner_id+'/','bank-confirmations/'+before.owner_id+'/'];
  const isOwnerFile = key=>protectedKeys.has(key) || ownerFilePrefixes.some(prefix=>key.startsWith(prefix));
  const deletions = listed.filter(key=>!isOwnerFile(key) && (recordedKeys.has(key) || generatedUpload(key))).sort();
  const previouslyPresent = listed.filter(isOwnerFile);
  const plan = createHash('sha256').update(JSON.stringify([snapshotFields.map(field=>before[field]),deletions])).digest('hex');
  report('The cleanup preserves the Owner and removes '+(before.users_count-1)+' other accounts, '+
    before.events_count+' events, '+before.incidents_count+' incidents and '+deletions.length+' test uploads.');
  const unclassified = listed.length-deletions.length-previouslyPresent.length;
  if (unclassified>0) report(unclassified+' R2 objects could not be linked to TroopCloud records or upload folders and are excluded.');
  if (mode==='preview') return plan;
  if (plan!==expectedPlan) throw new Error('The production inventory changed after preview. Run the cleanup again to take a fresh backup.');
  if (deletions.some(key=>key.split('/').some(part=>part==='.' || part==='..' || !part))) {
    throw new Error('A test upload has an unexpected key. Review R2 before proceeding.');
  }

  const results=await d1(resetStatements(before));
  const after=results.at(-1)?.[0];
  if (after?.users_left!==1 || after.owner_id!==before.owner_id || after.records_left!==0) {
    throw new Error('Database cleanup results could not be verified. Check the database before retrying.');
  }
  report('D1 verification confirmed the Owner is the only account and the test tables are empty.');
  for (const key of deletions) await deleteObject(key);
  const retained = new Set(await listObjects());
  if (deletions.some(key=>retained.has(key))) {
    throw new Error('Some planned test uploads remain. Check R2 before retrying.');
  }
  if (previouslyPresent.some(key=>!retained.has(key))) {
    throw new Error('An Owner asset that was present before cleanup could not be verified.');
  }
  report('R2 verification confirmed removal of '+deletions.length+' test uploads and preservation of the Owner’s files.');
}

async function run() {
  const mode=process.argv[2];
  const {CLOUDFLARE_ACCOUNT_ID:account,CLOUDFLARE_API_TOKEN:d1Token,TROOPCLOUD_R2_CLEANUP_API_TOKEN:r2Token}=process.env;
  if (!/^[a-f0-9]{32}$/.test(account||'') || !d1Token) throw new Error('Production Cloudflare credentials are required.');
  const config=JSON.parse(await readFile(new URL('../wrangler.jsonc',import.meta.url),'utf8'));
  const database=config.d1_databases.find(item=>item.binding==='DB' && item.database_name==='troopcloud-pilot');
  const bucket=config.r2_buckets.find(item=>item.binding==='DOCUMENTS' && item.bucket_name==='troopcloud-secure-documents');
  if (!database || !bucket) throw new Error('The TroopCloud production bindings could not be verified.');
  const base='https://api.cloudflare.com/client/v4/accounts/'+account;
  const r2Path='/r2/buckets/'+bucket.bucket_name+'/objects';
  async function request(path,token,label,options={}) {
    let response;
    try{
      response=await fetch(base+path,{
        ...options,headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
        signal:AbortSignal.timeout(25000)
      });
    }catch{
      throw new Error(label+' request could not be completed.');
    }
    if (response.status===204) return {};
    const data=await response.json().catch(()=>null);
    if (!response.ok || !data?.success) throw new Error(label+' failed (HTTP '+response.status+').');
    return data;
  }
  async function d1(batch) {
    const data=await request('/d1/database/'+database.database_id+'/query',d1Token,'D1 query',{
      method:'POST',body:JSON.stringify({batch})
    });
    if (!Array.isArray(data.result) || data.result.length!==batch.length || data.result.some(result=>!result.success)) {
      throw new Error('D1 did not confirm every statement in the batch.');
    }
    return data.result.map(result=>result.results||[]);
  }
  async function listObjects() {
    const keys=[];
    let cursor;
    do {
      const query=new URLSearchParams({per_page:'1000'});
      if (cursor) query.set('cursor',cursor);
      const data=await request(r2Path+'?'+query,r2Token||d1Token,'R2 inventory');
      if (!Array.isArray(data.result) || data.result.some(item=>typeof item.key!=='string')) {
        throw new Error('R2 did not return a valid object inventory.');
      }
      keys.push(...data.result.map(item=>item.key));
      const next=data.result_info?.is_truncated?data.result_info.cursor:null;
      if (data.result_info?.is_truncated && (!next || next===cursor)) throw new Error('R2 inventory is incomplete.');
      cursor=next;
    } while (cursor);
    return keys;
  }
  async function deleteObject(key) {
    await request(r2Path+'/'+key.split('/').map(encodeURIComponent).join('/'),r2Token||d1Token,'R2 deletion',{method:'DELETE'});
  }
  const planPath=process.env.TROOPCLOUD_LAUNCH_PLAN;
  if (mode==='apply'&&!planPath) throw new Error('A saved cleanup preview is required.');
  const expectedPlan=mode==='apply'?(await readFile(planPath,'utf8')).trim():undefined;
  const plan=await launchCleanup({mode,d1,listObjects,deleteObject,report:console.log,expectedPlan});
  if (mode==='preview'&&planPath) await writeFile(planPath,plan,{mode:0o600});
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  run().catch(error=>{console.error(error.message);process.exitCode=1;});
}
