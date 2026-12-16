/* Event experience upgrade: location, brief, imagery, filtering and profile controls. */
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function eventArt(event){
  const id=Number(event.id);
  if(event.hasImage&&Number.isSafeInteger(id)&&id>0){
    return '<img class="event-art" src="/api/events/'+id+'/image" alt="" loading="lazy" decoding="async">';
  }
  return '<span class="event-art event-art-default" aria-hidden="true">✦</span>';
}

function eventCardHeading(event,metadata){
  return '<div class="event-card-heading">'+eventArt(event)+'<div class="event-card-copy">'+metadata+'</div></div>';
}
const supervisorPhone=value=>{const digits=String(value||'').replace(/\D/g,'');return digits.startsWith('0')?'27'+digits.slice(1):digits.startsWith('27')?digits:''};
function eventCard(e){const date=new Date(e.startsAt),roles=e.roles.map(r=>{
  const assignmentStatus=e.myStatus&&!e.canRejoin?e.myStatus:null;
  const needsTier=!assignmentStatus&&state.user.role==='staff'&&Number(state.user.tier)<Number(r.tier);
  const reason=assignmentStatus?shiftStatusLabel(assignmentStatus,'Request unavailable'):r.assigned>=r.capacity?'Role full':'';
  const action=needsTier?
    '<button type="button" class="action outline" data-role-tier-info="'+Number(r.tier)+'">Needs Tier '+Number(r.tier)+'</button>':
    '<button class="action" '+(assignmentStatus?'data-assignment-status="'+esc(assignmentStatus)+'" ':'')+(reason?'disabled ':'')+'aria-label="'+esc(reason||'Request '+r.title)+'" title="'+esc(reason||'Request this role')+'" data-join="'+r.id+'" data-event="'+e.id+'">'+esc(reason||'Request')+'</button>';
  const details='<strong>'+esc(r.title)+' · '+esc(tierLabel(r.tier))+'</strong><small>'+
    Math.max(0,r.capacity-r.assigned)+' of '+r.capacity+' places open</small>';
  return '<div class="role"><span>'+details+(needsTier?action:'')+'</span>'+(needsTier?'':action)+'</div>';
}).join(''),peerChat='<button class="peer-chat" data-group="'+e.id+'" aria-label="Chat with peers for '+esc(e.title)+'"><span class="peer-chat-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11.5a7.5 7.5 0 0 1-9.8 7.1L5 20l1.5-4.1A7.5 7.5 0 1 1 20 11.5Z"/><path d="M9 11.5h.01M12 11.5h.01M15 11.5h.01"/></svg></span><span><b>Chat with peers</b><small>Event crew group</small></span><i>›</i></button>';return '<article class="event event-upcoming"><button class="event-summary event-card-heading" data-event-details="'+e.id+'">'+eventArt(e)+'<span class="event-summary-copy"><b class="event-card-title">'+esc(e.title)+'</b><small>'+date.toLocaleString('en-ZA',{weekday:'short',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})+'</small><small>⌖ '+esc(e.city||e.venue)+'</small></span><i>›</i></button><div class="roles">'+roles+'</div>'+(e.myStatus==='confirmed'?peerChat:'')+'</article>'}
function bindEventCardActions(scope){
  scope.querySelectorAll('[data-join]').forEach(button=>button.onclick=()=>join(button.dataset.event,button.dataset.join));
  scope.querySelectorAll('[data-role-tier-info]').forEach(button=>button.onclick=()=>{
    const tier=Number(button.dataset.roleTierInfo),info=TIER_INFO[tier];
    if(info)tcInfo(tierLabel(tier),info.description);
  });
  scope.querySelectorAll('[data-group]').forEach(button=>button.onclick=()=>eventChat(button.dataset.group));
  scope.querySelectorAll('[data-event-details]').forEach(button=>button.onclick=()=>eventDetails(button.dataset.eventDetails));
  enhanceEvents(scope);
  polishEventRequestReasons(scope);
}
function renderUpcomingOnly(){state.view='home';const cities=[...new Set(state.events.map(e=>e.city).filter(Boolean))].sort(),saved=sessionStorage.getItem('tc-event-city')||'',select='<label class="event-filter">Browse by location<select id="eventCity"><option value="">All locations</option>'+cities.map(c=>'<option '+(c===saved?'selected':'')+'>'+esc(c)+'</option>').join('')+'</select></label>',cards=state.events.filter(e=>!saved||e.city===saved).map(eventCard).join('')||'<p class="muted">No upcoming events match this location.</p>',admin=state.user.role==='supervisor'?'<div class="event-admin"><button class="action" id="createEvent">Create event</button><button class="action outline" id="operationsHub">Operations centre</button>'+supervisorIncidentsButton()+'<button class="action outline" id="supervisorAccounts">Supervisor accounts</button></div>':'';shell('<section class="section"><div class="profile-strip'+(state.user.role==='staff'?' has-incident-report':'')+'"><div><b>My TroopCloud</b><span>Shifts, tier and performance in one place.</span></div><button class="action outline" id="availability">Availability</button><button class="action outline" id="openProfile">View profile</button>'+(state.user.role==='staff'?reportIssueButton():'')+'</div><div class="event-admin">'+admin+'</div><div class="upcoming-heading"><div><span class="eyebrow">STAFFING BOARD</span><h2>Upcoming Events</h2></div>'+select+'</div><div class="event-list">'+cards+'</div></section>');document.querySelector('#openProfile').onclick=profileDashboard;document.querySelector('#availability').onclick=availabilityManagerView;bindReportIssue(home,'Back to events');bindSupervisorIncidents(home,'Back to events');document.querySelector('#eventCity').onchange=e=>{sessionStorage.setItem('tc-event-city',e.target.value);home()};if(document.querySelector('#createEvent'))document.querySelector('#createEvent').onclick=createEventForm;if(document.querySelector('#operationsHub'))document.querySelector('#operationsHub').onclick=operationsCentre;if(document.querySelector('#supervisorAccounts'))document.querySelector('#supervisorAccounts').onclick=supervisorAccounts;bindEventCardActions(document.querySelector('.event-list'))}
function mapForEvent(event){
  const location=String(event.map_location||'').trim(),base='https://www.google.com/maps?q=';
  const scheme=/^[a-z][a-z0-9+.-]*:/i.test(location);
  const hasLink=scheme||/^(?:\/\/|(?:[a-z0-9-]+\.)+[a-z]{2,}(?:[/?#]|$))/i.test(location);
  if(hasLink){
    try{
      const href=new URL(location.startsWith('//')?'https:'+location:scheme?location:'https://'+location);
      if(['http:','https:'].includes(href.protocol)&&!href.username&&!href.password)return {directions:href.href};
    }catch{}
    return {directions:base+encodeURIComponent(event.venue||'')};
  }
  const directions=base+encodeURIComponent(location||event.venue||'');
  return {directions,embed:directions+'&output=embed'};
}

async function eventDetails(id){try{const d=await api('/api/events/'+id),e=d.event,date=new Date(e.starts_at),map=mapForEvent(e),roles=e.roles.map(r=>'<div class="detail-role"><span><b>'+esc(r.title)+'</b><small>Tier '+r.tier+' · '+Math.max(0,r.capacity-r.assigned)+' places available</small></span></div>').join(''),confirmedCrew=e.assignment?.status==='confirmed',confirmed=confirmedCrew||state.user.role==='supervisor',supervisorMobile=supervisorPhone(e.supervisor_mobile),supervisorWhatsApp=whatsappButton(e.supervisor_mobile,eventContactMessage(e.supervisor_name,e.title,e.starts_at),''),supervisor=confirmedCrew&&e.supervisor_name?'<section class="event-detail-block"><span>♟</span><div><small>EVENT SUPERVISOR</small><b>'+esc(e.supervisor_name+' '+(e.supervisor_surname||''))+'</b>'+(supervisorMobile?'<p><a href="tel:+'+supervisorMobile+'">Call supervisor</a>'+(supervisorWhatsApp?' · '+supervisorWhatsApp:'')+'</p>':'')+'</div></section>':'',call=e.call_time?'<section class="event-detail-block"><span>◷</span><div><small>STAFF CALL TIME</small><b>'+new Date(e.call_time).toLocaleString('en-ZA',{weekday:'long',day:'numeric',month:'long',hour:'2-digit',minute:'2-digit'})+'</b></div></section>':'',actions=state.user.role==='supervisor'?'<div class="event-detail-actions"><button class="action" id="openRoster">Roster &amp; requests</button><button class="action outline" id="openCrewContacts">Crew contacts</button><button class="action outline" id="openCrewChat">Crew chat</button><button class="action outline" id="sendReminder">Send crew reminder</button><button class="action outline" id="setCheckinLocation">'+(e.checkin_required?'Update':'Set')+' check-in location</button><button class="action outline" id="editEventInfo">Edit event</button><button class="action outline" id="editEventRoles">Edit roles</button></div>':confirmedCrew?'<div class="event-detail-actions">'+reportIssueButton(e.id,e.title)+'</div>':'';shell('<button class="back" id="back">← Back to Upcoming Events</button><article class="event-detail"><div class="event-detail-hero">'+eventArt({id:e.id,hasImage:e.hasImage})+'<div><span class="eyebrow">'+esc(e.city||'EVENT')+'</span><h2>'+esc(e.title)+'</h2><p>'+date.toLocaleString('en-ZA',{weekday:'long',day:'numeric',month:'long',hour:'2-digit',minute:'2-digit'})+'</p></div></div>'+(confirmed?call:'<section class="event-detail-block"><span>◷</span><div><small>STAFF CALL TIME</small><b>Shared once your shift is confirmed</b></div></section>')+supervisor+eventIncidentLink()+'<section class="event-detail-block"><span aria-hidden="true">⚑</span><div><small>ENDS</small><b>'+new Date(e.ends_at).toLocaleString('en-ZA',{weekday:'long',day:'numeric',month:'long',hour:'2-digit',minute:'2-digit'})+'</b></div></section><section class="event-detail-block"><span>⌖</span><div><small>LOCATION</small><b>'+esc(e.venue)+'</b><p>'+esc(e.city||'Location details provided by your supervisor')+'</p></div></section>'+(map.embed?'<iframe class="event-map" title="Map to '+esc(e.title)+'" loading="lazy" src="'+esc(map.embed)+'"></iframe>':'<a class="action outline" target="_blank" rel="noopener noreferrer" href="'+esc(map.directions)+'">Open in Google Maps</a>')+(e.event_notes?'<section class="event-notes"><h3>Event brief</h3><p>'+esc(e.event_notes)+'</p></section>':'')+'<section class="event-roles"><h3>Available roles</h3>'+roles+'</section>'+actions+'</article>');document.querySelector('#back').onclick=home;bindReportIssue(()=>eventDetails(id),'Back to event details');bindEventIncidentLink(id,()=>eventDetails(id),'Back to event details');if(document.querySelector('#openRoster'))document.querySelector('#openRoster').onclick=()=>showRoster(id);if(document.querySelector('#openCrewContacts'))document.querySelector('#openCrewContacts').onclick=()=>crewContacts(id);if(document.querySelector('#openCrewChat'))document.querySelector('#openCrewChat').onclick=()=>eventChat(id);if(document.querySelector('#sendReminder'))document.querySelector('#sendReminder').onclick=async event=>{const button=event.currentTarget;if(button.disabled)return;const message=await tcPrompt('Write a clear message for everyone confirmed on this event.',{title:'Send event reminder',value:'Please review the event details and arrive prepared.',confirmLabel:'Send reminder'});if(message===null)return;button.disabled=true;button.classList.add('is-loading');button.textContent='Sending reminder…';try{await api('/api/supervisor/events/'+id+'/remind','POST',{message});notice('Reminder sent to confirmed staff.')}catch(x){notice(x.message);button.disabled=false;button.classList.remove('is-loading');button.textContent='Send crew reminder'}};if(document.querySelector('#setCheckinLocation'))document.querySelector('#setCheckinLocation').onclick=async()=>{if(!navigator.geolocation){notice('Location services are not available in this browser.');return}const radius=await tcPrompt('Set the permitted distance from the venue in metres (50–1000).',{title:'Venue check-in radius',value:String(e.checkin_radius_m||150),confirmLabel:'Use this radius'});if(radius===null)return;const radiusM=Number(radius);if(!Number.isInteger(radiusM)||radiusM<50||radiusM>1000){notice('Choose a whole number between 50 and 1000 metres.');return}try{notice('Getting the venue location…');const position=await new Promise((resolve,reject)=>navigator.geolocation.getCurrentPosition(resolve,reject,{enableHighAccuracy:true,maximumAge:0,timeout:12000}));await api('/api/supervisor/events/'+id+'/checkin-location','POST',{latitude:position.coords.latitude,longitude:position.coords.longitude,radiusM});notice('Venue check-in location saved.');eventDetails(id)}catch(error){notice(error.code===1?'Location permission was not granted.':'Could not save the venue location: '+(error.message||'please try again.'))}};if(document.querySelector('#editEventInfo'))document.querySelector('#editEventInfo').onclick=()=>editEventInfo(e);if(document.querySelector('#editEventRoles'))document.querySelector('#editEventRoles').onclick=()=>editEventRoles(e)}catch(x){notice(x.message)}}
async function crewContacts(id){try{const data=await api('/api/supervisor/events/'+id+'/crew-contacts'),event=data.event||{},crew=data.crew||[],callLink=(number,label)=>{const phone=supervisorPhone(number);return phone?'<a href="tel:+'+phone+'">'+esc(label||number)+'</a>':'Not provided'},windowNote=data.emergencyContactsAvailable?'Emergency contact details are available for the current event safety window.':'Crew mobile numbers are available now. Emergency contact details become available 24 hours before the event and remain available until 48 hours afterwards.',rows=crew.map(member=>{const whatsapp=whatsappButton(member.mobile,eventContactMessage(member.name,event.title,event.startsAt),'');const emergency=member.emergency_name&&member.emergency_phone?'<p><small>EMERGENCY CONTACT</small><b>'+esc(member.emergency_name)+'</b><span>'+callLink(member.emergency_phone,member.emergency_phone)+'</span></p>':'';return '<article class="panel"><div><small>'+esc(member.role_title||'Crew')+'</small><h3>'+esc(member.name)+' '+esc(member.surname)+'</h3><p><small>MOBILE</small><b>'+callLink(member.mobile,member.mobile)+(whatsapp?' · '+whatsapp:'')+'</b></p>'+emergency+'</div></article>'}).join('')||'<p class="muted">No confirmed crew members yet.</p>';shell('<button class="back" id="back">← Back to event</button><section class="section"><div class="form-head"><h1>Crew contacts</h1><p>'+esc(event.title||'Event')+'</p></div><p class="muted">'+esc(windowNote)+'</p><div class="event-list">'+rows+'</div></section>');document.querySelector('#back').onclick=()=>eventDetails(id)}catch(error){notice(error.message)}}
function eventLocalInput(value){
  const date=new Date(value),pad=n=>String(n).padStart(2,'0');
  if(!value||!Number.isFinite(date.getTime()))return '';
  return date.getFullYear()+'-'+pad(date.getMonth()+1)+'-'+pad(date.getDate())+'T'+pad(date.getHours())+':'+pad(date.getMinutes());
}
function eventImageField(label,help=''){
  return '<div class="full"><label>'+label+'<input type="file" accept="image/jpeg,image/png,image/webp" name="image">'+
    (help?'<span class="field-help">'+help+'</span>':'')+'</label>'+
    '<div class="tc-cropped-image" hidden><img alt="Selected event crop"><button class="back" type="button">Clear image</button></div></div>';
}

function bindEventImageCrop(form){
  const input=form.elements.image,selection=form.querySelector('.tc-cropped-image');
  const preview=selection.querySelector('img');
  let selected=null,previewUrl;
  selection.querySelector('button').onclick=()=>{
    if(form.dataset.submitting==='true')return;
    selected=null;
    preview.removeAttribute('src');
    selection.hidden=true;
    if(previewUrl)URL.revokeObjectURL(previewUrl);
  };
  input.onchange=async ()=>{
    const file=input.files?.[0];
    if(!file)return;
    input.value='';
    if(form.dataset.submitting==='true'||form.dataset.cropping==='true')return;
    form.dataset.cropping='true';
    try{
      const crop=await cropUploadImage(file);
      if(!crop||!form.isConnected)return;
      selected=crop;
      if(previewUrl)URL.revokeObjectURL(previewUrl);
      const source=URL.createObjectURL(crop);
      previewUrl=source;
      preview.onload=preview.onerror=()=>URL.revokeObjectURL(source);
      preview.src=source;
      selection.hidden=false;
    }catch(error){
      if(form.isConnected)notice(error.message);
    }finally{
      delete form.dataset.cropping;
    }
  };
  return ()=>selected;
}

function bindProfilePhotoCrop(closeMenu,tools){
  const input=document.querySelector('#changeProfilePhoto');
  let busy=false;
  input.onchange=async ()=>{
    const file=input.files?.[0];
    if(!file)return;
    input.value='';
    if(busy)return;
    busy=true;
    closeMenu();
    tools.focus({preventScroll:true});
    try{
      const image=await cropUploadImage(file,{profile:true});
      if(!image||!input.isConnected)return;
      await uploadCroppedImage('/api/profile/photo',image);
      if(input.isConnected){
        notice('Profile picture updated.');
        await profileDashboard();
      }
    }catch(error){
      if(input.isConnected)notice(error.message);
    }finally{
      busy=false;
    }
  };
}

function defaultEventEnd(form){
  const start=form.elements.startsAt,end=form.elements.endsAt;
  let automaticEnd='';
  start.addEventListener('input',()=>{
    if(end.value&&end.value!==automaticEnd)return;
    automaticEnd=start.value?eventLocalInput(new Date(new Date(start.value).getTime()+4*60*60*1000)):'';
    end.value=automaticEnd;
  });
}
function createEventForm(){shell('<button class="back" id="back">← Back to events</button><section class="form-page"><div class="form-head"><h1>Create an event</h1><p>Set up the crew plan, event location and staff brief in one place.</p></div><form class="form-section" id="eventForm"><div class="form-grid"><label>Event name<input required name="title" placeholder="e.g. Summer Concert"></label><label>City / area<input required name="city" placeholder="e.g. Cape Town"></label><label>Venue<input required name="venue"></label><label>Google Maps location or address<input name="mapLocation" placeholder="Paste a Google Maps link or address"></label><label>Event start<input required type="datetime-local" name="startsAt"></label><label>Event end<input required type="datetime-local" name="endsAt"></label><label>Staff call time<input type="datetime-local" name="callTime"></label><label class="full">Event brief<textarea name="notes" maxlength="2000" placeholder="Uniform, parking, briefing point or other key instructions."></textarea></label>'+eventImageField('Event image (optional)','JPG, PNG or WebP, up to 5 MB. A default event icon is used when blank.')+'<section class="full"><h3>On-site check-in <small>(optional)</small></h3><p class="field-help">Set the venue point before event day. Staff location is checked only when they tap Check in; TroopCloud does not track them continuously.</p><label class="check"><input type="checkbox" name="checkinEnabled"><span><b>Require location verification for self check-in</b></span></label><div class="form-grid"><label>Latitude<input inputmode="decimal" name="checkinLat" placeholder="-33.9249"></label><label>Longitude<input inputmode="decimal" name="checkinLng" placeholder="18.4241"></label><label>Allowed radius (metres)<input type="number" min="50" max="1000" value="150" name="checkinRadius"></label></div><button class="action outline" type="button" id="useCheckinLocation">Use this device’s current location</button><p class="field-help" id="checkinLocationStatus"></p></section></div><h2>Roles and staffing</h2><div id="roleRows">'+roleRow()+'</div><button type="button" class="action outline" id="addRole">+ Add another role</button><br><br><button class="action" type="submit" id="createEventSubmit">Create event and roles</button></form></section>');const rows=document.querySelector('#roleRows'),form=document.querySelector('#eventForm'),submit=document.querySelector('#createEventSubmit'),addRole=document.querySelector('#addRole'),requestKey=globalThis.crypto?.randomUUID?crypto.randomUUID():Date.now().toString(36)+'-'+Math.random().toString(36).slice(2);const selectedImage=bindEventImageCrop(form);document.querySelector('#back').onclick=home;document.querySelector('#useCheckinLocation').onclick=async()=>{const button=document.querySelector('#useCheckinLocation'),status=document.querySelector('#checkinLocationStatus');if(!navigator.geolocation){notice('Location services are not available in this browser. Enter the venue coordinates manually.');return}button.disabled=true;button.textContent='Finding location…';try{const position=await new Promise((resolve,reject)=>navigator.geolocation.getCurrentPosition(resolve,reject,{enableHighAccuracy:true,maximumAge:0,timeout:12000}));form.checkinLat.value=position.coords.latitude.toFixed(6);form.checkinLng.value=position.coords.longitude.toFixed(6);form.checkinEnabled.checked=true;status.textContent='Venue point captured (GPS accuracy about '+Math.round(position.coords.accuracy)+' m).'}catch(error){notice(error.code===1?'Location permission was not granted. You can enter the venue coordinates manually.':'We could not get a precise location. Please try again at the venue or enter coordinates manually.')}finally{button.disabled=false;button.textContent='Use this device’s current location'}};addRole.onclick=()=>{rows.insertAdjacentHTML('beforeend',roleRow());bindRoleRemoval()};defaultEventEnd(form);function bindRoleRemoval(){document.querySelectorAll('.remove-role').forEach(b=>b.onclick=()=>rows.children.length>1?b.parentElement.remove():notice('An event needs at least one role.'))}bindRoleRemoval();form.onsubmit=async ev=>{ev.preventDefault();if(form.dataset.submitting==='true'||form.dataset.cropping==='true')return;const f=new FormData(form),roles=f.getAll('roleTitle').map((title,i)=>({title:title.trim(),tier:Number(f.getAll('roleTier')[i]),capacity:Number(f.getAll('roleCapacity')[i])})).filter(r=>r.title&&r.capacity>0),payload={title:f.get('title'),city:f.get('city'),venue:f.get('venue'),mapLocation:f.get('mapLocation'),startsAt:new Date(f.get('startsAt')).toISOString(),endsAt:new Date(f.get('endsAt')).toISOString(),callTime:f.get('callTime')?new Date(f.get('callTime')).toISOString():'',notes:f.get('notes'),roles,checkinLocation:{enabled:f.get('checkinEnabled')==='on',latitude:f.get('checkinLat'),longitude:f.get('checkinLng'),radiusM:f.get('checkinRadius')}},image=selectedImage();form.dataset.submitting='true';form.elements.image.disabled=true;submit.disabled=true;addRole.disabled=true;document.querySelectorAll('.remove-role').forEach(button=>button.disabled=true);submit.classList.add('is-loading');submit.innerHTML='<span class="tc-button-spinner" aria-hidden="true"></span><span>Creating event…</span>';try{const response=await fetch('/api/supervisor/events',{method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':requestKey},body:JSON.stringify(payload)}),data=await response.json();if(!response.ok)throw new Error(data.error||'Could not create the event.');if(image)await uploadCroppedImage('/api/supervisor/events/'+data.id+'/image',image);notice(data.duplicate?'This event was already created. Opening your events.':'Event created.');await load()}catch(error){delete form.dataset.submitting;form.elements.image.disabled=false;submit.disabled=false;addRole.disabled=false;document.querySelectorAll('.remove-role').forEach(button=>button.disabled=false);submit.classList.remove('is-loading');submit.textContent='Create event and roles';notice(error.message)}}}
function editEventInfo(e){shell('<button class="back" id="back">← Back to event</button><section class="form-page"><div class="form-head"><h1>Edit event</h1></div><form class="form-section" id="editInfo"><div class="form-grid"><label>Event name<input required name="title" value="'+esc(e.title)+'"></label><label>City / area<input required name="city" value="'+esc(e.city||'')+'"></label><label>Venue<input required name="venue" value="'+esc(e.venue)+'"></label><label>Google Maps location or address<input name="mapLocation" value="'+esc(e.map_location||'')+'"></label><label>Event start<input required type="datetime-local" name="startsAt" value="'+eventLocalInput(e.starts_at)+'"></label><label>Event end<input required type="datetime-local" name="endsAt" value="'+eventLocalInput(e.ends_at)+'"></label><label>Staff call time<input type="datetime-local" name="callTime" value="'+eventLocalInput(e.call_time)+'"></label><label class="full">Event brief<textarea name="notes">'+esc(e.event_notes||'')+'</textarea></label>'+eventImageField('Replace event image')+'</div><button class="action">Save event details</button></form></section>');
  const form=document.querySelector('#editInfo'),selectedImage=bindEventImageCrop(form);
  const submit=form.querySelector('button.action');
  document.querySelector('#back').onclick=()=>eventDetails(e.id);
  form.onsubmit=async ev=>{
    ev.preventDefault();
    if(form.dataset.submitting==='true'||form.dataset.cropping==='true')return;
    const fields=new FormData(form),image=selectedImage();
    form.dataset.submitting='true';
    form.elements.image.disabled=true;
    submit.disabled=true;
    try{
      await api('/api/supervisor/events/'+e.id+'/update','POST',{
        title:fields.get('title'),city:fields.get('city'),venue:fields.get('venue'),mapLocation:fields.get('mapLocation'),
        startsAt:new Date(fields.get('startsAt')).toISOString(),endsAt:new Date(fields.get('endsAt')).toISOString(),
        callTime:fields.get('callTime')?new Date(fields.get('callTime')).toISOString():'',notes:fields.get('notes')
      });
      if(image)await uploadCroppedImage('/api/supervisor/events/'+e.id+'/image',image);
      notice('Event details saved.');
      await load();
      eventDetails(e.id);
    }catch(error){
      notice(error.message);
    }finally{
      delete form.dataset.submitting;
      form.elements.image.disabled=false;
      submit.disabled=false;
    }
  };
}
async function troopcloudStaffProfileDashboard(){try{
  const d=await api('/api/profile'),p=d.profile,rating=d.rating||{},mood=ratingMood(rating),photoUrl='/api/profile/photo?x='+Date.now(),tier=Number(state.user.tier),tierInfo=TIER_INFO[tier];
  const stat=(value,label)=>'<div><b>'+((value)||'—')+'</b><small>'+label+'</small></div>';
  const photo='<div class="profile-photo-control"><button type="button" class="profile-photo-view" id="openProfilePhoto" aria-label="View profile photo"><img class="profile-photo" src="'+photoUrl+'" alt="Profile photo for '+esc(state.user.name)+'"></button><button type="button" class="profile-photo-tools" id="profilePhotoTools" aria-expanded="false" aria-controls="profilePhotoMenu" aria-label="Edit profile photo"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m14.7 4.1 5.2 5.2M4 20l4.2-1.1L19.9 7.2a2 2 0 0 0 0-2.8l-.3-.3a2 2 0 0 0-2.8 0L5.1 15.8 4 20Z"/><path d="m12.3 6.8 4.9 4.9"/></svg></button><div class="profile-photo-menu" id="profilePhotoMenu" hidden><label class="profile-photo-menu-item">Change photo<input id="changeProfilePhoto" type="file" accept="image/jpeg,image/png,image/webp"></label><button type="button" class="profile-photo-menu-item danger" id="removeProfilePhoto">Remove photo</button></div></div>';
  shell('<button class="back" id="back">← Back to events</button><section class="form-page profile-page"><div class="profile-heading">'+photo+'<div><h1>My profile</h1><p>'+esc(state.user.name+' '+state.user.surname)+'</p><small class="profile-photo-hint">Tap your photo to view · use the brush to edit</small></div></div><section class="form-section profile-performance"><div class="profile-section-head"><div><span class="eyebrow">MY PERFORMANCE</span><h2>Ratings & recognition</h2></div><span class="mood '+mood.tone+'">'+mood.emoji+' '+mood.label+'</span></div><div class="stats-grid">'+stat(rating.attendance,'Attendance')+stat(rating.readiness,'Readiness')+stat(rating.service,'Service')+stat(d.recognition||0,'Recognition')+'</div><p class="muted">Peer feedback remains anonymous.</p></section><section class="form-section profile-settings"><h2>Account & notifications</h2><p class="muted">Control your device alerts and keep your staff details current.</p><div class="profile-action-row"> <button class="action outline" id="editProfile">Edit profile</button></div></section>'+notificationSettings()+'<section class="form-section profile-appearance"><h2>Appearance</h2><p class="muted">Choose how TroopCloud looks on this device.</p><div class="theme-picker" role="group" aria-label="Colour mode"><button type="button" class="theme-option '+(themePreference()==='dark'?'selected':'')+'" data-theme-preference="dark" aria-pressed="'+(themePreference()==='dark'?'true':'false')+'"><span aria-hidden="true">◐</span>Dark</button><button type="button" class="theme-option '+(themePreference()==='light'?'selected':'')+'" data-theme-preference="light" aria-pressed="'+(themePreference()==='light'?'true':'false')+'"><span aria-hidden="true">☼</span>Light</button><button type="button" class="theme-option '+(themePreference()==='system'?'selected':'')+'" data-theme-preference="system" aria-pressed="'+(themePreference()==='system'?'true':'false')+'"><span aria-hidden="true">◌</span>Device</button></div></section><section class="form-section profile-shift-summary"><h2>My shifts</h2><p class="muted">'+(d.shifts?.length||0)+' confirmed shift'+(d.shifts?.length===1?'':'s')+' on your record.</p></section><section class="form-section"><h2>Your tier: '+esc(tierLabel(tier))+'</h2><p>'+esc(tierInfo?.description||'')+'</p></section>'+myIncidentsSection()+tiersGuide()+profileDocumentsSection()+'</section>');
  mountMyIncidents();
  document.querySelector('#manageDocuments').onclick=documentManager;
  document.querySelector('#back').onclick=home;
  document.querySelector('#editProfile').onclick=()=>manageProfile(p);
  mountNotificationSettings();document.querySelectorAll('[data-theme-preference]').forEach(button=>button.onclick=event=>{const preference=button.dataset.themePreference;setThemePreference(preference);event.currentTarget.blur()});
  const tools=document.querySelector('#profilePhotoTools'),menu=document.querySelector('#profilePhotoMenu'),closeMenu=()=>{menu.hidden=true;tools.setAttribute('aria-expanded','false')};
  tools.onclick=event=>{event.stopPropagation();const open=menu.hidden;menu.hidden=!open;tools.setAttribute('aria-expanded',String(open))};
  setTimeout(()=>document.addEventListener('click',event=>{if(!menu.hidden&&!event.target.closest('.profile-photo-control'))closeMenu()},{once:false}),0);
  document.querySelector('#openProfilePhoto').onclick=()=>{const viewer=document.createElement('section');viewer.className='profile-photo-viewer';viewer.setAttribute('role','dialog');viewer.setAttribute('aria-modal','true');viewer.setAttribute('aria-label','Profile photo');viewer.innerHTML='<button type="button" class="profile-photo-viewer-close" aria-label="Close photo">×</button><img src="'+photoUrl+'" alt="Profile photo for '+esc(state.user.name)+'">';const close=()=>viewer.remove();viewer.querySelector('button').onclick=close;viewer.onclick=event=>{if(event.target===viewer)close()};document.body.append(viewer)};
  bindProfilePhotoCrop(closeMenu,tools);
  document.querySelector('#removeProfilePhoto').onclick=async()=>{if(!await tcConfirm('Your initials will be shown instead.',{title:'Remove profile photo',confirmLabel:'Remove photo',danger:true}))return;closeMenu();try{const out=await api('/api/profile/photo','DELETE');if(!out.ok)throw new Error('Could not remove profile photo.');notice('Profile picture removed.');profileDashboard()}catch(error){notice(error.message||'Could not remove profile photo.')}};
}catch(x){notice(x.message)}}
setTimeout(()=>{if(state.user)home()},0);
function verifiedRegisterForm(draft={}){tabs('registerTab');document.querySelector('#authBody').innerHTML='<form id="registerForm"><p class="muted">Verify your email before creating an account. This protects the crew from incorrect or fake registrations.</p><label class="field">Name<input required name="name"></label><label class="field">Surname<input required name="surname"></label><label class="field">Mobile number<input required type="tel" name="mobile"></label><label class="field">Email address<input required type="email" name="email"></label><button class="action outline" type="button" id="sendRegistrationOtp">Send email verification code</button><div id="otpBlock" hidden><label class="field">6-digit verification code<input required inputmode="numeric" autocomplete="one-time-code" maxlength="6" name="otp" placeholder="000000"></label><p class="field-help">The code expires in 10 minutes.</p></div><label class="field">Password<span class="password-entry"><input required minlength="10" type="password" name="password" autocomplete="new-password" placeholder="At least 10 characters"><button type="button" class="password-visibility" id="showRegisterPassword" aria-label="Show password" aria-pressed="false">◉</button></span></label><div class="register-privacy"><button type="button" class="privacy-link" id="registerPrivacyNotice">Read the TroopCloud Privacy Notice</button><label class="consent-check" for="privacyAccepted"><input required type="checkbox" id="privacyAccepted" name="privacyAccepted" value="yes"><span>I have read and understand the Privacy Notice and agree to the processing of my information for TroopCloud crew operations.</span></label></div><button class="action" id="completeRegistration" disabled>Verify email and request staff access</button></form>';const form=document.querySelector('#registerForm'),send=document.querySelector('#sendRegistrationOtp'),complete=document.querySelector('#completeRegistration'),otpBlock=document.querySelector('#otpBlock');['name','surname','mobile','email','otp','password'].forEach(key=>{if(draft[key])form.elements[key].value=draft[key]});form.elements.privacyAccepted.checked=draft.privacyAccepted==='yes';if(draft.otp){otpBlock.hidden=false;complete.disabled=false;send.textContent='Resend verification code'}document.querySelector('#registerPrivacyNotice').onclick=async()=>{const saved=Object.fromEntries(new FormData(form));await privacyNotice();const back=document.querySelector('#privacyBack');if(back){back.textContent='← Back to registration';back.onclick=()=>{auth();verifiedRegisterForm(saved)}}};send.onclick=async()=>{if(send.disabled)return;const email=form.email.value.trim();if(!email){form.email.reportValidity();return}send.disabled=true;send.classList.add('is-loading');try{await api('/api/register/otp','POST',{email,name:form.name.value.trim()});otpBlock.hidden=false;complete.disabled=false;send.textContent='Resend verification code';notice('Verification code sent. Check your email inbox.')}catch(x){notice(x.message)}finally{send.disabled=false;send.classList.remove('is-loading')}};form.onsubmit=async e=>{e.preventDefault();if(complete.disabled)return;complete.disabled=true;complete.classList.add('is-loading');try{const data=Object.fromEntries(new FormData(form));await api('/api/register','POST',data);notice('Email verified. Your registration is waiting for supervisor approval.');loginForm()}catch(x){complete.disabled=false;complete.classList.remove('is-loading');notice(x.message)}};passwordControls()}
async function editEventRoles(e){
  const roleRow=role=>'<div class="role-builder"'+(role?.id?' data-event-role-id="'+Number(role.id)+'"':'')+'><label>Role<input required data-event-role-title value="'+esc(role?.title||'')+'" placeholder="e.g. Guest Services"></label><label>Tier<select data-event-role-tier>'+tierOptions(role?.tier||1)+'</select></label><label>Places<input required min="1" max="500" type="number" data-event-role-capacity value="'+Number(role?.capacity||1)+'"></label><small>'+Number(role?.assigned||0)+' confirmed</small><button class="action outline" type="button" data-remove-event-role>Remove</button></div>';
  shell('<button class="back" id="back">← Back to event</button><section class="form-page"><div class="form-head"><h1>Edit roles</h1><p>Update staffing roles and places. A role with active applications cannot be removed.</p></div><form class="form-section" id="eventRolesForm"><div id="eventRoleRows">'+(e.roles||[]).map(roleRow).join('')+'</div><button class="action outline" type="button" id="addEventRole">+ Add another role</button><br><br><button class="action" type="submit">Save roles</button></form></section>');
  const rows=document.querySelector('#eventRoleRows'),form=document.querySelector('#eventRolesForm');
  const bindRemoval=()=>document.querySelectorAll('[data-remove-event-role]').forEach(button=>button.onclick=async()=>{if(rows.children.length===1){notice('An event needs at least one role.');return}if(await tcConfirm('Removing this role will only work if it has no active applications.',{title:'Remove role',confirmLabel:'Remove role',danger:true}))button.closest('.role-builder').remove()});
  document.querySelector('#back').onclick=()=>eventDetails(e.id);
  document.querySelector('#addEventRole').onclick=()=>{rows.insertAdjacentHTML('beforeend',roleRow({tier:1,capacity:1}));bindRemoval()};
  bindRemoval();
  form.onsubmit=async event=>{event.preventDefault();const roles=[...rows.children].map(row=>({id:row.dataset.eventRoleId?Number(row.dataset.eventRoleId):undefined,title:row.querySelector('[data-event-role-title]').value.trim(),tier:Number(row.querySelector('[data-event-role-tier]').value),capacity:Number(row.querySelector('[data-event-role-capacity]').value)}));try{await api('/api/supervisor/events/'+e.id+'/roles','POST',{roles});notice('Event roles saved. Affected applicants have been notified.');await load();eventDetails(e.id)}catch(error){notice(error.message)}}}

function supervisorFeedbackForm(eventId){shell('<button class="back" id="back">← Back to My shifts</button><section class="form-page"><div class="form-head"><h1>Rate leadership</h1><p>Rate the event supervisor’s leadership after this completed event. Your feedback is anonymous and helps improve crew support.</p></div><form class="form-section" id="supervisorFeedbackForm"><label>Leadership rating<select required name="rating"><option value="">Choose a leadership rating</option><option value="5">5 — Exceptional leadership</option><option value="4">4 — Strong leadership</option><option value="3">3 — Reliable leadership</option><option value="2">2 — Needs development</option><option value="1">1 — Poor leadership</option></select></label><label>Optional private feedback<textarea name="note" maxlength="1000" placeholder="What worked well, or what could be improved?"></textarea></label><button class="action">Submit anonymous feedback</button></form></section>');document.querySelector('#back').onclick=myShifts;document.querySelector('#supervisorFeedbackForm').onsubmit=async e=>{e.preventDefault();const f=new FormData(e.target);try{await api('/api/events/'+eventId+'/supervisor-feedback','POST',{rating:Number(f.get('rating')),note:f.get('note')});notice('Anonymous supervisor feedback submitted.');myShifts()}catch(x){notice(x.message)}}}
function canLiveSync(){const active=document.activeElement;const editing=active&&(/^(INPUT|TEXTAREA|SELECT)$/i.test(active.tagName)||active.isContentEditable);return Boolean(state.user&&navigator.onLine&&!document.hidden&&!editing&&!document.querySelector('form,#eventForm,#editInfo,#profileForm,#ratingForm,#supervisorFeedbackForm,#messageForm,.event-detail,.event-chat'))}
function restoreLiveScroll(y){const restore=()=>{window.scrollTo(0,y);document.documentElement.scrollTop=y;document.body.scrollTop=y};requestAnimationFrame(restore);setTimeout(restore,120);setTimeout(restore,280);setTimeout(restore,520)}
function patchUpcomingEvents(events){state.events=events;const list=document.querySelector('.event-list');if(!list)return;const city=sessionStorage.getItem('tc-event-city')||'';list.innerHTML=events.filter(event=>event.status!=='completed'&&event.status!=='cancelled'&&(!city||event.city===city)).map(eventCard).join('')||'<p class="muted">No upcoming events match this location.</p>';bindEventCardActions(list)}
async function silentLiveSync(manual=false){if(!canLiveSync()){if(manual)notice('Finish editing before refreshing this page.');return}const shiftsView=document.querySelector('.tc-my-shifts'),y=Math.max(window.scrollY,document.documentElement.scrollTop,document.body.scrollTop,document.scrollingElement?.scrollTop||0);try{if(document.querySelector('.event-list')){const latest=await api('/api/events');if(JSON.stringify(latest.events)!==JSON.stringify(state.events)){patchUpcomingEvents(latest.events);if(!manual)restoreLiveScroll(y);notice('Live staffing data updated.')}else if(manual)notice('You are already viewing the latest live data.')}else if(state.view==='shifts'&&shiftsView){await syncMyShifts(shiftsView,manual)}else if(manual)notice('This screen is already up to date.')}catch{if(manual)notice('Could not refresh live data right now.')}}
setInterval(silentLiveSync,20000);document.addEventListener('visibilitychange',()=>{if(!document.hidden)setTimeout(silentLiveSync,700)});
function refreshLiveData(){
  if(!navigator.onLine){notice('You are offline. Live data cannot be refreshed yet.');return}
  silentLiveSync(true);
}
function home(){const allEvents=state.events;state.events=allEvents.filter(event=>event.status!=='completed'&&event.status!=='cancelled');try{return renderUpcomingOnly()}finally{state.events=allEvents}}
let activeChatSocket,chatPoll,chatReconnectTimer,chatPresenceTimer;
const chatReactionSet=['👍','❤️','😂','😮','😢','🙏'],chatEmojiSet=['😀','😂','🥳','❤️','👍','👏','🙏','🔥','💪','🎉','✅','👀','😮','😢','☕','📍','⏰','🎟️'],chatReactionSockets=new WeakSet();
function chatReactionHtml(message){const reactions=message.reactions||[],pills=reactions.map(r=>'<button class="chat-reaction '+(r.mine?'mine':'')+'" data-react-message="'+message.id+'" data-react-emoji="'+r.emoji+'">'+r.emoji+' <small>'+r.total+'</small></button>').join('');return '<div class="chat-reactions" data-chat-reactions="'+message.id+'">'+pills+'<button class="chat-reaction-add" data-react-add="'+message.id+'" aria-label="Add a reaction">+</button><span class="chat-reaction-tray" data-reaction-tray="'+message.id+'">'+chatReactionSet.map(emoji=>'<button data-react-message="'+message.id+'" data-react-emoji="'+emoji+'">'+emoji+'</button>').join('')+'</span></div>'}
function chatMemberAvatar(message){return '<img class="chat-member-avatar" loading="lazy" src="/api/events/'+window.__chatEventId+'/members/'+message.user_id+'/photo" alt="">'}
function chatMessageHtml(message){
  const mine=Number(message.user_id)===Number(state.user.id),time=new Date(message.created_at).toLocaleTimeString('en-ZA',{hour:'2-digit',minute:'2-digit'}),avatar=chatMemberAvatar(message),createdAt=new Date(message.created_at).getTime(),age=Date.now()-createdAt,removed=message.body==='[Message removed]',canDelete=!message.pending&&!removed&&((mine&&Number.isFinite(createdAt)&&age>=0&&age<=5*60*1000)||Boolean(window.__chatCanModerate)),canMute=!message.pending&&!removed&&Boolean(window.__chatCanModerate)&&!mine,controls=(canDelete?'<button type="button" class="action outline" data-delete-chat-message="'+message.id+'">Delete</button>':'')+(canMute?'<button type="button" class="action outline" data-chat-mute="'+message.user_id+'">Mute</button>':'');
  const bubble='<div class="chat-bubble '+(mine?'mine ':'')+(message.pending?'chat-pending':'')+'" data-chat-message="'+message.id+'">'+(mine?'':'<b>'+esc(message.name)+' '+esc(message.surname)+'</b>')+(message.hasImage?'<img class="chat-photo" loading="lazy" src="/api/events/'+window.__chatEventId+'/messages/'+message.id+'/photo" alt="Event-day photo">':'')+(message.body?'<p>'+esc(message.body)+'</p>':'')+'<small>'+(message.pending?'Sending…':time)+'</small>'+controls+chatReactionHtml(message)+'</div>';
  return '<article class="chat-row '+(mine?'mine':'')+'" data-chat-row="'+message.id+'">'+(mine?bubble+avatar:avatar+bubble)+'</article>';
}
function openChatPhoto(src){const old=document.querySelector('.chat-image-viewer');if(old)old.remove();const viewer=document.createElement('section');viewer.className='chat-image-viewer';viewer.setAttribute('role','dialog');viewer.setAttribute('aria-label','Event-day photo');viewer.innerHTML='<div class="chat-image-toolbar"><button type="button" class="chat-image-close" aria-label="Close photo">×</button><button type="button" class="chat-image-zoom" aria-label="Zoom photo">⌕</button><button type="button" class="chat-image-save">Save photo</button></div><div class="chat-image-stage"><img src="'+src+'" alt="Event-day photo, expanded"></div><p>Tap the image or zoom icon to enlarge. Use Save photo to download it.</p>';document.body.append(viewer);const close=()=>viewer.remove();viewer.querySelector('.chat-image-close').onclick=close;viewer.addEventListener('click',event=>{if(event.target===viewer)close()});const toggle=()=>viewer.classList.toggle('zoomed');viewer.querySelector('.chat-image-zoom').onclick=toggle;viewer.querySelector('.chat-image-stage img').onclick=toggle;viewer.querySelector('.chat-image-save').onclick=async()=>{const button=viewer.querySelector('.chat-image-save');button.disabled=true;button.textContent='Saving…';try{const response=await fetch(src);if(!response.ok)throw new Error();const blob=await response.blob(),url=URL.createObjectURL(blob),link=Object.assign(document.createElement('a'),{href:url,download:'troopcloud-event-photo.jpg'});document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),1200);button.textContent='Saved'}catch{button.disabled=false;button.textContent='Open to save';window.open(src,'_blank','noopener')}}}
document.addEventListener('click',event=>{const photo=event.target.closest('.chat-photo');if(photo)openChatPhoto(photo.currentSrc||photo.src)});
function addChatMessage(message){const feed=document.querySelector('#chatFeed');if(!feed||feed.querySelector('[data-chat-message="'+message.id+'"]'))return;feed.insertAdjacentHTML('beforeend',chatMessageHtml(message));feed.scrollTop=feed.scrollHeight}
function markChatMessageDeleted(messageId){
  const bubble=document.querySelector('[data-chat-message="'+messageId+'"]');
  if(!bubble)return;
  bubble.querySelector('.chat-photo')?.remove();
  let text=bubble.querySelector('p');
  if(!text){text=document.createElement('p');bubble.insertBefore(text,bubble.querySelector('small'))}
  text.textContent='[Message removed]';
  bubble.querySelectorAll('[data-delete-chat-message],[data-chat-mute]').forEach(button=>button.remove());
  bubble.querySelector('[data-chat-reactions]')?.remove();
}
function addPendingChatMessage(body){const id='pending-'+Date.now()+'-'+Math.random().toString(36).slice(2),message={id,body,created_at:new Date().toISOString(),user_id:state.user.id,name:state.user.name,surname:state.user.surname,pending:true};addChatMessage(message);return id}
function settlePendingChatMessage(id,message){document.querySelector('[data-chat-message="'+id+'"]')?.remove();addChatMessage(message)}
function speedUpChatComposer(){const form=document.querySelector('#chatCompose');if(!form||form.dataset.optimistic)return;form.dataset.optimistic='true';form.onsubmit=async e=>{e.preventDefault();const input=form.body,text=input.value.trim();if(!text)return;const pendingId=addPendingChatMessage(text);input.value='';try{const result=await api('/api/events/'+window.__chatEventId+'/messages','POST',{body:text});settlePendingChatMessage(pendingId,result.message)}catch(error){document.querySelector('[data-chat-message="'+pendingId+'"]').remove();input.value=text;notice(error.message)}}}
function updateChatReactions(messageId,reactions){const target=document.querySelector('[data-chat-reactions="'+messageId+'"]');if(!target)return;target.innerHTML=(reactions||[]).map(r=>'<button class="chat-reaction '+(r.mine?'mine':'')+'" data-react-message="'+messageId+'" data-react-emoji="'+r.emoji+'">'+r.emoji+' <small>'+r.total+'</small></button>').join('')+'<button class="chat-reaction-add" data-react-add="'+messageId+'" aria-label="Add a reaction">+</button><span class="chat-reaction-tray" data-reaction-tray="'+messageId+'">'+chatReactionSet.map(emoji=>'<button data-react-message="'+messageId+'" data-react-emoji="'+emoji+'">'+emoji+'</button>').join('')+'</span>'}
function enhanceChatEmoji(){const form=document.querySelector('#chatCompose');if(!form||form.dataset.emojiReady)return;form.dataset.emojiReady='true';form.insertAdjacentHTML('afterbegin','<button type="button" class="chat-emoji-button" id="chatEmojiButton" aria-label="Add emoji">☺</button><span class="chat-emoji-tray" id="chatEmojiTray">'+chatEmojiSet.map(emoji=>'<button type="button" data-chat-emoji="'+emoji+'">'+emoji+'</button>').join('')+'</span>');document.querySelector('#chatEmojiButton').onclick=()=>document.querySelector('#chatEmojiTray').classList.toggle('open');document.querySelector('#chatEmojiTray').onclick=e=>{const emoji=e.target.dataset.chatEmoji;if(!emoji)return;form.body.value+=emoji;form.body.focus();e.currentTarget.classList.remove('open')}}
function bindChatReactionSocket(){const socket=activeChatSocket;if(!socket||chatReactionSockets.has(socket))return;chatReactionSockets.add(socket);socket.addEventListener('message',event=>{try{const payload=JSON.parse(event.data);if(payload.type!=='reaction'||socket!==activeChatSocket)return;const eventId=Number(window.__chatEventId),messageId=Number(payload.messageId);if(!eventId||!messageId)return;(async()=>{try{const latest=await api('/api/events/'+eventId+'/messages'),message=(latest.messages||[]).find(item=>Number(item.id)===messageId);if(socket===activeChatSocket&&message)updateChatReactions(messageId,message.reactions)}catch{}})()}catch{}})}
document.addEventListener('click',async event=>{const add=event.target.closest('[data-react-add]');if(add){document.querySelector('[data-reaction-tray="'+add.dataset.reactAdd+'"]').classList.toggle('open');return}const button=event.target.closest('[data-react-message][data-react-emoji]');if(!button)return;if(window.__chatMuted||window.__chatReadOnly){notice(window.__chatMuted?'You are muted in this event chat.':'This chat is read-only 24 hours after the event.');return}try{const result=await api('/api/events/'+window.__chatEventId+'/messages/'+button.dataset.reactMessage+'/reaction','POST',{emoji:button.dataset.reactEmoji});updateChatReactions(result.messageId,result.reactions)}catch(error){notice(error.message)}});
document.addEventListener('click',async event=>{
  const remove=event.target.closest('[data-delete-chat-message]');
  if(remove){
    if(!await tcConfirm('This removes the message and any attached photo for everyone in this event chat.',{title:'Delete message',confirmLabel:'Delete',danger:true}))return;
    try{await api('/api/events/'+window.__chatEventId+'/messages/'+remove.dataset.deleteChatMessage+'/delete','POST',{});markChatMessageDeleted(remove.dataset.deleteChatMessage);notice('Message removed.')}catch(error){notice(error.message)}
    return;
  }
  const mute=event.target.closest('[data-chat-mute]');
  if(!mute)return;
  const userId=Number(mute.dataset.chatMute),member=(window.__chatPresence||[]).find(item=>Number(item.user_id)===userId),shouldMute=member?.status!=='muted',label=shouldMute?'Mute':'Unmute';
  if(!await tcConfirm(shouldMute?'They will still be able to read this chat, but cannot post, react or update their crew status.':'They will be able to post, react and update their crew status again.',{title:label+' crew member',confirmLabel:label,danger:shouldMute}))return;
  try{
    const result=await api('/api/supervisor/events/'+window.__chatEventId+'/chat-mute','POST',{userId,muted:shouldMute}),all=window.__chatPresence||[],index=all.findIndex(item=>Number(item.user_id)===userId);
    if(index>=0)all[index]=result.presence;else all.push(result.presence);
    window.__chatPresence=all;renderCrewPresence(all);
    document.querySelectorAll('[data-chat-mute="'+userId+'"]').forEach(button=>button.textContent=shouldMute?'Unmute':'Mute');
    notice(shouldMute?'Crew member muted.':'Crew member unmuted.');
  }catch(error){notice(error.message)}
});
document.addEventListener('click',event=>{if(!event.target.closest('#chatEmojiTray,#chatEmojiButton'))document.querySelector('#chatEmojiTray')?.classList.remove('open');if(!event.target.closest('[data-reaction-tray],[data-react-add]'))document.querySelectorAll('.chat-reaction-tray.open').forEach(tray=>tray.classList.remove('open'))});
function showRouteLoading(label){if(document.querySelector('.route-loading'))return;shell('<section class="route-loading"><i></i><div><b>'+esc(label)+'</b><small>Getting the latest event information…</small></div></section>')}
document.addEventListener('click',event=>{
  const target=event.target.closest('[data-event-details],[data-group]');
  if(!target)return;
  const label=target.hasAttribute('data-group')?'Opening crew chat':'Opening event';
  setTimeout(()=>{
    if(target.isConnected&&!document.querySelector('.event-detail,.event-chat'))showRouteLoading(label);
  },80);
});
async function compressChatPhoto(file){
  if(!file||!file.type.startsWith('image/')||file.size<=1500000||!('createImageBitmap' in window))return file;
  try{
    const bitmap=await createImageBitmap(file);
    const canvas=document.createElement('canvas');
    try{
      const scale=Math.min(1,1920/Math.max(bitmap.width,bitmap.height));
      canvas.width=Math.max(1,Math.round(bitmap.width*scale));
      canvas.height=Math.max(1,Math.round(bitmap.height*scale));
      canvas.getContext('2d',{alpha:false}).drawImage(bitmap,0,0,canvas.width,canvas.height);
    }finally{
      bitmap.close?.();
    }
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.84));
    return blob?new File([blob],file.name.replace(/\.[^.]+$/,'')+'.jpg',{type:'image/jpeg'}):file;
  }catch{
    return file;
  }
}

function breakIsActive(member){return member.status==='break'&&member.break_until&&new Date(member.break_until).getTime()>Date.now()}function breakMinutesLeft(member){return Math.max(1,Math.ceil((new Date(member.break_until).getTime()-Date.now())/60000))}function renderCrewPresence(presence=[]){
  const target=document.querySelector('#crewPresence');if(!target)return;
  clearTimeout(chatPresenceTimer);
  const breaks=presence.filter(breakIsActive),available=presence.filter(p=>!breakIsActive(p)&&p.status!=='muted'),members=presence.map(p=>{
    const muted=p.status==='muted',onBreak=breakIsActive(p),detail=muted?'Muted':onBreak?'On break · '+breakMinutesLeft(p)+' min left':'Available',moderation=window.__chatCanModerate&&Number(p.user_id)!==Number(state.user.id)?'<button type="button" class="action outline" data-chat-mute="'+p.user_id+'">'+(muted?'Unmute':'Mute')+'</button>':'';
    return '<li><span class="crew-status-dot '+(onBreak?'break':'')+'"></span><span>'+esc(p.name||'Crew member')+'</span><small>'+detail+'</small>'+moderation+'</li>';
  }).join('')||'<li class="crew-status-empty">No crew status shared yet.</li>';
  target.innerHTML='<button type="button" class="presence-summary" id="crewStatusSummary"><i></i><span>'+available.length+' available</span><b>⌄</b></button>'+(breaks.length?'<span class="presence-break">☕ '+breaks.length+' on break</span>':'')+'<section class="crew-status-list" id="crewStatusList"><div><b>Crew status</b><small>Live availability</small></div><ul>'+members+'</ul></section>';
  document.querySelector('#crewStatusSummary').onclick=()=>target.classList.toggle('open');
  const next=breaks.map(p=>new Date(p.break_until).getTime()-Date.now()).filter(Number.isFinite);
  if(next.length)chatPresenceTimer=setTimeout(()=>renderCrewPresence(window.__chatPresence||[]),Math.min(Math.max(1000,Math.min(...next)+250),30000));
}
function updateChatWriteState(){
  const blocked=Boolean(window.__chatMuted||window.__chatReadOnly),status=document.querySelector('#chatStatus'),label=window.__chatMuted?'Chat is read-only for you':'Chat is read-only 24 hours after the event';
  document.querySelector('#chatCompose')?.querySelectorAll('input,button').forEach(control=>{control.disabled=blocked});
  const statusControl=document.querySelector('#crewStatus');if(statusControl)statusControl.disabled=blocked;
  if(status&&blocked)status.textContent=label;else if(status&&status.textContent.startsWith('Chat is read-only'))status.textContent='Live crew chat';
}
function setChatMuted(muted){window.__chatMuted=Boolean(muted);updateChatWriteState()}
function setChatReadOnly(readOnly){window.__chatReadOnly=Boolean(readOnly);updateChatWriteState()}
function leaveEventChat(){clearInterval(chatPoll);clearTimeout(chatReconnectTimer);clearTimeout(chatPresenceTimer);if(activeChatSocket){activeChatSocket.onclose=null;activeChatSocket.onmessage=null;try{activeChatSocket.close(1000,'Leaving chat')}catch{}}activeChatSocket=null}window.__troopcloudLeaveChat=leaveEventChat;function connectEventChat(eventId){
  const socketUrl=(location.protocol==='https:'?'wss:':'ws:')+'//'+location.host+'/api/events/'+eventId+'/chat/live';
  try{
    const socket=activeChatSocket=new WebSocket(socketUrl);
    socket.onopen=()=>{const status=document.querySelector('#chatStatus');if(status)status.textContent=window.__chatMuted?'Chat is read-only for you':window.__chatReadOnly?'Chat is read-only 24 hours after the event':'Live crew chat'};
    socket.onmessage=event=>{try{
      const payload=JSON.parse(event.data);
      if(payload.type==='message')addChatMessage(payload.message);
      if(payload.type==='message_deleted')markChatMessageDeleted(payload.messageId);
      if(payload.type==='presence'){
        const all=window.__chatPresence||[],index=all.findIndex(p=>Number(p.user_id)===Number(payload.presence.user_id));
        if(index>=0)all[index]=payload.presence;else all.push(payload.presence);
        window.__chatPresence=all;renderCrewPresence(all);
        if(Number(payload.presence.user_id)===Number(state.user.id))setChatMuted(payload.presence.status==='muted');
      }
    }catch{}};
    socket.onclose=()=>{if(activeChatSocket!==socket||!document.querySelector('#chatFeed')||Number(window.__chatEventId)!==Number(eventId))return;const status=document.querySelector('#chatStatus');if(status)status.textContent='Reconnecting…';chatReconnectTimer=setTimeout(()=>connectEventChat(eventId),1500)};
    bindChatReactionSocket();
  }catch{}
}async function eventChat(eventId){leaveEventChat();window.__chatEventId=eventId;try{const event=state.events.find(e=>String(e.id)===String(eventId)),data=await api('/api/events/'+eventId+'/messages'),me=(data.presence||[]).find(p=>Number(p.user_id)===Number(state.user.id)),muted=Boolean(data.muted),readOnly=Boolean(data.readOnly),current=me?.status==='break'?'break-30':'available';window.__chatCanModerate=Boolean(data.canModerate);window.__chatPresence=data.presence||[];shell('<button class="back" id="back">← Back to events</button><section class="event-chat"><header class="chat-header"><button type="button" class="chat-back" id="chatBack" aria-label="Back to events">‹</button><span class="chat-event-art chat-event-art-default" style="background-image:url(/api/events/'+eventId+'/image)">✦</span><div><b>'+esc(event?.title||'Event group')+'</b><small id="chatStatus">Connecting crew…</small></div>'+(state.user.role==='staff'?reportIssueButton(eventId,event?.title):'')+'<button type="button" class="chat-expand" id="chatFullscreen" aria-label="Open full screen chat"><svg viewBox="0 0 24 24"><path d="M8 3H3v5M16 3h5v5M21 16v5h-5M3 16v5h5"/></svg></button></header><div class="chat-presence"><select id="crewStatus" aria-label="My crew status"'+((muted||readOnly)?' disabled':'')+'><option value="available">● I’m available</option><option value="break-15">☕ On a 15 min break</option><option value="break-30">☕ On a 30 min break</option><option value="break-45">☕ On a 45 min break</option><option value="break-60">☕ On a 60 min break</option></select><div id="crewPresence"></div></div><div class="chat-feed" id="chatFeed"><button type="button" class="chat-load-older" id="loadOlder" '+(data.hasMore?'':'hidden')+'>Load earlier messages</button>'+data.messages.map(chatMessageHtml).join('')+'</div><form class="chat-compose" id="chatCompose"><input id="chatPhoto" hidden type="file" accept="image/jpeg,image/png,image/webp"><button type="button" class="chat-photo-button" id="choosePhoto" aria-label="Add a photo from camera or library"'+((muted||readOnly)?' disabled':'')+'><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h4l1.5-2h5L16 7h4v12H4V7Z"/><circle cx="12" cy="13" r="3.5"/></svg></button><input required name="body" maxlength="1000" autocomplete="off" placeholder="Message the event crew"'+((muted||readOnly)?' disabled':'')+'><button class="chat-send" aria-label="Send message"'+((muted||readOnly)?' disabled':'')+'>➤</button></form></section>');document.querySelector('#back').onclick=home;document.querySelector('#chatBack').onclick=home;bindReportIssue(()=>eventChat(eventId),'Back to event chat');document.querySelector('#crewStatus').value=current;setChatReadOnly(readOnly);setChatMuted(muted);renderCrewPresence(window.__chatPresence);const chat=document.querySelector('.event-chat'),feed=document.querySelector('#chatFeed');feed.scrollTop=feed.scrollHeight;const olderButton=document.querySelector('#loadOlder');if(olderButton)olderButton.onclick=async()=>{const first=feed.querySelector('[data-chat-message]');const before=Number(first?.dataset.chatMessage||0);if(!before)return;olderButton.disabled=true;olderButton.textContent='Loading…';const priorHeight=feed.scrollHeight;try{const older=await api('/api/events/'+eventId+'/messages?before='+before);olderButton.insertAdjacentHTML('afterend',older.messages.map(chatMessageHtml).join(''));feed.scrollTop+=feed.scrollHeight-priorHeight;if(!older.hasMore)olderButton.hidden=true;else{olderButton.disabled=false;olderButton.textContent='Load earlier messages'}}catch(error){olderButton.disabled=false;olderButton.textContent='Try loading earlier messages';notice(error.message)}};document.querySelector('#chatFullscreen').onclick=async()=>{try{if(document.fullscreenElement){await document.exitFullscreen();chat.classList.remove('chat-fullscreen')}else if(chat.requestFullscreen){await chat.requestFullscreen();chat.classList.add('chat-fullscreen')}else chat.classList.toggle('chat-fullscreen')}catch{chat.classList.toggle('chat-fullscreen')}};document.querySelector('#crewStatus').onchange=async e=>{const [status,value]=e.target.value.split('-'),minutes=Number(value||0);try{const result=await api('/api/events/'+eventId+'/chat/status','POST',{status,minutes});const all=window.__chatPresence||[],index=all.findIndex(p=>Number(p.user_id)===Number(result.presence.user_id));if(index>=0)all[index]=result.presence;else all.push(result.presence);window.__chatPresence=all;renderCrewPresence(all);notice(status==='break'?'Your crew break status is live.':'Your crew status is now available.')}catch(error){notice(error.message)}};connectEventChat(eventId);chatPoll=setInterval(async()=>{if(!document.querySelector('#chatFeed'))return clearInterval(chatPoll);try{const latest=await api('/api/events/'+eventId+'/messages');latest.messages.forEach(addChatMessage);window.__chatPresence=latest.presence||[];setChatReadOnly(Boolean(latest.readOnly));setChatMuted(Boolean(latest.muted));renderCrewPresence(window.__chatPresence)}catch{}},30000);document.querySelector('#choosePhoto').onclick=()=>document.querySelector('#chatPhoto').click();document.querySelector('#chatPhoto').onchange=async e=>{const photo=e.target.files[0];if(!photo)return;const caption=await tcPrompt('Add a short caption if it helps the crew. This is optional.',{title:'Event-day photo',placeholder:'Caption (optional)',confirmLabel:'Share photo'});if(caption===null){e.target.value='';return}const form=new FormData(),upload=await compressChatPhoto(photo);form.set('photo',upload);form.set('caption',caption);try{const response=await fetch('/api/events/'+eventId+'/messages/photo',{method:'POST',body:form}),result=await response.json();if(!response.ok)throw new Error(result.error);addChatMessage(result.message)}catch(error){notice(error.message)}finally{e.target.value=''}};speedUpChatComposer();enhanceChatEmoji()}catch(error){notice(error.message)}}
/* Keep reactions quiet until a crew member chooses a message. */
document.addEventListener('click',event=>{if(event.target.closest('[data-delete-chat-message],[data-chat-mute]'))return;const bubble=event.target.closest('.chat-bubble');if(bubble&&!event.target.closest('.chat-reactions')){document.querySelectorAll('.chat-bubble.reaction-open').forEach(item=>{if(item!==bubble)item.classList.remove('reaction-open')});bubble.classList.toggle('reaction-open')}else if(!event.target.closest('.chat-reactions'))document.querySelectorAll('.chat-bubble.reaction-open').forEach(item=>item.classList.remove('reaction-open'))});

const MY_SHIFTS_REFRESH_MS=60000;
let myShiftsLastFetch=0,myShiftsSyncing=false;

async function syncMyShifts(view,manual){
  if(myShiftsSyncing||(!manual&&Date.now()-myShiftsLastFetch<MY_SHIFTS_REFRESH_MS))return;
  myShiftsSyncing=true;
  myShiftsLastFetch=Date.now();
  try{
    const data=await api('/api/my-shifts');
    if(!view.isConnected||state.view!=='shifts')return;
    const updated=document.createElement('template');
    updated.innerHTML=myShiftGroups(data.shifts||[]);
    syncShiftItems(view.querySelector('.tc-shift-groups'),updated.content,(group,next)=>{
      const count=group.querySelector('.manage-count');
      if(!count)return;
      const nextCount=next.querySelector('.manage-count').textContent;
      if(count.textContent!==nextCount)count.textContent=nextCount;
      syncShiftItems(group.querySelector('.tc-shift-list'),next.querySelector('.tc-shift-list'),(card,updatedCard)=>{
        if(card.className!==updatedCard.className)card.className=updatedCard.className;
        for(const selector of ['.event-art','.event-card-copy','.tc-shift-status','.tc-shift-actions']){
          const currentPart=card.querySelector(selector),updatedPart=updatedCard.querySelector(selector);
          if(!currentPart.isEqualNode(updatedPart))currentPart.replaceWith(updatedPart);
        }
      });
    });
    offerConfirmedShiftPush(view,data.shifts||[]);
    if(manual)notice('My shifts refreshed.');
  }finally{
    myShiftsSyncing=false;
  }
}

// Match cards by assignment so a background update keeps their image and controls in place.
function syncShiftItems(current,next,update){
  const incoming=[...next.children];
  const keys=new Set(incoming.map(item=>item.dataset.shiftKey));
  const existing=new Map();
  for(const item of [...current.children]){
    const key=item.dataset.shiftKey;
    if(keys.has(key))existing.set(key,item);
    else item.remove();
  }
  let position=current.firstElementChild;
  for(const updated of incoming){
    const item=existing.get(updated.dataset.shiftKey)||updated;
    if(item!==updated)update(item,updated);
    if(item!==position)current.insertBefore(item,position);
    position=item.nextElementSibling;
  }
}

function myShiftGroups(shifts){
  const formatWhen=value=>new Date(value).toLocaleString('en-ZA',{weekday:'short',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});
  const statusFor=shift=>{
    const eventStatus=String(shift.status||'').toLowerCase(),assignment=String(shift.assignment_status||'').toLowerCase();
    if(eventStatus==='completed')return {label:'Completed',tone:'complete',group:'completed'};
    if(eventStatus==='cancelled'||assignment==='cancelled')return {label:'Cancelled',tone:'cancelled',group:'other'};
    if(assignment==='declined')return {label:shiftStatusLabel(assignment),tone:'cancelled',group:'other'};
    if(assignment==='standby')return {label:shiftStatusLabel(assignment),tone:'pending',group:'active'};
    if(assignment==='requested')return {label:shiftStatusLabel(assignment),tone:'pending',group:'active'};
    return {label:'Confirmed',tone:'confirmed',group:'active'};
  };
  const card=shift=>{
    const status=statusFor(shift),supervisorId=Number(shift.supervisor_id||0),canCancel=['confirmed','requested','standby'].includes(String(shift.assignment_status||'').toLowerCase())&&new Date(shift.starts_at).getTime()>Date.now()&&status.group==='active',canRateSupervisor=status.group==='completed'&&Number(shift.is_supervisor)!==1&&supervisorId>0&&supervisorId!==Number(state.user.id),missingSupervisor=status.group==='completed'&&Number(shift.is_supervisor)!==1&&!supervisorId,crewPeers=Number(shift.crew_peer_total||0),crewComplete=Number(shift.crew_rating_complete)===1,supervisorComplete=Number(shift.supervisor_rating_complete)===1;
    const crewAction=status.group==='completed'&&crewPeers>0?(crewComplete?'<button class="action outline tc-rating-complete" disabled>Crew feedback complete</button>':'<button class="action outline" data-rate="'+shift.event_id+'">Rate crew</button>'):'';
    const supervisorAction=canRateSupervisor?(supervisorComplete?'<button class="action outline tc-rating-complete" disabled>Leadership rating complete</button>':'<button class="action outline" data-supervisor-feedback="'+shift.event_id+'">Rate leadership</button>'):missingSupervisor?'<span class="tc-rating-unavailable">No supervisor assigned</span>':'';
    const action=status.group==='completed'?crewAction+supervisorAction:canCancel?'<button class="action outline" data-cancel="'+shift.event_id+'"'+(Number.isFinite(shift.lateCancelFrom)?' data-late-cancel-from="'+shift.lateCancelFrom+'"':'')+'>Cancel</button>':'';
    return '<article class="manage-event-card tc-shift-card tc-shift-'+status.tone+'" data-shift-key="'+Number(shift.event_id)+'-'+Number(shift.is_supervisor||0)+'"><header class="event-card-header">'+eventCardHeading({id:shift.event_id,hasImage:shift.hasImage},'<div class="tc-shift-copy"><span class="eyebrow tc-shift-eyebrow">'+esc(shift.role_title||'Event crew')+'</span><h3 class="event-card-title">'+esc(shift.title)+'</h3><p>'+formatWhen(shift.starts_at)+'</p></div>')+'<span class="manage-event-status tc-shift-status '+status.tone+'">'+status.label+'</span></header><div class="tc-shift-actions">'+action+'</div></article>';
  };
  const groups=[
    {name:'Active shifts',copy:'Your upcoming and awaiting-approval work.',key:'active'},
    {name:'Completed events',copy:'Feedback stays available after an event is completed.',key:'completed'},
    {name:'Other records',copy:'Cancelled or unconfirmed shift history.',key:'other'}
  ].map(group=>({...group,items:shifts.filter(shift=>statusFor(shift).group===group.key)})).filter(group=>group.items.length);
  return groups.map(group=>{
    const count='<span class="manage-count">'+group.items.length+' event'+(group.items.length===1?'':'s')+'</span>';
    const cards='<div class="tc-shift-list">'+group.items.map(card).join('')+'</div>';
    if(group.key==='completed'){
      return '<details class="manage-event-archive tc-shift-group tc-shift-group-completed" data-shift-key="completed">'+
        '<summary><span><b>'+group.name+'</b><small>'+group.copy+'</small></span>'+
        '<span class="tc-shift-archive-meta">'+count+'<i aria-hidden="true">⌄</i></span></summary>'+
        '<div class="manage-event-archive-body">'+cards+'</div></details>';
    }
    return '<section class="manage-block tc-shift-group tc-shift-group-'+group.key+'" data-shift-key="'+group.key+'">'+
      '<div class="manage-block-head tc-shift-group-head"><div><span class="eyebrow">'+group.name.toUpperCase()+
      '</span><h3>'+group.name+'</h3><p>'+group.copy+'</p></div>'+count+'</div>'+cards+'</section>';
  }).join('')||'<section class="manage-block tc-shift-empty" data-shift-key="empty"><span>✦</span><h3>No shifts yet</h3><p>Your requests and confirmed event work will appear here.</p></section>';
}

function offerConfirmedShiftPush(view,shifts){
  if(state.user?.role==='staff'&&shifts.some(shift=>shift.assignment_status==='confirmed'&&['open','closed'].includes(shift.status)&&Date.parse(shift.starts_at)>Date.now())){
    offerPushPrompt(view?.querySelector('.tc-shift-groups'),'Get call time reminders and updates for your confirmed shifts.');
  }
}

async function myShifts(){
  try{
    const data=await api('/api/my-shifts');
    myShiftsLastFetch=Date.now();
    state.view='shifts';
    shell('<section class="section manage-workspace tc-my-shifts"><header class="manage-workspace-head"><div><span class="eyebrow">MY WORK</span><h2>My shifts</h2><p>Your event work, status and feedback in one clear view.</p></div></header><div class="tc-shift-groups">'+myShiftGroups(data.shifts||[])+'</div></section>');
    addShiftTools(document.querySelector('.tc-my-shifts h2'));
    offerConfirmedShiftPush(document.querySelector('.tc-my-shifts'),data.shifts||[]);
    document.querySelector('.tc-shift-groups').addEventListener('click',event=>{
      const button=event.target.closest('[data-cancel],[data-rate],[data-supervisor-feedback]');
      if(!button)return;
      if(button.dataset.cancel)cancel(button.dataset.cancel,button.dataset.lateCancelFrom);
      if(button.dataset.rate)rateCrew(button.dataset.rate);
      if(button.dataset.supervisorFeedback)supervisorFeedbackForm(button.dataset.supervisorFeedback);
    });
  }catch(error){notice(error.message)}
}
