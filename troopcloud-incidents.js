const incidentCategories = {
  card_payments: 'Card payments',
  printer_tickets: 'Printer & tickets',
  scanner_access: 'Scanner & access',
  network: 'Network / Wi-Fi',
  ticketing_pos: 'Ticketing / POS',
  cash_float: 'Cash & float',
  recorded_mistake: 'Recorded mistake',
  customer: 'Customer issue',
  safety: 'Safety & security',
  equipment: 'Equipment',
  other: 'Other'
};

const incidentPriorities = {
  critical: {label:'Critical', choice:'Critical – work has stopped or there is a safety risk'},
  high: {label:'High', choice:'High – work is slowed, a workaround is in place'},
  not_affecting: {label:'Not affecting work', choice:'Not affecting work'},
  can_wait: {label:'Can wait', choice:'Can wait until after the event'}
};

const incidentStatuses = {
  open: ['Open','is-pending'],
  acknowledged: ['Acknowledged','is-pending'],
  in_progress: ['In progress','is-pending'],
  resolved: ['Resolved',''],
  cancelled: ['Cancelled','is-cancelled']
};

function incidentNumber(value) {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function openIncidentLink() {
  const url = new URL(location.href);
  const view = url.searchParams.get('view');
  const id = incidentNumber(url.searchParams.get('incidentId'));
  const dashboard = view === 'incidents' && state.user?.role === 'supervisor';
  if (!dashboard && (view !== 'incident' || !id)) return false;
  const eventId = incidentNumber(url.searchParams.get('eventId'));
  url.searchParams.delete('view');
  url.searchParams.delete('incidentId');
  if (dashboard) url.searchParams.delete('eventId');
  history.replaceState(history.state,'',url);
  if (dashboard) showSupervisorIncidents({eventId},home,'Back to events');
  else openIncidentForRole(id);
  return true;
}

function openIncidentForRole(id, back, backLabel) {
  if (state.user?.role === 'supervisor') return showSupervisorIncident(id,back,backLabel);
  return showIncident(id,back,backLabel);
}

function reportIssueButton(eventId = '', eventTitle = '') {
  return '<button type="button" class="action outline" data-report-issue="'+(incidentNumber(eventId) ?? '')+
    '" data-report-event-title="'+esc(eventTitle)+'">Report an issue</button>';
}

function bindReportIssue(back, backLabel) {
  root.querySelectorAll('[data-report-issue]').forEach(button => {
    button.onclick = async () => {
      if (document.fullscreenElement?.contains(button)) await document.exitFullscreen().catch(() => {});
      if (button.isConnected) reportIncident(incidentNumber(button.dataset.reportIssue), button.dataset.reportEventTitle, back, backLabel);
    };
  });
}

function incidentPage(heading, content, back, backLabel) {
  shell('<button type="button" class="back" id="incidentBack">← '+esc(backLabel)+'</button>'+
    '<section class="form-page incident-page"><div class="form-head"><h1 tabindex="-1">'+heading+'</h1></div>'+content+'</section>');
  root.querySelector('#incidentBack').onclick = back;
  const page = root.querySelector('.incident-page');
  page.querySelector('h1').focus({preventScroll:true});
  return page;
}

function setIncidentBusy(button, busy, label) {
  button.disabled = busy;
  button.classList.toggle('is-loading',busy);
  button.setAttribute('aria-busy',String(busy));
  button.textContent = label;
  if (busy) button.insertAdjacentHTML('beforeend','<span class="tc-button-spinner" aria-hidden="true"></span>');
}

function reportIncident(eventId, eventTitle, back, backLabel) {
  const user = state.user;
  const categories = Object.entries(incidentCategories).map(([value,label]) =>
    '<option value="'+value+'">'+esc(label)+'</option>').join('');
  const priorities = Object.entries(incidentPriorities).map(([value,{choice}]) =>
    '<label><input type="radio" name="priority" required value="'+value+'"><span>'+esc(choice)+'</span></label>').join('');
  const page = incidentPage('Report an issue',
    '<form class="form-section" id="incidentReport"><div class="form-grid">'+
    '<label class="full"><span id="incidentCategoryLabel">Category</span>'+
    '<select name="category" aria-labelledby="incidentCategoryLabel" required><option value="">Choose a category</option>'+categories+'</select></label>'+
    '<div class="policy full" role="status" id="incidentSafety" hidden>If anyone is in danger, call 10111 (police) or 10177 (ambulance), or 112 from a mobile, first.</div>'+
    '<fieldset class="incident-priority full"><legend>Priority</legend>'+priorities+'</fieldset>'+
    '<label class="full">Short title<input type="text" name="title" required minlength="3" maxlength="120"></label>'+
    '<label class="full">What happened<textarea name="description" required maxlength="2000"></textarea></label>'+
    '<label class="full">Location<input type="text" name="location" required maxlength="120"></label>'+
    '<label class="full">Photo (optional)<input type="file" name="photo" accept="image/jpeg,image/png,image/webp">'+
    '<small class="field-help">JPG, PNG or WebP, up to 5 MB.</small></label>'+
    '<label class="full"><span id="incidentEventLabel">Event</span>'+
    '<select name="eventId" aria-labelledby="incidentEventLabel"><option value="">Not event related</option></select></label>'+
    '<p class="muted full" id="incidentEventError" role="status" hidden></p></div>'+
    '<div class="form-actions"><button class="action" type="submit">Submit report</button></div></form>',back,backLabel);
  const form = page.querySelector('form');
  const {category, eventId:events, photo} = form.elements;
  const safety = page.querySelector('#incidentSafety');
  const eventError = page.querySelector('#incidentEventError');
  const submit = form.querySelector('[type="submit"]');

  category.onchange = () => { safety.hidden = category.value !== 'safety'; };
  if (eventId) events.add(new Option(eventTitle || 'Event #'+eventId,eventId,true,true));
  api('/api/my-shifts').then(({shifts}) => {
    if (!page.isConnected) return;
    const names = new Map();
    for (const shift of shifts || []) {
      const id = incidentNumber(shift.event_id);
      if (id && shift.assignment_status === 'confirmed' && !Number(shift.is_supervisor)) {
        names.set(id,shift.title);
      }
    }
    const selected = events.value;
    if (eventId && !names.has(eventId)) names.set(eventId,eventTitle || 'Event #'+eventId);
    events.options.length = 1;
    for (const [id,title] of names) events.add(new Option(title,id));
    events.value = selected;
  }).catch(() => {
    if (!page.isConnected) return;
    eventError.textContent = 'Other confirmed events are temporarily unavailable.';
    eventError.hidden = false;
  });

  photo.onchange = () => photo.setCustomValidity('');
  form.onsubmit = async event => {
    event.preventDefault();
    if (submit.disabled) return;
    const fields = new FormData(form);
    const file = photo.files[0];
    const description = fields.get('description').trim();
    const location = fields.get('location').trim();
    if (!description || !location) {
      notice('Describe what happened and enter a location.');
      return;
    }
    if (file && (file.size > 5 * 1024 * 1024 || !photo.accept.split(',').includes(file.type))) {
      photo.setCustomValidity('Use a JPG, PNG or WebP photo up to 5 MB.');
      photo.reportValidity();
      return;
    }
    setIncidentBusy(submit,true,'Submitting report…');
    try {
      const result = await api('/api/incidents','POST',{
        category:fields.get('category'),
        priority:fields.get('priority'),
        title:fields.get('title').trim(),
        description,
        location,
        eventId:incidentNumber(fields.get('eventId'))
      });
      if (state.user !== user) return;
      let pendingPhoto = null;
      if (file) {
        try { await uploadIncidentPhoto(result.id,file); }
        catch { pendingPhoto = file; }
      }
      if (page.isConnected) showIncidentReceipt(result.id,pendingPhoto,back,backLabel);
    } catch (error) {
      if (page.isConnected) notice(error.message);
    } finally {
      setIncidentBusy(submit,false,'Submit report');
    }
  };
}

function uploadIncidentPhoto(id, file) {
  const form = new FormData();
  form.set('photo',file);
  return api('/api/incidents/'+id+'/photo','POST',form);
}

function showIncidentReceipt(id, pendingPhoto, back, backLabel) {
  const page = incidentPage('Incident #'+incidentNumber(id)+' reported',
    '<section class="form-section"><p>Your report has been submitted. You can follow its progress under My incidents.</p>'+
    (pendingPhoto ? '<p class="muted" id="incidentPhotoStatus" role="status">The photo could not be attached.</p>' : '')+
    '<div class="form-actions"><button class="action" type="button" id="openReportedIncident">View incident</button>'+
    (pendingPhoto ? '<button class="action outline" type="button" id="retryIncidentPhoto">Retry photo upload</button>' : '')+
    '</div></section>',back,backLabel);
  page.querySelector('#openReportedIncident').onclick = () => showIncident(id);
  if (!pendingPhoto) return;
  const retry = page.querySelector('#retryIncidentPhoto');
  const status = page.querySelector('#incidentPhotoStatus');
  retry.onclick = async () => {
    setIncidentBusy(retry,true,'Uploading photo…');
    try {
      await uploadIncidentPhoto(id,pendingPhoto);
      status.textContent = 'Photo attached.';
      retry.remove();
    } catch (error) {
      status.textContent = error.message;
      setIncidentBusy(retry,false,'Retry photo upload');
    }
  };
}

// The incident API returns HTML-escaped text. Decode one layer and escape it
// for the exact context so stored plain text and pre-escaped values display safely.
function incidentText(value) {
  return esc(incidentPlainText(value));
}

function incidentPlainText(value) {
  const entities = {'&amp;':'&','&lt;':'<','&gt;':'>','&quot;':'"','&#39;':"'"};
  return String(value ?? '').replace(/&(?:amp|lt|gt|quot|#39);/g, part => entities[part]);
}

function incidentDate(value) {
  const time = String(value || '').replace(' ','T');
  return new Date(/(?:Z|[+-]\d\d:\d\d)$/.test(time) ? time : time+'Z');
}

function incidentTime(value) {
  const date = incidentDate(value);
  if (Number.isNaN(date.getTime())) return '';
  const text = date.toLocaleString('en-ZA',{dateStyle:'medium',timeStyle:'short',timeZone:'Africa/Johannesburg'});
  return '<time datetime="'+date.toISOString()+'">'+esc(text)+'</time>';
}

function incidentStatusChip(status) {
  const [label,tone] = incidentStatuses[status] || ['Unknown',''];
  return '<span class="tc-status-chip '+tone+'">'+label+'</span>';
}

function myIncidentsSection() {
  return '<section class="form-section" id="myIncidents"><h2>My incidents</h2>'+
    '<ul class="incident-list"></ul><p class="muted" role="status">Loading incidents…</p>'+
    '<button type="button" class="action outline" hidden>Load older incidents</button></section>';
}

function mountMyIncidents() {
  const section = root.querySelector('#myIncidents');
  const list = section.querySelector('ul');
  const status = section.querySelector('[role="status"]');
  const more = section.querySelector('button');
  let before = null;
  async function loadIncidents() {
    more.disabled = true;
    status.textContent = 'Loading incidents…';
    status.hidden = false;
    try {
      const result = await api('/api/incidents/mine'+(before ? '?before='+before : ''));
      if (!section.isConnected) return;
      for (const incident of result.incidents || []) {
        const id = incidentNumber(incident.id);
        if (!id) continue;
        list.insertAdjacentHTML('beforeend','<li><button type="button" class="notification-item" data-incident-id="'+id+'">'+
          '<span class="notification-copy"><b>'+incidentText(incident.title)+'</b><small>'+
          (incidentPriorities[incident.priority]?.label || 'Unknown priority')+' · '+incidentTime(incident.created_at)+'</small></span>'+
          incidentStatusChip(incident.status)+'</button></li>');
      }
      before = incidentNumber(result.nextBefore);
      status.textContent = 'You have no incidents yet.';
      status.hidden = Boolean(list.childElementCount);
      more.textContent = 'Load older incidents';
      more.hidden = !before;
    } catch (error) {
      if (!section.isConnected) return;
      status.textContent = error.message;
      more.textContent = 'Try again';
      more.hidden = false;
    } finally {
      more.disabled = false;
    }
  }
  more.onclick = loadIncidents;
  list.onclick = event => {
    const button = event.target.closest('[data-incident-id]');
    if (button) showIncident(button.dataset.incidentId);
  };
  loadIncidents();
}

function incidentPersonName(person) {
  return [person?.name,person?.surname].filter(Boolean).map(incidentText).join(' ');
}

function incidentContactMessage(incident, id, person) {
  const event = incidentPlainText(incident.event_title) || 'a non-event report';
  return "Hi "+(incidentPlainText(person?.name) || 'there')+", about the incident '"+incidentPlainText(incident.title)+
    "' (TroopCloud #"+id+") at "+event+": ";
}

function incidentCanReopen(incident) {
  const elapsed = Date.now()-incidentDate(incident.resolved_at).getTime();
  return incident.status === 'resolved' && elapsed >= 0 && elapsed <= 48*60*60*1000;
}

function incidentFacts(fields) {
  return '<dl class="incident-details">'+fields.filter(([,text]) => text)
    .map(([label,text]) => '<div><dt>'+label+'</dt><dd>'+text+'</dd></div>').join('')+'</dl>';
}

function incidentDetailsSection(incident, id) {
  const delivery = incident.escalationDelivery;
  const deliveryStatus = delivery?.status === 'accepted'
    ? 'Accepted by '+(delivery.channel === 'email' ? 'email' : 'push')+' provider'
    : {pending:'Pending delivery',failed:'No provider accepted the alert',cancelled:'Stopped after status changed',
      unverified:'Delivery unverified'}[delivery?.status];
  const details = incidentFacts([
    ['Category',esc(incidentCategories[incident.category] || 'Other')],
    ['Priority',incidentPriorities[incident.priority]?.label || 'Unknown'],
    ['Event',incidentText(incident.event_title) || 'Not event related'],
    ['Reported',incidentTime(incident.created_at)],
    ['Location',incidentText(incident.location)],
    ['What happened',incidentText(incident.description)],
    ['Acknowledged',incidentTime(incident.acknowledged_at)],
    ['Resolved',incidentTime(incident.resolved_at)],
    ['Resolution',incidentText(incident.resolution)],
    ['Fixed by',incidentPersonName(incident.fixedBy) || incidentText(incident.fixed_by_text)],
    ['Escalation delivery',deliveryStatus],
    ['Delivery attempts',delivery?.attempts ? esc(delivery.attempts) : ''],
    ['Next retry',delivery?.status === 'pending' && delivery.attempts ? incidentTime(delivery.next_attempt_at) : '']
  ]);
  return '<section class="form-section"><h2>'+incidentText(incident.title)+'</h2>'+incidentStatusChip(incident.status)+details+
    (incident.hasPhoto ? '<img class="incident-photo" src="/api/incidents/'+id+'/photo" alt="Photo attached to incident #'+id+'">' : '')+
    '</section>';
}

function incidentTimelineSection(incident) {
  const timeline = (incident.timeline || []).map(update =>
    '<li><p class="incident-text">'+incidentText(update.body)+'</p><small class="muted">'+
    (incidentPersonName(update.author) || (update.kind === 'escalation' ? 'TroopCloud' : 'Former account'))+
    ' · '+incidentTime(update.created_at)+'</small></li>').join('');
  return '<section class="form-section"><h2>Timeline</h2><ol class="incident-timeline">'+timeline+'</ol></section>';
}

async function showIncident(value, back = profileDashboard, backLabel = 'Back to profile') {
  const id = incidentNumber(value);
  if (!id) return;
  const path = '/api/incidents/'+id;
  const page = incidentPage('Incident #'+id,'<p class="muted" id="incidentDetail" role="status">Loading incident…</p>',back,backLabel);
  const content = page.querySelector('#incidentDetail');
  try {
    const {incident} = await api(path);
    if (!page.isConnected) return;
    const assignee = incident.assignee;
    const assignedName = incidentPersonName(assignee);
    const phone = supervisorPhone(assignee?.mobile);
    const whatsapp = whatsappButton(assignee?.mobile,incidentContactMessage(incident,id,assignee),'');
    const contact = phone ? '<div class="form-actions"><a href="tel:+'+phone+'">Call</a>'+whatsapp+'</div>' : '';
    const reporter = incidentNumber(incident.reported_by) === incidentNumber(state.user?.id);
    content.outerHTML =
      incidentDetailsSection(incident,id)+
      '<section class="form-section"><h2>Assigned supervisor</h2><p>'+(assignedName || 'Waiting for assignment')+'</p>'+contact+'</section>'+
      incidentTimelineSection(incident)+
      (reporter ? '<form class="form-section" id="incidentNote"><label>Note<textarea name="note" required maxlength="2000"></textarea></label>'+
        '<div class="form-actions"><button class="action" type="submit">Add a note</button>'+
        (incidentCanReopen(incident) ? '<button class="action outline" id="reopenIncident" type="button">Reopen</button>' : '')+'</div></form>' : '');
    if (!reporter) return;
    const form = page.querySelector('#incidentNote');
    const note = form.elements.note;
    const submit = form.querySelector('[type="submit"]');
    const reopen = page.querySelector('#reopenIncident');
    async function updateIncident(action, body, button, busyLabel, doneLabel) {
      if (submit.disabled || reopen?.disabled) return;
      setIncidentBusy(button,true,busyLabel);
      try {
        await api(path+'/'+action,'POST',body);
        if (page.isConnected) await showIncident(id,back,backLabel);
      } catch (error) {
        if (page.isConnected) notice(error.message);
      } finally {
        setIncidentBusy(button,false,doneLabel);
      }
    }
    form.onsubmit = event => {
      event.preventDefault();
      const body = note.value.trim();
      if (body) updateIncident('notes',{body},submit,'Adding note…','Add a note');
      else notice('Write a note before submitting.');
    };
    if (reopen) reopen.onclick = () => updateIncident('reopen',{},reopen,'Reopening…','Reopen');
  } catch (error) {
    if (!page.isConnected) return;
    content.textContent = error.message;
    content.insertAdjacentHTML('afterend','<button type="button" class="action outline" id="retryIncident">Try again</button>');
    page.querySelector('#retryIncident').onclick = () => showIncident(id,back,backLabel);
  }
}
