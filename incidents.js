const CATEGORIES = new Set([
  'card_payments', 'printer_tickets', 'scanner_access', 'network', 'ticketing_pos',
  'cash_float', 'recorded_mistake', 'customer', 'safety', 'equipment', 'other'
]);
const PRIORITIES = ['critical', 'high', 'not_affecting', 'can_wait'];
const OPEN_STATUSES = ['open', 'acknowledged', 'in_progress'];
const STATUSES = [...OPEN_STATUSES, 'resolved', 'cancelled'];
const OPEN_SQL = "('open','acknowledged','in_progress')";
const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const NOTE_NOTIFICATION_COOLDOWN_SECONDS = 10 * 60;
const SELECT_INCIDENT = 'SELECT i.*, e.title AS event_title FROM incidents i LEFT JOIN events e ON e.id=i.event_id';
const LATEST = ' LEFT JOIN incident_updates latest ON latest.id=(SELECT MAX(id) FROM incident_updates WHERE incident_id=i.id)';
const SELECT_SUMMARY = 'SELECT i.*, e.title AS event_title, latest.id AS latest_id, latest.kind AS latest_kind,' +
  ' latest.body AS latest_body, latest.created_at AS latest_at FROM incidents i LEFT JOIN events e ON e.id=i.event_id' + LATEST;
const SUPERVISOR_SUMMARY = 'SELECT i.*, e.title AS event_title, latest.id AS latest_id, latest.kind AS latest_kind,' +
  ' latest.body AS latest_body, latest.created_at AS latest_at, reporter.name AS reporter_name, reporter.surname AS reporter_surname,' +
  ' assignee.name AS assignee_name, assignee.surname AS assignee_surname FROM incidents i LEFT JOIN events e ON e.id=i.event_id' +
  ' LEFT JOIN users reporter ON reporter.id=i.reported_by LEFT JOIN users assignee ON assignee.id=i.assigned_to' + LATEST;
const INCIDENT_ORDER = " ORDER BY CASE i.priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'not_affecting' THEN 2 ELSE 3 END, datetime(i.created_at), i.id";
const ACTIVE_SUPERVISORS = "SELECT id,name,email FROM users WHERE role='supervisor' AND status='active'";
const ESCALATION_ACTIVE = "status='open' AND priority='critical' AND acknowledged_at IS NULL";
const ESCALATION_DUE = ESCALATION_ACTIVE + " AND escalated_at IS NULL" +
  " AND datetime(COALESCE((SELECT created_at FROM incident_updates WHERE incident_id=incidents.id AND kind='reopen' ORDER BY id DESC LIMIT 1),created_at))<=datetime('now','-10 minutes')";
const ESCALATION_RETRY_MINUTES = [5,10,20];

function positiveId(value) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^[1-9]\d*$/.test(value))) return null;
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function inputText(value, max, min = 0) {
  if (value == null && min === 0) return '';
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return text.length >= min && text.length <= max && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text) ? text : null;
}

function escapeText(value) {
  return value == null ? null : String(value).replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[ch]);
}

async function input(request) {
  const value = await request.json().catch(() => null);
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

export function incidentTablesReady(env) {
  return env.DB.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='incidents'").first();
}

function escalationDeliveryReady(env) {
  return env.DB.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='incident_escalation_deliveries'").first();
}

function summary(row) {
  const {photo_key, photo_content_type, latest_id, latest_kind, latest_body, latest_at, ...incident} = row;
  for (const field of ['title','description','location','event_title','resolution','fixed_by_text']) {
    incident[field] = escapeText(incident[field]);
  }
  incident.hasPhoto = Boolean(photo_key);
  incident.photoUrl = photo_key ? '/api/incidents/' + row.id + '/photo' : null;
  incident.photoContentType = photo_content_type;
  if (latest_id !== undefined) {
    incident.latestUpdate = latest_id == null ? null : {
      id: latest_id, kind: latest_kind, body: escapeText(latest_body), created_at: latest_at
    };
  }
  return incident;
}

function person(row, mobile) {
  if (!row) return null;
  const result = {id:row.id, name:escapeText(row.name), surname:escapeText(row.surname)};
  if (mobile) result.mobile = escapeText(row.mobile);
  return result;
}

async function detail(env, incident, user, services) {
  const {results: timeline} = await env.DB.prepare(
    'SELECT iu.*, u.name, u.surname FROM incident_updates iu LEFT JOIN users u ON u.id=iu.user_id WHERE iu.incident_id=? ORDER BY iu.id'
  ).bind(incident.id).all();
  const people = await env.DB.prepare(
    'SELECT id,name,surname,mobile,role,status FROM users WHERE id IN (?,?,?)'
  ).bind(incident.reported_by, incident.assigned_to, incident.fixed_by_user_id).all();
  const reporter = people.results.find(row => row.id === incident.reported_by);
  const assignee = people.results.find(row => row.id === incident.assigned_to);
  const reporterView = incident.reported_by === user.id;
  let escalationDelivery;
  if (user.role === 'supervisor' && incident.escalated_at) {
    const delivery = await escalationDeliveryReady(env) && await env.DB.prepare(
      'SELECT status,attempts,channel,accepted_count,last_attempt_at,next_attempt_at FROM incident_escalation_deliveries WHERE incident_id=?'
    ).bind(incident.id).first();
    escalationDelivery = delivery || {status:'unverified'};
  }
  return services.respond({incident:{
    ...summary(incident),
    reporter:person(reporter, user.role === 'supervisor'),
    assignee:person(assignee, reporterView && assignee?.role === 'supervisor' && assignee.status === 'active'),
    fixedBy:person(people.results.find(row => row.id === incident.fixed_by_user_id),false),
    escalationDelivery,
    timeline:timeline.map(({name,surname,...update}) => ({
      ...update,
      body:escapeText(update.body),
      author:person(update.user_id == null ? null : {id:update.user_id,name,surname}, false)
    }))
  }});
}

// Keep updates, timeline entries and audit entries atomic. Each INSERT is conditional
// on the prior statement changing a row, which also suppresses duplicate transitions.
async function change(env, incidentId, userId, statement, kind, body, action, followUp) {
  const [result] = await env.DB.batch([
    statement,
    env.DB.prepare('INSERT INTO incident_updates (incident_id,user_id,kind,body) SELECT ?,?,?,? WHERE changes()=1')
      .bind(incidentId,userId,kind,body),
    env.DB.prepare("INSERT INTO audit_log (actor_user_id,action,target_type,target_id,detail) SELECT ?,?,'incident',?,'' WHERE changes()=1")
      .bind(userId,'incident.'+action,incidentId),
    ...(followUp ? [followUp] : [])
  ]);
  return result.meta.changes === 1;
}

function update(env, id, fields, values, condition = '1', conditionValues = []) {
  return env.DB.prepare('UPDATE incidents SET '+fields+', updated_at=CURRENT_TIMESTAMP WHERE id=? AND '+condition)
    .bind(...values,id,...conditionValues);
}

function incidentLink(id) {
  return '/?view=incident&incidentId='+id;
}

function urgent(priority) {
  return priority === 'critical' || priority === 'high';
}

function notify(env, services, incidentId, recipients, subject, text, sendPush, origin) {
  const path = incidentLink(incidentId);
  const emailAction = {url:new URL(path,origin).href, label:'View incident'};
  const emailJobs = recipients.map(user => services.email(env,user.id,subject,{incidentId,text},user.email,user.name,emailAction));
  const pushJob = sendPush && services.pushMany(env,recipients.map(user => user.id),subject,text,path,{incidentId});
  return Promise.all([...emailJobs,pushJob]);
}

async function incidentLeadership(env, services, eventId) {
  const [team, owner] = await Promise.all([
    eventId == null ? [] : services.eventSupervisors(env,eventId),
    env.DB.prepare(ACTIVE_SUPERVISORS+" AND id=(SELECT id FROM users WHERE role='supervisor' ORDER BY id LIMIT 1)").first()
  ]);
  return [...new Map([...team,...(owner?[owner]:[])].map(person=>[Number(person.id),person])).values()];
}

async function notifyLeadership(env, services, incidentId, eventId, priority, origin) {
  const sendPush = urgent(priority);
  const results = eventId == null && sendPush
    ? (await env.DB.prepare(ACTIVE_SUPERVISORS).all()).results
    : await incidentLeadership(env,services,eventId);
  const label = {critical:'Critical',high:'High',not_affecting:'Not affecting work',can_wait:'Can wait'}[priority];
  await notify(env,services,incidentId,results,label+' incident #'+incidentId,
    'An incident needs your attention. Sign in to see the report.',sendPush,origin);
}

async function notifyReporter(env, services, incident, activity, origin) {
  const reporter = await env.DB.prepare("SELECT id,email,name FROM users WHERE id=? AND status='active'")
    .bind(incident.reported_by).first();
  if (reporter) await notify(env,services,incident.id,[reporter],'Incident '+activity+' #'+incident.id,
    'There is an update on your incident. Sign in to see the details.',true,origin);
}

async function notifyLeadershipOfNote(env, services, incidentId, origin) {
  const incident = await env.DB.prepare('SELECT assigned_to,event_id FROM incidents WHERE id=?').bind(incidentId).first();
  if (!incident) return;
  const assignee = incident.assigned_to == null ? null :
    await env.DB.prepare(ACTIVE_SUPERVISORS+' AND id=?').bind(incident.assigned_to).first();
  const recipients = assignee ? [assignee] : await incidentLeadership(env,services,incident.event_id);
  if (!recipients.length) return;

  // Reserve the rolling cooldown in the database before sending either channel.
  const claim = env.DB.prepare('INSERT INTO rate_limits (key,window,hits,expires) VALUES (?,unixepoch(),1,unixepoch()+?)'+
    ' ON CONFLICT(key) DO UPDATE SET window=excluded.window,hits=excluded.hits,expires=excluded.expires'+
    ' WHERE rate_limits.expires<=excluded.window');
  const claims = await env.DB.batch(recipients.map(user=>
    claim.bind('incident-note-notify:'+incidentId+':'+user.id,NOTE_NOTIFICATION_COOLDOWN_SECONDS)));
  const due = recipients.filter((_,index)=>claims[index].meta.changes === 1);
  if (due.length) await notify(env,services,incidentId,due,'New update on incident #'+incidentId,
    'A new update is available. Sign in to review it.',true,origin);
}

async function create(request, env, user, origin, services) {
  const {respond} = services;
  const data = await input(request);
  if (!data) return respond({error:'Send an incident as a JSON object.'},400);
  const {category} = data;
  const priority = data.priority ?? (category === 'safety' ? 'critical' : null);
  const title = inputText(data.title,120,3), description = inputText(data.description,2000), location = inputText(data.location,120);
  const eventId = data.eventId == null ? null : positiveId(data.eventId);
  if (!CATEGORIES.has(category) || !PRIORITIES.includes(priority) || title == null || description == null || location == null ||
    (data.eventId != null && eventId == null)) return respond({error:'Check the incident category, priority, title, description, location and event.'},400);
  if (eventId !== null && !await env.DB.prepare('SELECT id FROM events WHERE id=?').bind(eventId).first()) {
    return respond({error:'Event not found.'},404);
  }
  // Enforce a rolling hour inside the INSERT so concurrent requests share the same limit.
  const canReport = " (?='supervisor' OR ? IS NULL OR EXISTS(SELECT 1 FROM shift_assignments WHERE event_id=? AND user_id=? AND status='confirmed'))";
  const [created] = await env.DB.batch([
    env.DB.prepare('INSERT INTO incidents (event_id,reported_by,category,priority,title,description,location)' +
      ' SELECT ?,?,?,?,?,?,? WHERE (SELECT COUNT(*) FROM incidents WHERE reported_by=? AND datetime(created_at)>datetime(\'now\',\'-1 hour\'))<10 AND'+canReport)
      .bind(eventId,user.id,category,priority,title,description,location,user.id,user.role,eventId,eventId,user.id),
    env.DB.prepare("INSERT INTO incident_updates (incident_id,user_id,kind,body) SELECT last_insert_rowid(),?,'status','Incident reported.' WHERE changes()=1")
      .bind(user.id),
    env.DB.prepare("INSERT INTO audit_log (actor_user_id,action,target_type,target_id,detail)" +
      " SELECT ?,'incident.created','incident',(SELECT incident_id FROM incident_updates WHERE id=last_insert_rowid()),'' WHERE changes()=1")
      .bind(user.id)
  ]);
  if (created.meta.changes !== 1) {
    if (eventId !== null && user.role !== 'supervisor' && !await env.DB.prepare(
      "SELECT 1 FROM shift_assignments WHERE event_id=? AND user_id=? AND status='confirmed'"
    ).bind(eventId,user.id).first()) return respond({error:'Only confirmed crew can report incidents for this event.'},403);
    return respond({error:'You can report up to 10 incidents per hour.'},429,{'Retry-After':'3600'});
  }
  const id = Number(created.meta.last_row_id);
  await services.defer(notifyLeadership(env,services,id,eventId,priority,origin));
  return respond({ok:true,id,status:'open',priority},201);
}

function listPage(params) {
  const before = params.get('before'), limit = params.get('limit');
  const size = limit === null ? 50 : positiveId(limit);
  const cursor = before === null ? null : positiveId(before);
  return size && size <= 100 && (before === null || cursor) ? {size,cursor} : null;
}

async function mine(env, user, params, services) {
  const page = listPage(params);
  if (!page) return services.respond({error:'Invalid incident page.'},400);
  const where = ' WHERE i.reported_by=?'+(page.cursor ? ' AND i.id<?' : '');
  const bindings = [user.id,...(page.cursor ? [page.cursor] : []),page.size+1];
  const {results} = await env.DB.prepare(SELECT_SUMMARY+where+' ORDER BY i.id DESC LIMIT ?').bind(...bindings).all();
  return services.respond({incidents:results.slice(0,page.size).map(summary),nextBefore:results.length>page.size?results[page.size-1].id:null});
}

function dashboardFilter(params) {
  const rawStatuses = params.getAll('status');
  const statuses = [...new Set(rawStatuses.flatMap(value => value.split(',')).map(value => value.trim()))];
  const priority = params.get('priority'), category = params.get('category'), event = params.get('eventId');
  const eventId = event === null ? null : positiveId(event);
  const openOnly = params.get('openOnly');
  if (statuses.some(status => !STATUSES.includes(status)) || (event !== null && !eventId) ||
    (priority !== null && !PRIORITIES.includes(priority)) || (category !== null && !CATEGORIES.has(category)) ||
    (openOnly !== null && !['true','false','1','0'].includes(openOnly))) return null;
  const selectedStatuses = statuses.length ? statuses : (openOnly === 'false' || openOnly === '0' ? STATUSES : OPEN_STATUSES);
  const conditions = [], bindings = [];
  for (const [field,value] of [['priority',priority],['event_id',eventId],['category',category]]) {
    if (value !== null) {
      conditions.push('i.'+field+'=?');
      bindings.push(value);
    }
  }
  const statusCondition = 'i.status IN ('+selectedStatuses.map(() => '?').join(',')+')';
  return {
    where:' WHERE '+[statusCondition,...conditions].join(' AND '),
    bindings:[...selectedStatuses,...bindings],
    summaryWhere:conditions.length ? ' WHERE '+conditions.join(' AND ') : '',
    summaryBindings:bindings
  };
}

const INCIDENT_TIMES = 'AVG(unixepoch(i.acknowledged_at)-unixepoch(i.created_at)) AS averageAcknowledgeSeconds,'+
  ' AVG(unixepoch(i.resolved_at)-unixepoch(i.created_at)) AS averageResolveSeconds';

async function dashboard(env, params, services) {
  const filter = dashboardFilter(params);
  const limit = params.has('limit') ? positiveId(params.get('limit')) : 50;
  const offset = params.has('offset') && params.get('offset') !== '0' ? positiveId(params.get('offset')) : 0;
  if (!filter || !limit || limit > 100 || offset === null) return services.respond({error:'Invalid incident filter or page.'},400);
  const {where,bindings,summaryWhere,summaryBindings} = filter;
  const [rows,counts,times,overview,events] = await env.DB.batch([
    env.DB.prepare(SUPERVISOR_SUMMARY+where+INCIDENT_ORDER+' LIMIT ? OFFSET ?').bind(...bindings,limit+1,offset),
    env.DB.prepare('SELECT i.status,i.priority,COUNT(*) AS total FROM incidents i'+where+' GROUP BY i.status,i.priority').bind(...bindings),
    env.DB.prepare('SELECT '+INCIDENT_TIMES+' FROM incidents i'+where).bind(...bindings),
    env.DB.prepare("SELECT COUNT(CASE WHEN i.status='open' THEN 1 END) AS open,"+
      " COUNT(CASE WHEN i.status='acknowledged' THEN 1 END) AS acknowledged,"+
      " COUNT(CASE WHEN i.status='in_progress' THEN 1 END) AS inProgress,"+
      " COUNT(CASE WHEN i.status='resolved' AND date(i.resolved_at,'+2 hours')=date('now','+2 hours') THEN 1 END) AS resolvedToday,"+
      INCIDENT_TIMES+' FROM incidents i'+summaryWhere).bind(...summaryBindings),
    env.DB.prepare('SELECT id,title FROM events WHERE id IN (SELECT event_id FROM incidents WHERE event_id IS NOT NULL) ORDER BY title COLLATE NOCASE,id').bind()
  ]);
  const byStatus = Object.fromEntries(STATUSES.map(value => [value,0]));
  const byPriority = Object.fromEntries(PRIORITIES.map(value => [value,0]));
  for (const row of counts.results) {
    byStatus[row.status] += row.total;
    byPriority[row.priority] += row.total;
  }
  return services.respond({
    incidents:rows.results.slice(0,limit).map(({reporter_name,reporter_surname,assignee_name,assignee_surname,...row}) => ({
      ...summary(row),
      reporter:person({id:row.reported_by,name:reporter_name,surname:reporter_surname},false),
      assignee:row.assigned_to == null ? null : person({id:row.assigned_to,name:assignee_name,surname:assignee_surname},false)
    })),
    counts:{byStatus,byPriority},
    ...times.results[0],
    overview:overview.results[0],
    events:events.results.map(event => ({id:event.id,title:escapeText(event.title)})),
    nextOffset:rows.results.length>limit?offset+limit:null
  });
}

async function dashboardCounts(env, params, services) {
  const event = params.get('eventId');
  const eventId = event === null ? null : positiveId(event);
  if (event !== null && !eventId) return services.respond({error:'Invalid event.'},400);
  const query = "SELECT COUNT(*) AS open,COUNT(CASE WHEN priority='critical' THEN 1 END) AS critical"+
    ' FROM incidents WHERE status IN '+OPEN_SQL+(eventId ? ' AND event_id=?' : '');
  return services.respond(await env.DB.prepare(query).bind(...(eventId ? [eventId] : [])).first());
}

async function incidentOptions(env, incident, services) {
  const [supervisors,crew] = await env.DB.batch([
    env.DB.prepare("SELECT id,name,surname FROM users WHERE role='supervisor' AND status='active' ORDER BY name,surname,id").bind(),
    incident.event_id
      ? env.DB.prepare("SELECT DISTINCT u.id,u.name,u.surname FROM users u JOIN shift_assignments a ON a.user_id=u.id"+
        " WHERE a.event_id=? AND a.status='confirmed' ORDER BY u.name,u.surname,u.id").bind(incident.event_id)
      : env.DB.prepare("SELECT id,name,surname FROM users WHERE role='staff' AND status='active' ORDER BY name,surname,id").bind()
  ]);
  return services.respond({supervisors:supervisors.results.map(row => person(row,false)),crew:crew.results.map(row => person(row,false))});
}

async function supervisorAction(env, user, incident, action, data, origin, services) {
  const {id} = incident, {respond} = services;
  let statement, kind, body, reporterActivity, assigneeToNotify, auditAction = action;
  switch (action) {
    case 'acknowledge':
      statement = update(env,id,"status='acknowledged', acknowledged_at=CURRENT_TIMESTAMP, acknowledged_by=?",
        [user.id],"status='open'");
      kind = 'status';
      body = 'Incident acknowledged.';
      reporterActivity = auditAction = 'acknowledged';
      break;
    case 'status': {
      const status = data.status;
      const label = status === 'cancelled' ? 'Incident cancelled.' : 'Work started.';
      const reason = inputText(data.reason,2000-label.length-1,status === 'cancelled' ? 1 : 0);
      if (!['in_progress','cancelled'].includes(status) || reason == null) {
        return respond({error:'Choose In progress or enter a reason to cancel the incident.'},400);
      }
      kind = 'status';
      auditAction = status;
      body = reason ? label+'\n'+reason : label;
      if (status === 'in_progress' && incident.status === 'open') {
        statement = update(env,id,"status='in_progress', acknowledged_at=CURRENT_TIMESTAMP, acknowledged_by=?",
          [user.id],"status='open'");
        reporterActivity = 'acknowledged';
      } else {
        statement = update(env,id,'status=?',[status],'status IN '+OPEN_SQL+' AND status=? AND status<>?',[incident.status,status]);
      }
      break;
    }
    case 'priority': {
      if (!PRIORITIES.includes(data.priority)) return respond({error:'Choose a valid priority.'},400);
      const label = 'Priority changed from '+incident.priority+' to '+data.priority+'.';
      const reason = inputText(data.reason,2000-label.length-1,data.reason === undefined ? 0 : 1);
      if (reason == null) return respond({error:'Enter a reason for the priority change.'},400);
      statement = update(env,id,'priority=?',[data.priority],'priority<>? AND priority=?',[data.priority,incident.priority]);
      kind = 'priority';
      body = reason ? label+'\n'+reason : label;
      break;
    }
    case 'assign': {
      const assigneeId = data.assignedTo === 'me' ? user.id : positiveId(data.assignedTo);
      const assignee = assigneeId && await env.DB.prepare(ACTIVE_SUPERVISORS+' AND id=?').bind(assigneeId).first();
      if (!assignee) {
        return respond({error:'Choose an active supervisor or assign the incident to yourself.'},400);
      }
      statement = update(env,id,'assigned_to=?',[assigneeId],
        "assigned_to IS NOT ? AND EXISTS(SELECT 1 FROM users WHERE id=? AND role='supervisor' AND status='active')",[assigneeId,assigneeId]);
      kind = 'assignment';
      body = 'Assigned to supervisor #'+assigneeId+'.';
      if (assigneeId !== user.id) assigneeToNotify = assignee;
      break;
    }
    case 'resolve': {
      const fixedById = data.fixed_by_user_id ?? data.fixedByUserId;
      const resolution = inputText(data.resolution,2000,1);
      const fixedByText = inputText(data.fixed_by_text ?? data.fixedByText,120);
      const fixedByUser = fixedById == null ? null : positiveId(fixedById);
      if (resolution == null || fixedByText == null || (fixedById != null && fixedByUser == null) || (!fixedByUser && !fixedByText)) {
        return respond({error:'Enter a resolution and identify who fixed the incident.'},400);
      }
      if (fixedByUser && !await env.DB.prepare('SELECT 1 FROM users WHERE id=?').bind(fixedByUser).first()) {
        return respond({error:'Choose a valid user who fixed the incident.'},400);
      }
      statement = update(env,id,"status='resolved', resolved_at=CURRENT_TIMESTAMP, resolved_by=?, fixed_by_user_id=?, fixed_by_text=?, resolution=?",
        [user.id,fixedByUser,fixedByText || null,resolution],'status IN '+OPEN_SQL+
        ' AND (? IS NULL OR EXISTS(SELECT 1 FROM users WHERE id=?))',[fixedByUser,fixedByUser]);
      kind = 'resolution';
      body = resolution;
      reporterActivity = auditAction = 'resolved';
      break;
    }
  }
  if (!await change(env,id,user.id,statement,kind,body,auditAction)) {
    return respond({error:'The incident has changed or the action does not apply to its current state.'},409);
  }
  if (assigneeToNotify) {
    await services.defer(notify(env,services,id,[assigneeToNotify],'Incident #'+id+' assigned to you',
      'An incident has been assigned to you. Sign in to review it.',true,origin));
  }
  if (reporterActivity) await services.defer(notifyReporter(env,services,incident,reporterActivity,origin));
  if (action === 'priority' && urgent(data.priority) && OPEN_STATUSES.includes(incident.status)) {
    await services.defer(notifyLeadership(env,services,id,incident.event_id,data.priority,origin));
  }
  return respond({ok:true});
}

async function addNote(env, user, incident, data, origin, services) {
  const note = inputText(data.body,2000,1);
  if (note == null) return services.respond({error:'Write a note up to 2000 characters.'},400);
  const statement = update(env,incident.id,'updated_at=CURRENT_TIMESTAMP',[]);
  if (!await change(env,incident.id,user.id,statement,'note',note,'note_added')) {
    return services.respond({error:'Incident not found.'},404);
  }
  if (user.role === 'supervisor') await services.defer(notifyReporter(env,services,incident,'note added',origin));
  else await services.defer(notifyLeadershipOfNote(env,services,incident.id,origin));
  return services.respond({ok:true},201);
}

async function reopen(env, user, incident, origin, services) {
  const statement = update(env,incident.id,"status='open', acknowledged_at=NULL, acknowledged_by=NULL, resolved_at=NULL, resolved_by=NULL,"+
    ' fixed_by_user_id=NULL, fixed_by_text=NULL, resolution=NULL',[],
    "status='resolved' AND datetime(resolved_at) BETWEEN datetime('now','-48 hours') AND CURRENT_TIMESTAMP");
  if (!await change(env,incident.id,user.id,statement,'reopen','Incident reopened.','reopened')) {
    return services.respond({error:'An incident can be reopened within 48 hours of resolution.'},409);
  }
  await services.defer(notifyReporter(env,services,incident,'reopened',origin));
  return services.respond({ok:true,status:'open'});
}

async function validPhoto(file) {
  if (!(file instanceof File) || !PHOTO_TYPES.includes(file.type) || file.size > MAX_PHOTO_BYTES) return false;
  const bytes = new Uint8Array(await file.slice(0,12).arrayBuffer());
  if (file.type === 'image/jpeg') return bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  if (file.type === 'image/png') return [137,80,78,71,13,10,26,10].every((byte,index) => bytes[index] === byte);
  return String.fromCharCode(...bytes.slice(0,4)) === 'RIFF' && String.fromCharCode(...bytes.slice(8,12)) === 'WEBP';
}

async function photoForm(request) {
  const reader = request.body?.getReader();
  if (!reader) return null;
  const chunks = [];
  let length = 0;
  try {
    while (true) {
      const {done,value} = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_PHOTO_BYTES + 65536) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
    return await new Response(new Blob(chunks),{headers:{'Content-Type':request.headers.get('Content-Type')||''}}).formData();
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

async function uploadPhoto(request, env, user, incident, services) {
  const {respond} = services;
  if (incident.reported_by !== user.id) return respond({error:'Only the reporter can upload a photo.'},403);
  if (!env.DOCUMENTS) return respond({error:'Photo storage is unavailable.'},503);
  const file = (await photoForm(request))?.get('photo');
  if (!await validPhoto(file)) return respond({error:'Use a JPG, PNG or WebP photo up to 5 MB.'},400);
  const key = 'incident-photos/'+incident.id+'/'+crypto.randomUUID();
  await env.DOCUMENTS.put(key,file.stream(),{httpMetadata:{contentType:file.type}});
  const remove = async objectKey => {
    if (objectKey) await env.DOCUMENTS.delete(objectKey).catch(error => console.error('Incident photo cleanup failed',String(error)));
  };
  const statement = update(env,incident.id,'photo_key=?, photo_content_type=?',[key,file.type],'photo_key IS ?',[incident.photo_key]);
  let changed;
  try {
    changed = await change(env,incident.id,user.id,statement,'note',incident.photo_key?'Photo replaced.':'Photo attached.','photo_uploaded');
  } catch (error) {
    // A failed batch rolls back the photo reference along with the timeline and audit rows.
    await remove(key);
    throw error;
  }
  if (!changed) {
    await remove(key);
    return respond({error:'The incident photo changed. Please try again.'},409);
  }
  await services.defer(remove(incident.photo_key));
  return respond({ok:true,photoUrl:'/api/incidents/'+incident.id+'/photo'},201);
}

async function photoFile(env, incident, services) {
  const object = incident.photo_key ? await env.DOCUMENTS?.get(incident.photo_key) : null;
  if (!object) return services.respond({error:'Photo not found.'},404);
  return new Response(object.body,{headers:{
    'Content-Type':incident.photo_content_type,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'
  }});
}

export async function routeIncidents(request, env, user, url, services) {
  const {pathname:path,searchParams,origin} = url;
  const {method} = request, {respond} = services;
  const supervisorRoute = path === '/api/supervisor/incidents' || path.startsWith('/api/supervisor/incidents/');
  if (supervisorRoute && user.role !== 'supervisor') return respond({error:'Supervisor access is required.'},403);
  const match = path.match(supervisorRoute
    ? /^\/api\/supervisor\/incidents\/(\d+)\/(acknowledge|status|priority|assign|resolve|options)$/
    : /^\/api\/incidents\/(\d+)(?:\/(notes|reopen|photo))?$/);
  const collection = path === '/api/incidents' && method === 'POST';
  const own = path === '/api/incidents/mine' && method === 'GET';
  const all = path === '/api/supervisor/incidents' && method === 'GET';
  const counts = path === '/api/supervisor/incidents/counts' && method === 'GET';
  const id = match ? positiveId(match[1]) : null;
  const action = match?.[2];
  const record = id && (method === 'GET' ? !action || action === 'photo' || action === 'options' :
    method === 'POST' && Boolean(action) && action !== 'options');
  if (!collection && !own && !all && !counts && !record) return respond({error:'Not found.'},404);
  const photoUpload = action === 'photo' && method === 'POST';
  const bucket = photoUpload ? 'incident-photo' : method === 'GET' ? 'incident-read' : 'incident-write';
  if (await services.tooMany(env,request,bucket,photoUpload?6:method==='GET'?120:60,60,String(user.id))) {
    return respond({error:'Too many incident requests. Please try again in a minute.'},429,{'Retry-After':'60'});
  }
  if (!await incidentTablesReady(env)) return respond({error:'Incident storage is not available yet.'},503);
  if (collection) return create(request,env,user,origin,services);
  if (own) return mine(env,user,searchParams,services);
  if (all) return dashboard(env,searchParams,services);
  if (counts) return dashboardCounts(env,searchParams,services);
  const incident = await env.DB.prepare(SELECT_INCIDENT+' WHERE i.id=?').bind(id).first();
  if (!incident || (user.role !== 'supervisor' && incident.reported_by !== user.id)) return respond({error:'Incident not found.'},404);
  if (action === 'options') return incidentOptions(env,incident,services);
  if (method === 'GET') return action === 'photo' ? photoFile(env,incident,services) : detail(env,incident,user,services);
  if (photoUpload) return uploadPhoto(request,env,user,incident,services);
  if (action === 'reopen') return reopen(env,user,incident,origin,services);
  const data = action === 'acknowledge' ? {} : await input(request);
  if (!data) return respond({error:'Send the incident update as a JSON object.'},400);
  if (action === 'notes') return addNote(env,user,incident,data,origin,services);
  return supervisorAction(env,user,incident,action,data,origin,services);
}

export async function escalateIncidents(env, services) {
  if (!await incidentTablesReady(env)) return;
  const deliveryReady = await escalationDeliveryReady(env);
  const {results:pending} = await env.DB.prepare('SELECT id FROM incidents WHERE '+ESCALATION_DUE+' ORDER BY created_at,id LIMIT 25').all();
  for (const {id} of pending) {
    const statement = update(env,id,'escalated_at=CURRENT_TIMESTAMP',[],ESCALATION_DUE);
    const enqueue = deliveryReady ? env.DB.prepare(
      'INSERT INTO incident_escalation_deliveries (incident_id) SELECT ? WHERE changes()=1'
    ).bind(id) : null;
    const queued = await change(env,id,null,statement,'escalation',
      'Critical incident still awaiting acknowledgement after 10 minutes.','escalated',enqueue);
    // A Worker can be deployed before the migration. Preserve the original alert
    // path until durable delivery becomes available.
    if (queued && !deliveryReady) {
      const {results:supervisors} = await env.DB.prepare(ACTIVE_SUPERVISORS).all();
      await deliverEscalation(env,services,id,supervisors);
    }
  }
  if (deliveryReady) await processEscalationDeliveries(env,services);
}

async function processEscalationDeliveries(env,services) {
  const eligible = 'incident_id IN (SELECT id FROM incidents WHERE '+ESCALATION_ACTIVE+')';
  const due = "status='pending' AND next_attempt_at<=CURRENT_TIMESTAMP";
  await env.DB.prepare("UPDATE incident_escalation_deliveries SET status='cancelled',lease_token=NULL"+
    " WHERE status='pending' AND (lease_token IS NULL OR next_attempt_at<=CURRENT_TIMESTAMP) AND NOT ("+eligible+')').run();
  const {results:deliveries} = await env.DB.prepare(
    'SELECT incident_id FROM incident_escalation_deliveries WHERE '+due+' ORDER BY next_attempt_at,incident_id LIMIT 25'
  ).all();
  if (!deliveries.length) return;
  const {results:supervisors} = await env.DB.prepare(ACTIVE_SUPERVISORS).all();
  for (const {incident_id:id} of deliveries) {
    const lease = crypto.randomUUID();
    const claimed = await env.DB.prepare(
      "UPDATE incident_escalation_deliveries SET lease_token=?,next_attempt_at=datetime('now','+10 minutes')"+
      ' WHERE incident_id=? AND '+due+' AND '+eligible+' RETURNING attempts'
    ).bind(lease,id).first();
    if (!claimed) continue;
    const {channel,count} = await deliverEscalation(env,services,id,supervisors);
    const delay = ESCALATION_RETRY_MINUTES[claimed.attempts];
    const status = count ? 'accepted' : delay ? 'pending' : 'failed';
    await env.DB.prepare(
      'UPDATE incident_escalation_deliveries SET status=?,attempts=attempts+1,last_attempt_at=CURRENT_TIMESTAMP,'+
      "next_attempt_at=datetime('now',?),channel=?,accepted_count=?,lease_token=NULL WHERE incident_id=? AND lease_token=?"
    ).bind(status,'+'+(delay||0)+' minutes',channel,count,id,lease).run();
  }
}

async function deliverEscalation(env,services,id,supervisors) {
  const subject = 'Critical incident escalated #'+id;
  const text = 'A critical incident is still awaiting acknowledgement. Sign in to TroopCloud to review it.';
  const pushed = await services.pushMany(env,supervisors.map(user=>user.id),subject,text,incidentLink(id),{incidentId:id,timeout:8000});
  if (pushed > 0) return {channel:'push',count:pushed};
  if (!services.emailReady(env)) return {channel:null,count:0};
  const emails = await Promise.allSettled(supervisors.map(user=>
    services.emailNow(env,user.id,subject,{incidentId:id,text},user.email,user.name,null,8000)));
  const sent = emails.filter(result=>result.status==='fulfilled'&&result.value===true).length;
  return {channel:sent ? 'email' : null,count:sent};
}
