const supervisorIncidentsPath = '/api/supervisor/incidents';
const activeIncidentStatuses = ['open','acknowledged','in_progress'];

function supervisorIncidentsButton() {
  return '<button class="action outline" type="button" data-supervisor-incidents>Incidents</button>';
}

function bindSupervisorIncidents(back, backLabel) {
  const button = root.querySelector('[data-supervisor-incidents]');
  if (!button) return;
  button.onclick = () => showSupervisorIncidents({},back,backLabel);
  api(supervisorIncidentsPath+'/counts').then(({open,critical}) => {
    if (button.isConnected) button.textContent = 'Incidents ('+Number(open)+' open'+
      (critical > 0 ? ' · '+Number(critical)+' critical' : '')+')';
  }).catch(() => {});
}

function eventIncidentLink() {
  return state.user?.role === 'supervisor' ? '<p class="event-incident-link" data-event-incidents hidden></p>' : '';
}

function bindEventIncidentLink(value, back, backLabel) {
  const eventId = incidentNumber(value);
  const line = root.querySelector('[data-event-incidents]');
  if (!line || !eventId) return;
  api(supervisorIncidentsPath+'/counts?eventId='+eventId).then(({open}) => {
    if (!line.isConnected || !(open > 0)) return;
    const link = document.createElement('a');
    link.href = '/?view=incidents&eventId='+eventId;
    link.textContent = Number(open)+' open incident'+(open === 1 ? '' : 's');
    link.onclick = event => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      showSupervisorIncidents({eventId},back,backLabel);
    };
    line.append(link);
    line.hidden = false;
  }).catch(() => {});
}

function incidentDuration(seconds) {
  if (!Number.isFinite(seconds)) return '—';
  const minutes = Math.max(0,Math.floor(seconds/60));
  if (!minutes) return '<1 min';
  if (minutes < 60) return minutes+' min';
  const hours = Math.floor(minutes/60);
  if (hours < 24) return hours+' h'+(minutes%60 ? ' '+minutes%60+' min' : '');
  return Math.floor(hours/24)+' d'+(hours%24 ? ' '+hours%24+' h' : '');
}

function supervisorIncidentCard(incident) {
  const id = incidentNumber(incident.id);
  const age = (Date.now()-incidentDate(incident.created_at).getTime())/1000;
  return '<article class="manage-event-card"><header><div><h3>'+incidentText(incident.title)+'</h3><p>'+
    esc(incidentCategories[incident.category] || 'Other')+' · '+(incidentPriorities[incident.priority]?.label || 'Unknown')+
    '</p></div>'+incidentStatusChip(incident.status)+'</header>'+
    incidentFacts([
      ['Event',incidentText(incident.event_title) || 'Not event related'],
      ['Location',incidentText(incident.location) || 'Not provided'],
      ['Reporter',incidentPersonName(incident.reporter) || 'Unknown'],
      ['Age',esc(incidentDuration(age))],
      ['Assignee',incidentPersonName(incident.assignee) || 'Unassigned']
    ])+
    '<div class="manage-event-actions"><button class="action outline" type="button" data-supervisor-incident-id="'+id+
    '" aria-label="Open incident #'+id+': '+incidentText(incident.title)+'">View incident</button></div></article>';
}

function showSupervisorIncidents(filters = {}, back = supervisor, backLabel = 'Back to Manage') {
  if (state.user?.role !== 'supervisor') return;
  const options = entries => entries.map(([value,label]) => '<option value="'+esc(value)+'">'+esc(label)+'</option>').join('');
  const filter = (name,label,choices) => '<label><span id="incident-filter-'+name+'">'+label+'</span><select name="'+name+
    '" aria-labelledby="incident-filter-'+name+'">'+options(choices)+'</select></label>';
  state.view = 'supervisor';
  const page = incidentPage('Incidents',
    '<section class="manage-block" aria-label="Incident summary"><div class="stats-grid incident-stats"></div></section>'+
    '<section class="manage-block form-section" aria-label="Incident queue"><form class="form-grid" id="incidentFilters">'+
    filter('status','Status',[['','Open incidents'],...Object.entries(incidentStatuses).map(([code,[label]])=>[code,label]),['all','All statuses']])+
    filter('priority','Priority',[['','All priorities'],...Object.entries(incidentPriorities).map(([code,{label}])=>[code,label])])+
    filter('eventId','Event',[['','All events']])+
    filter('category','Category',[['','All categories'],...Object.entries(incidentCategories)])+
    '</form><p class="muted incident-queue-status" role="status">Loading incidents…</p><div class="manage-event-grid incident-queue"></div>'+
    '<button type="button" class="action outline" id="moreIncidents" hidden>Load more incidents</button></section>',back,backLabel);
  page.classList.add('supervisor-incidents-page');
  const form = page.querySelector('#incidentFilters');
  const events = form.elements.eventId;
  const stats = page.querySelector('.incident-stats');
  const queue = page.querySelector('.incident-queue');
  const status = page.querySelector('.incident-queue-status');
  const more = page.querySelector('#moreIncidents');
  if (filters.eventId) events.add(new Option('Event #'+filters.eventId,filters.eventId));
  for (const [name,value] of Object.entries(filters)) {
    if (value && form.elements.namedItem(name)) form.elements[name].value = value;
  }
  let request = 0, nextOffset = null;
  async function load(reset) {
    const pending = ++request;
    const fields = Object.fromEntries(new FormData(form));
    const params = new URLSearchParams();
    if (fields.status === 'all') params.set('openOnly','false');
    else if (fields.status) params.set('status',fields.status);
    for (const name of ['priority','eventId','category']) {
      if (fields[name]) params.set(name,fields[name]);
    }
    if (!reset && nextOffset) params.set('offset',nextOffset);
    if (reset) {
      queue.replaceChildren();
      nextOffset = null;
    }
    more.hidden = true;
    status.textContent = 'Loading incidents…';
    status.hidden = false;
    try {
      const data = await api(supervisorIncidentsPath+'?'+params);
      if (pending !== request || !page.isConnected) return;
      const overview = data.overview;
      stats.innerHTML = [
        ['Open',overview.open],['Acknowledged',overview.acknowledged],['In progress',overview.inProgress],
        ['Resolved today',overview.resolvedToday],['Avg. to acknowledge',incidentDuration(overview.averageAcknowledgeSeconds)],
        ['Avg. to resolve',incidentDuration(overview.averageResolveSeconds)]
      ].map(([label,value])=>'<div><b>'+esc(value)+'</b><small>'+label+'</small></div>').join('');
      const selectedEvent = events.value;
      events.options.length = 1;
      for (const event of data.events || []) events.add(new Option(incidentPlainText(event.title),event.id));
      if (selectedEvent && ![...events.options].some(option=>option.value===selectedEvent)) {
        events.add(new Option('Event #'+selectedEvent,selectedEvent));
      }
      events.value = selectedEvent;
      queue.insertAdjacentHTML('beforeend',data.incidents.map(supervisorIncidentCard).join(''));
      nextOffset = data.nextOffset;
      status.textContent = 'No incidents match these filters.';
      status.hidden = Boolean(queue.childElementCount);
      more.textContent = 'Load more incidents';
      more.hidden = nextOffset === null;
    } catch (error) {
      if (pending !== request || !page.isConnected) return;
      status.textContent = error.message;
      more.textContent = 'Try again';
      more.hidden = false;
    }
  }
  form.onsubmit = event => event.preventDefault();
  form.onchange = () => load(true);
  more.onclick = () => load(nextOffset === null);
  queue.onclick = event => {
    const button = event.target.closest('[data-supervisor-incident-id]');
    if (!button) return;
    const selected = Object.fromEntries(new FormData(form));
    showSupervisorIncident(button.dataset.supervisorIncidentId,()=>showSupervisorIncidents(selected,back,backLabel));
  };
  return load(true);
}

function supervisorIncidentContacts(incident, id) {
  const reporter = incident.reporter;
  const phone = rosterCallNumber(reporter?.mobile);
  const event = incidentPlainText(incident.event_title) || 'a non-event report';
  const message = "Hi "+(incidentPlainText(reporter?.name) || 'there')+", about the incident '"+incidentPlainText(incident.title)+
    "' (TroopCloud #"+id+") at "+event+": ";
  const actions = phone ? '<div class="form-actions"><a class="action outline" href="tel:+'+phone+'">Call</a>'+
    '<a class="action outline" href="https://wa.me/'+phone+'?text='+encodeURIComponent(message)+
    '" target="_blank" rel="noopener">WhatsApp</a></div>' : '';
  return '<section class="form-section"><h2>Reporter</h2><p>'+(incidentPersonName(reporter) || 'Unknown')+'</p>'+actions+
    '<h3>Assigned supervisor</h3><p>'+(incidentPersonName(incident.assignee) || 'Unassigned')+'</p></section>';
}

function supervisorIncidentActions(incident) {
  const active = activeIncidentStatuses.includes(incident.status);
  const action = (name,label) => '<button type="button" class="action outline" data-incident-action="'+name+'">'+label+'</button>';
  return '<section class="form-section"><h2>Actions</h2><div class="form-actions">'+
    (incident.status === 'open' ? action('acknowledge','Acknowledge') : '')+
    (active && Number(incident.assigned_to) !== Number(state.user.id) ? action('assign-self','Assign to me') : '')+
    (active ? action('assign','Assign supervisor') : '')+
    (active && incident.status !== 'in_progress' ? action('start','Start work') : '')+
    (active ? action('priority','Change priority') : '')+action('notes','Add a note')+
    (active ? action('resolve','Resolve')+action('cancel','Cancel incident') : '')+
    (incidentCanReopen(incident) ? action('reopen','Reopen') : '')+
    '</div></section><div id="incidentResolution"></div>';
}

async function showSupervisorIncident(value, back = showSupervisorIncidents, backLabel = 'Back to Incidents') {
  const id = incidentNumber(value);
  if (!id || state.user?.role !== 'supervisor') return;
  const page = incidentPage('Incident #'+id,'<div id="incidentDetail"><p class="muted" role="status">Loading incident…</p></div>',back,backLabel);
  const content = page.querySelector('#incidentDetail');
  try {
    const {incident} = await api('/api/incidents/'+id);
    if (!page.isConnected) return;
    content.innerHTML = incidentDetailsSection(incident,id)+supervisorIncidentContacts(incident,id)+
      supervisorIncidentActions(incident)+incidentTimelineSection(incident);
    bindSupervisorIncidentActions(page,incident,id,()=>showSupervisorIncident(id,back,backLabel));
  } catch (error) {
    if (!page.isConnected) return;
    content.querySelector('[role="status"]').textContent = error.message;
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'action outline';
    retry.textContent = 'Try again';
    retry.onclick = () => showSupervisorIncident(id,back,backLabel);
    content.append(retry);
  }
}

function bindSupervisorIncidentActions(page, incident, id, refresh) {
  const path = supervisorIncidentsPath+'/'+id;
  let busy = false;
  const confirm = (title,message,options = {}) => tcConfirm(message,{title,confirmLabel:title,...options});
  const prompt = (title,message,inputLabel,maxLength,options = {}) =>
    tcPrompt(message,{title,inputLabel,maxLength,confirmLabel:title,...options});
  const post = async (action,body = {},staffRoute = false) => {
    if (!page.isConnected) return;
    await api((staffRoute ? '/api/incidents/'+id : path)+'/'+action,'POST',body);
    if (page.isConnected) await refresh();
  };
  async function run(action) {
    if (busy) return;
    busy = true;
    try { await action(); }
    catch (error) {
      if (page.isConnected) {
        if (error.status === 409) await refresh();
        notice(error.message);
      }
    } finally { busy = false; }
  }
  const withReason = async (title,message,maxLength,danger) => {
    const result = await prompt(title,message,'Reason',maxLength,{danger});
    if (result !== null && !result.trim()) notice('Enter a reason to continue.');
    return result?.trim();
  };
  const actions = {
    acknowledge:async () => {
      if (await confirm('Acknowledge','Acknowledge this incident and notify the reporter?')) await post('acknowledge');
    },
    'assign-self':async () => {
      if (await confirm('Assign to me','Assign this incident to yourself?')) await post('assign',{assignedTo:'me'});
    },
    assign:async () => {
      const {supervisors} = await api(path+'/options');
      if (!page.isConnected) return;
      const choices = supervisors.filter(person=>Number(person.id)!==Number(incident.assigned_to)).map(person=>({
        value:person.id,label:incidentPlainText(person.name)+' '+incidentPlainText(person.surname)
      }));
      if (!choices.length) {notice('No other active supervisors are available.');return;}
      const assignedTo = await prompt('Assign supervisor','Choose an active supervisor.','Supervisor',0,{choices,value:choices[0].value});
      if (assignedTo) await post('assign',{assignedTo:Number(assignedTo)});
    },
    start:async () => {
      if (await confirm('Start work','Mark this incident as In progress?')) await post('status',{status:'in_progress'});
    },
    priority:async () => {
      const choices = Object.entries(incidentPriorities).map(([value,{label}])=>({value,label}));
      const priority = await prompt('Change priority','Choose the new priority.','Priority',0,{choices,value:incident.priority});
      if (!priority || priority === incident.priority) return;
      const reason = await withReason('Save priority','Explain why the priority is changing.',1900);
      if (reason) await post('priority',{priority,reason});
    },
    notes:async () => {
      const result = await prompt('Add a note','Enter an update for the incident timeline.','Note',2000);
      if (result?.trim()) await post('notes',{body:result.trim()},true);
      else if (result !== null) notice('Write a note before submitting.');
    },
    resolve:async () => {
      const {crew} = await api(path+'/options');
      if (page.isConnected) showIncidentResolutionForm(page,crew,body=>run(async () => {
        if (await confirm('Resolve incident','Mark this incident resolved and notify the reporter?')) await post('resolve',body);
      }));
    },
    cancel:async () => {
      const reason = await withReason('Cancel incident','Explain why this was raised in error or is a duplicate.',1900,true);
      if (reason) await post('status',{status:'cancelled',reason});
    },
    reopen:async () => {
      if (await confirm('Reopen','Return this incident to Open and notify the reporter?')) await post('reopen',{},true);
    }
  };
  page.querySelectorAll('[data-incident-action]').forEach(button => {
    button.onclick = () => run(actions[button.dataset.incidentAction]);
  });
}

function showIncidentResolutionForm(page, crew, submit) {
  const container = page.querySelector('#incidentResolution');
  if (container.firstElementChild) {
    container.querySelector('textarea').focus();
    return;
  }
  container.innerHTML = '<form class="form-section" aria-labelledby="incidentResolutionTitle">'+
    '<h2 id="incidentResolutionTitle">Resolve incident</h2><div class="form-grid">'+
    '<label class="full">Resolution note<textarea name="resolution" maxlength="2000" required></textarea></label>'+
    '<label class="full"><span id="incident-fixed-by-label">Fixed by</span><select name="fixedBy" aria-labelledby="incident-fixed-by-label" required>'+
    '<option value="">Choose a crew member</option>'+crew.map(person=>'<option value="'+incidentNumber(person.id)+'">'+incidentPersonName(person)+'</option>').join('')+
    '<option value="outside">Outside help</option></select></label>'+
    '<label class="full" id="incidentOutsideHelp" hidden>Outside help name<input type="text" name="fixedByText" maxlength="120"></label></div>'+
    '<div class="form-actions"><button class="action" type="submit">Resolve incident</button>'+
    '<button class="action outline" type="button" id="closeIncidentResolution">Cancel</button></div></form>';
  const form = container.querySelector('form');
  const {fixedBy,fixedByText,resolution} = form.elements;
  fixedBy.onchange = () => {
    fixedByText.required = fixedBy.value === 'outside';
    fixedByText.closest('label').hidden = !fixedByText.required;
  };
  form.querySelector('#closeIncidentResolution').onclick = () => {
    container.replaceChildren();
    page.querySelector('[data-incident-action="resolve"]')?.focus();
  };
  resolution.focus();
  form.onsubmit = event => {
    event.preventDefault();
    const note = resolution.value.trim();
    const name = fixedByText.value.trim();
    if (!note || (fixedBy.value === 'outside' && !name)) {
      notice(!note ? 'Enter a resolution note.' : 'Enter the name of the person who fixed this.');
      return;
    }
    submit({resolution:note,...(fixedBy.value === 'outside' ? {fixedByText:name} : {fixedByUserId:Number(fixedBy.value)})});
  };
}
