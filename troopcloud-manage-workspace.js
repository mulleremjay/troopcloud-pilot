/* Scalable supervisor workspace. Keeps existing operations and action handlers. */
const manageEscape=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const manageDate=value=>{const date=new Date(value);return Number.isNaN(date.getTime())?'Date to be confirmed':date.toLocaleString('en-ZA',{weekday:'short',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})};
const manageLeadershipLabel=value=>{const rating=Number(value);if(!Number.isFinite(rating))return 'No leadership feedback yet';if(rating>=4.5)return 'Exceptional leadership';if(rating>=3.5)return 'Strong leadership';if(rating>=2.5)return 'Reliable leadership';if(rating>=1.5)return 'Needs development';return 'Needs urgent support'};
const manageStaffStatusLabel=value=>{const status=String(value||'').toLowerCase();return status?status.charAt(0).toUpperCase()+status.slice(1):'Unknown'};
const manageStaffStatusClass=value=>{const status=String(value||'').toLowerCase();return ['active','disabled','pending'].includes(status)?status:'unknown'};
const manageEventState=event=>{
  const status=String(event.status||'').toLowerCase();
  const roles=event.roles||[],capacity=roles.reduce((sum,role)=>sum+Number(role.capacity||0),0),assigned=roles.reduce((sum,role)=>sum+Number(role.assigned||0),0),open=Math.max(0,capacity-assigned);
  if(status==='completed')return {label:'Completed',tone:'complete',open};
  if(status==='cancelled')return {label:'Cancelled',tone:'cancelled',open};
  if(open===0&&capacity)return {label:'Fully staffed',tone:'ready',open};
  return {label:open===1?'1 place to fill':open+' places to fill',tone:open<=2?'attention':'open',open};
};
function manageEventCard(event){
  const stateInfo=manageEventState(event),started=Date.parse(event.startsAt||event.starts_at)<=Date.now(),completed=String(event.status||'').toLowerCase()==='completed',canRateSupervisor=completed&&event.supervisorId&&Number(event.supervisorId)!==Number(state.user?.id);
  const actions='<div class="manage-event-actions"><button class="action" data-manage-roster="'+event.id+'">Roster</button><button class="action outline" data-manage-event="'+event.id+'">Event details</button>'+(completed?'<button class="action outline" data-manage-rate="'+event.id+'">Rate crew</button>'+(canRateSupervisor?'<button class="action outline" data-manage-rate-supervisor="'+event.id+'">Rate supervisor</button>':''):started?'<button class="action outline" data-manage-complete="'+event.id+'">Complete event</button>':'')+'</div>';
  return '<article class="manage-event-card"><header class="event-card-header">'+eventCardHeading(event,'<span class="eyebrow">EVENT</span><h3 class="event-card-title">'+manageEscape(event.title)+'</h3><p>'+manageDate(event.startsAt||event.starts_at)+' · '+manageEscape(event.venue||'Venue to be confirmed')+'</p>')+'<span class="manage-event-status '+stateInfo.tone+'">'+stateInfo.label+'</span></header><div class="manage-event-roles">'+(event.roles||[]).map(role=>'<span>'+manageEscape(role.title)+' <small>Tier '+role.tier+' · '+Math.max(0,Number(role.capacity||0)-Number(role.assigned||0))+' open</small></span>').join('')+'</div>'+actions+'</article>';
}
function manageStaffCard(member){
  const status=String(member.status||'').toLowerCase(),statusLabel=manageStaffStatusLabel(status);
  return '<article class="manage-staff-card" data-manage-staff-profile="'+member.id+'" tabindex="0" role="button" aria-label="Open '+manageEscape(member.name)+' '+manageEscape(member.surname)+' staff profile"><div class="manage-staff-main"><b>'+manageEscape(member.name)+' '+manageEscape(member.surname)+'</b><span>Tier '+manageEscape(member.tier)+' · '+manageEscape(member.region||'Profile incomplete')+'</span><small>'+manageEscape(member.email||'')+' · '+manageEscape(member.shifts||0)+' confirmed shift'+(Number(member.shifts||0)===1?'':'s')+'</small></div><div class="manage-staff-meta"><span class="manage-staff-status '+manageStaffStatusClass(status)+'">'+manageEscape(statusLabel)+'</span><small>'+manageEscape(member.rating??'—')+' avg rating</small></div><span class="manage-staff-open">View profile <i>›</i></span></article>';
}
const manageStaffInitials=member=>(String(member.name||'').slice(0,1)+String(member.surname||'').slice(0,1)).toUpperCase()||'TC';
async function openManagedStaffProfile(member){
  try{
    const profile=await api('/api/supervisor/users/'+member.id+'/history'),staff=profile.staff||member,shifts=profile.shifts||[],status=String(staff.status||'').toLowerCase(),statusLabel=manageStaffStatusLabel(staff.status),completed=shifts.filter(shift=>String(shift.event_status||'').toLowerCase()==='completed');
    const rating=staff.rating??member.rating??'—',name=manageEscape(staff.name)+' '+manageEscape(staff.surname);
    const nextShift=shifts.filter(shift=>['open','closed'].includes(shift.event_status)&&Date.parse(shift.starts_at)>=Date.now())
      .sort((a,b)=>Date.parse(a.starts_at)-Date.parse(b.starts_at))[0];
    const message=nextShift?eventContactMessage(staff.name,nextShift.title,nextShift.starts_at):troopcloudContactMessage(staff.name);
    const contact=contactButtons(staff.mobile,message);
    const history=shifts.length?shifts.map(shift=>'<article class="manage-profile-shift"><div><b>'+manageEscape(shift.title)+'</b><span>'+manageDate(shift.starts_at)+' · '+manageEscape(shift.role_title||'Crew')+'</span><small>'+manageEscape(shiftStatusLabel(shift.attendance_status,'Attendance not recorded'))+'</small></div>'+(String(shift.event_status).toLowerCase()==='completed'?'<button class="action outline" data-manage-rate-event="'+shift.event_id+'">Rate performance</button>':'<span class="manage-shift-state">'+manageEscape(shiftStatusLabel(shift.assignment_status||'confirmed'))+'</span>')+'</article>').join(''):'<div class="manage-empty"><b>No confirmed shifts yet</b><span>Shift history will appear here once this staff member is allocated.</span></div>';
    const deleteSection=profile.canDeleteStaff?'<section class="manage-block manage-danger-zone"><div class="manage-block-head"><div><h3>Remove staff account</h3><p>Permanently removes this person&#39;s profile, shifts, messages, documents and sign-in access. This cannot be undone.</p></div></div><div id="manageDeleteAccount"><button class="action outline manage-danger-trigger" id="showDeleteStaff">Remove account</button></div></section>':'';
    shell('<section class="section manage-workspace manage-staff-profile-page"><button class="back" id="backToManage">← Back to Manage</button><header class="manage-profile-head"><div class="manage-profile-avatar">'+manageStaffInitials(staff)+'</div><div><span class="eyebrow">STAFF PROFILE</span><h2>'+name+'</h2><p>'+manageEscape(staff.email||'')+(staff.mobile?' · '+manageEscape(staff.mobile):'')+'</p>'+(contact?'<div class="manage-profile-contact">'+contact+'</div>':'')+'</div><span class="manage-staff-status '+manageStaffStatusClass(status)+'">'+manageEscape(statusLabel)+'</span></header><div class="manage-profile-metrics"><div><b>Tier '+manageEscape(staff.tier)+'</b><span>Current eligibility</span></div><div><b>'+manageEscape(staff.shifts??member.shifts??0)+'</b><span>Confirmed shifts</span></div><div><b>'+Number(staff.late_cancellations||0)+'</b><span>Late cancellations</span></div><div><b>'+manageEscape(rating)+'</b><span>Average rating</span></div><div><b>'+manageEscape(staff.region||'—')+'</b><span>Location</span></div></div><section class="manage-block manage-profile-section"><div class="manage-block-head"><div><h3>Account controls</h3><p>Update eligibility or restrict access without losing the staff record.</p></div></div><div class="manage-profile-controls"><form id="manageStaffTierForm"><label><span>Staff tier</span><select name="tier" aria-describedby="manageStaffTierSummary">'+tierOptions(staff.tier)+'</select></label><p class="muted" id="manageStaffTierSummary">'+manageEscape(TIER_INFO[Number(staff.tier)]?.summary||'')+'</p><button class="action" type="submit">Save tier</button></form><div class="manage-profile-access"><div><b>'+ (status==='disabled'?'Account is inactive':'Account is active')+'</b><span>'+ (status==='disabled'?'This person cannot sign in or receive push notifications.':'They can sign in, request shifts and receive updates.')+'</span></div><button class="action outline" id="manageStaffStatusAction">'+(status==='disabled'?'Reactivate account':'Deactivate account')+'</button></div></div></section><section class="manage-block manage-profile-section"><div class="manage-block-head"><div><h3>Performance &amp; ratings</h3><p>Ratings are recorded against completed events for a fair, auditable history.</p></div></div><div class="manage-profile-history">'+history+'</div></section>'+deleteSection+'</section>');
    document.querySelector('#backToManage').onclick=supervisor;
    document.querySelector('#manageStaffTierForm select[name="tier"]').onchange=event=>{
      document.querySelector('#manageStaffTierSummary').textContent=TIER_INFO[Number(event.target.value)]?.summary||'';
    };
    document.querySelector('#manageStaffTierForm').onsubmit=async event=>{
      event.preventDefault();
      const form=event.currentTarget,tier=Number(new FormData(form).get('tier')),button=form.querySelector('button');
      button.disabled=true;
      try{
        await api('/api/supervisor/users/'+staff.id+'/tier','POST',{tier});
        notice('Tier changed.');
        await openManagedStaffProfile({...staff,tier});
      }catch(error){
        notice(error.message);
        button.disabled=false;
      }
    };
    document.querySelector('#manageStaffStatusAction').onclick=async()=>{const button=document.querySelector('#manageStaffStatusAction'),next=status==='disabled'?'active':'disabled';button.disabled=true;try{await api('/api/supervisor/users/'+staff.id+'/status','POST',{status:next});notice(next==='active'?'Staff account reactivated.':'Staff account deactivated.');await openManagedStaffProfile({...staff,status:next})}catch(error){notice(error.message);button.disabled=false}};
    document.querySelectorAll('[data-manage-rate-event]').forEach(button=>button.onclick=()=>saveRating(button.dataset.manageRateEvent,staff.id));
    const deleteButton=document.querySelector('#showDeleteStaff');
    let deleting=false;
    if(deleteButton)deleteButton.onclick=async()=>{
      if(deleting)return;
      deleting=true;
      try{
        const confirmation=await tcPrompt('Type REMOVE to permanently delete '+staff.name+' '+staff.surname+'.',{
          title:'Remove staff account',inputLabel:'Type REMOVE to confirm',confirmLabel:'Continue',danger:true
        });
        if(confirmation===null)return;
        if(confirmation.trim()!=='REMOVE'){notice('Type REMOVE to confirm permanent deletion.');return}
        const mfaCode=await mfaCodeFor('Confirm permanent deletion with your authenticator or an unused recovery code.');
        if(mfaCode===null||!deleteButton.isConnected)return;
        deleteButton.disabled=true;
        await api('/api/supervisor/users/'+staff.id,'DELETE',{mfaCode});
        notice('Staff account permanently removed.');
        supervisor();
      }catch(error){
        notice(error.message);
      }finally{
        deleting=false;
        if(deleteButton.isConnected)deleteButton.disabled=false;
      }
    };
  }catch(error){notice(error.message);supervisor()}
}
function supervisor(){if(state.user?.role!=='supervisor'){state.view='home';shell('<section class="section"><h2>Supervisor tools</h2><div class="panel"><p class="muted">These tools are available only to approved supervisors.</p></div></section>');return}return buildManageWorkspace()}
async function buildManageWorkspace(){
  try{
    const [pendingData,staffData]=await Promise.all([api('/api/supervisor/pending'),api('/api/supervisor/staff')]);
    state.view='supervisor';
    const pending=pendingData.users||[],staff=staffData.staff||[],events=state.events||[],regions=[...new Set(staff.map(member=>member.region).filter(Boolean))].sort();
    const approvalRows=pending.map(member=>'<article class="manage-approval"><div><b>'+manageEscape(member.name)+' '+manageEscape(member.surname)+'</b><span>'+manageEscape(member.email)+' · '+manageEscape(member.mobile||'No mobile number')+'</span></div><button class="action" data-manage-approve="'+member.id+'">Approve</button><button class="action outline" data-manage-decline="'+member.id+'">Decline</button></article>').join('');
    const byNewest=(a,b)=>Date.parse(b.startsAt||b.starts_at||0)-Date.parse(a.startsAt||a.starts_at||0);
    const liveEvents=events.filter(event=>!['completed','cancelled'].includes(String(event.status||'').toLowerCase())).sort((a,b)=>Date.parse(a.startsAt||a.starts_at||0)-Date.parse(b.startsAt||b.starts_at||0));
    const completedEvents=events.filter(event=>String(event.status||'').toLowerCase()==='completed').sort(byNewest);
    const cancelledEvents=events.filter(event=>String(event.status||'').toLowerCase()==='cancelled').sort(byNewest);
    const eventFocus='<section class="manage-block manage-event-focus"><div class="manage-block-head"><div><span class="eyebrow">EVENT FOCUS</span><h3>Live &amp; upcoming events</h3><p>Events that still need a staffing or on-the-day decision.</p></div><span class="manage-count">'+liveEvents.length+'</span></div><div class="manage-event-grid">'+(liveEvents.map(manageEventCard).join('')||'<div class="manage-empty"><b>No live or upcoming events</b><span>New events will appear here while they need attention.</span></div>')+'</div></section><details class="manage-event-archive"><summary><span><b>Completed events</b><small>'+completedEvents.length+' event'+(completedEvents.length===1?'':'s')+' ready for records and crew ratings</small></span><i>⌄</i></summary><div class="manage-event-archive-body"><div class="manage-event-grid">'+(completedEvents.map(manageEventCard).join('')||'<div class="manage-empty"><b>No completed events yet</b><span>Completed events are kept here for ratings and historical reference.</span></div>')+'</div></div></details>'+(cancelledEvents.length?'<details class="manage-event-archive manage-cancelled-archive"><summary><span><b>Cancelled events</b><small>'+cancelledEvents.length+' archived event'+(cancelledEvents.length===1?'':'s')+'</small></span><i>⌄</i></summary><div class="manage-event-archive-body"><div class="manage-event-grid">'+cancelledEvents.map(manageEventCard).join('')+'</div></div></details>':'');
    shell('<section class="section manage-workspace"><header class="manage-workspace-head"><div><span class="eyebrow">SUPERVISOR WORKSPACE</span><h2>Manage crew &amp; events</h2><p>Prioritise approvals, then manage each event and your wider team.</p></div><div class="manage-header-controls"><div class="manage-summary"><span><b>'+pending.length+'</b> pending</span><span><b>'+events.length+'</b> events</span><span><b>'+staff.length+'</b> staff</span></div><div class="manage-header-actions"><button class="action outline" type="button" id="manageOperations">Operations centre</button>'+supervisorIncidentsButton()+'</div></div></header><section class="manage-block manage-approvals-block"><div class="manage-block-head"><div><h3>Staff approvals</h3><p>New registrations waiting for a decision.</p></div><span class="manage-count">'+pending.length+'</span></div><div class="manage-approval-list">'+(approvalRows||'<div class="manage-empty"><b>All caught up</b><span>No staff are waiting for approval.</span></div>')+'</div></section>'+eventFocus+'<details class="manage-staff-directory" id="manageStaffDirectory"><summary><span><b>Staff directory</b><small>Search and manage '+staff.length+' staff member'+(staff.length===1?'':'s')+'</small></span><i>⌄</i></summary><div class="manage-staff-tools"><label class="manage-search"><span>Search staff</span><input id="manageStaffSearch" type="search" placeholder="Name, email, city or tier"></label><label><span>Tier</span><select id="manageStaffTier"><option value="">All tiers</option>'+tierOptions()+'</select></label><label><span>Location</span><select id="manageStaffRegion"><option value="">All locations</option>'+regions.map(region=>'<option value="'+manageEscape(region)+'">'+manageEscape(region)+'</option>').join('')+'</select></label><label><span>Status</span><select id="manageStaffStatus"><option value="">All staff</option><option value="active">Active</option><option value="disabled">Disabled</option></select></label></div><div id="manageStaffResults"></div></details></section>');
    root.querySelector('#manageOperations').onclick=operationsCentre;
    bindSupervisorIncidents(supervisor,'Back to Manage');
    if(pending.length||pendingData.hasShiftRequests){
      offerPushPrompt(document.querySelector('.manage-approvals-block'),'Get an alert when a staff member requests a shift or registers.');
    }
    let visible=12;
    const renderStaff=()=>{
      const query=(document.querySelector('#manageStaffSearch')?.value||'').trim().toLowerCase(),tier=document.querySelector('#manageStaffTier')?.value||'',region=document.querySelector('#manageStaffRegion')?.value||'',status=document.querySelector('#manageStaffStatus')?.value||'';
      const matched=staff.filter(member=>{
        const haystack=[member.name,member.surname,member.email,member.region,'tier '+member.tier].join(' ').toLowerCase();
        return (!query||haystack.includes(query))&&(!tier||String(member.tier)===tier)&&(!region||member.region===region)&&(!status||String(member.status||'active')===status);
      });
      const shown=matched.slice(0,visible);
      document.querySelector('#manageStaffResults').innerHTML='<div class="manage-staff-results-head"><span>'+matched.length+' result'+(matched.length===1?'':'s')+'</span></div><div class="manage-staff-list">'+(shown.map(manageStaffCard).join('')||'<div class="manage-empty"><b>No matching staff</b><span>Try changing your search or filters.</span></div>')+'</div>'+(matched.length>shown.length?'<button class="action outline manage-load-more" id="manageLoadMore">Show more staff</button>':'');
      bindStaffActions();
      document.querySelector('#manageLoadMore')?.addEventListener('click',()=>{visible+=12;renderStaff()});
    };
    const bindStaffActions=()=>{
      document.querySelectorAll('[data-manage-staff-profile]').forEach(card=>{
        const member=staff.find(item=>String(item.id)===String(card.dataset.manageStaffProfile));
        card.onclick=()=>member&&openManagedStaffProfile(member);
        card.onkeydown=event=>{if((event.key==='Enter'||event.key===' ')&&member){event.preventDefault();openManagedStaffProfile(member)}};
      });
    };
    document.querySelectorAll('[data-manage-approve]').forEach(button=>button.onclick=()=>approve(button.dataset.manageApprove));
    document.querySelectorAll('[data-manage-decline]').forEach(button=>button.onclick=()=>declinePendingStaff(button.dataset.manageDecline));
    document.querySelectorAll('[data-manage-roster]').forEach(button=>button.onclick=()=>showRoster(button.dataset.manageRoster));
    document.querySelectorAll('[data-manage-event]').forEach(button=>button.onclick=()=>eventDetails(button.dataset.manageEvent));
    document.querySelectorAll('[data-manage-rate]').forEach(button=>button.onclick=()=>rateStaff(button.dataset.manageRate));
    document.querySelectorAll('[data-manage-rate-supervisor]').forEach(button=>button.onclick=()=>{if(typeof supervisorFeedbackForm==='function')supervisorFeedbackForm(button.dataset.manageRateSupervisor)});
    document.querySelectorAll('[data-manage-complete]').forEach(button=>button.onclick=()=>completeEvent(button.dataset.manageComplete));
    ['#manageStaffSearch','#manageStaffTier','#manageStaffRegion','#manageStaffStatus'].forEach(selector=>document.querySelector(selector)?.addEventListener(selector==='#manageStaffSearch'?'input':'change',()=>{visible=12;renderStaff()}));
    document.querySelector('#manageStaffDirectory').addEventListener('toggle',event=>{if(event.currentTarget.open&&!event.currentTarget.dataset.loaded){event.currentTarget.dataset.loaded='true';renderStaff()}});
  }catch(error){notice(error.message)}
}

/* Supervisors receive only anonymous event feedback; staff performance remains a separate system. */
async function profileDashboard(){
  if(state.user?.role!=='supervisor')return troopcloudStaffProfileDashboard();
  try{
    const data=await api('/api/profile'),profile=data.profile||{},feedback=data.supervisorFeedback||{},average=feedback.average??null,responses=Number(feedback.responses||0),photoUrl='/api/profile/photo?x='+Date.now();
    const photo='<div class="profile-photo-control"><button type="button" class="profile-photo-view" id="openProfilePhoto" aria-label="View profile photo"><img class="profile-photo" src="'+photoUrl+'" alt="Profile photo for '+manageEscape(state.user.name)+'"></button><button type="button" class="profile-photo-tools" id="profilePhotoTools" aria-expanded="false" aria-controls="profilePhotoMenu" aria-label="Edit profile photo"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m14.7 4.1 5.2 5.2M4 20l4.2-1.1L19.9 7.2a2 2 0 0 0 0-2.8l-.3-.3a2 2 0 0 0-2.8 0L5.1 15.8 4 20Z"/><path d="m12.3 6.8 4.9 4.9"/></svg></button><div class="profile-photo-menu" id="profilePhotoMenu" hidden><label class="profile-photo-menu-item">Change photo<input id="changeProfilePhoto" type="file" accept="image/jpeg,image/png,image/webp"></label><button type="button" class="profile-photo-menu-item danger" id="removeProfilePhoto">Remove photo</button></div></div>';
    const managed=(state.events||[]).filter(event=>Number(event.supervisorId)===Number(state.user.id)&&!['completed','cancelled'].includes(String(event.status||'').toLowerCase())).sort((a,b)=>Date.parse(a.startsAt||0)-Date.parse(b.startsAt||0));
    const managedRows=managed.map(event=>'<div class="shift"><div><strong>'+manageEscape(event.title)+'</strong><span>'+manageDate(event.startsAt)+' · '+manageEscape(event.venue||'Venue to be confirmed')+'</span></div><button class="action outline" data-profile-event="'+event.id+'">Open event</button></div>').join('')||'<p class="muted">No live or upcoming events are assigned to you.</p>';
    shell('<button class="back" id="back">← Back to events</button><section class="form-page supervisor-profile-dashboard"><div class="profile-heading">'+photo+'<div><h1>My profile</h1><p>'+manageEscape(state.user.name)+' '+manageEscape(state.user.surname)+' · Supervisor Level</p><small class="profile-photo-hint">Tap your photo to view · use the brush to edit</small></div></div><section class="form-section supervisor-feedback-summary"><span class="eyebrow">LEADERSHIP FEEDBACK</span><h2>Leadership rating</h2><p class="supervisor-rating-value">'+(average===null?'—':manageEscape(Number(average).toFixed(1))+' / 5')+'</p><p class="supervisor-rating-label">'+manageEscape(manageLeadershipLabel(average))+'</p><p class="muted">'+(responses?responses+' anonymous response'+(responses===1?'':'s')+' from completed events.':'Feedback will appear after crew submit it for a completed event.')+'</p><p class="supervisor-rating-note">Only staff who worked the event, or another signed-in supervisor, can submit this feedback. You cannot rate yourself.</p></section><section class="form-section"><h2>My live events</h2>'+managedRows+'</section><section class="form-section profile-appearance"><h2>Appearance</h2><p class="muted">Choose how TroopCloud looks on this device.</p><div class="theme-picker" role="group" aria-label="Colour mode"><button type="button" class="theme-option '+(themePreference()==='dark'?'selected':'')+'" data-theme-preference="dark" aria-pressed="'+(themePreference()==='dark'?'true':'false')+'"><span aria-hidden="true">◐</span>Dark</button><button type="button" class="theme-option '+(themePreference()==='light'?'selected':'')+'" data-theme-preference="light" aria-pressed="'+(themePreference()==='light'?'true':'false')+'"><span aria-hidden="true">☼</span>Light</button><button type="button" class="theme-option '+(themePreference()==='system'?'selected':'')+'" data-theme-preference="system" aria-pressed="'+(themePreference()==='system'?'true':'false')+'"><span aria-hidden="true">◌</span>Device</button></div></section><button class="action outline" id="editProfile">Update profile details</button>'+notificationSettings()+profileDocumentsSection()+'</section>');
    mountNotificationSettings();
    document.querySelector('#manageDocuments').onclick=documentManager;
    document.querySelector('#back').onclick=home;
    document.querySelector('#editProfile').onclick=()=>manageProfile(profile);
    document.querySelectorAll('[data-profile-event]').forEach(button=>button.onclick=()=>eventDetails(button.dataset.profileEvent));
    document.querySelectorAll('[data-theme-preference]').forEach(button=>button.onclick=event=>{setThemePreference(button.dataset.themePreference);event.currentTarget.blur()});
    const tools=document.querySelector('#profilePhotoTools'),menu=document.querySelector('#profilePhotoMenu'),closeMenu=()=>{menu.hidden=true;tools.setAttribute('aria-expanded','false')};
    tools.onclick=event=>{event.stopPropagation();const open=menu.hidden;menu.hidden=!open;tools.setAttribute('aria-expanded',String(open))};
    setTimeout(()=>document.addEventListener('click',event=>{if(!menu.hidden&&!event.target.closest('.profile-photo-control'))closeMenu()},{once:false}),0);
    document.querySelector('#openProfilePhoto').onclick=()=>{const viewer=document.createElement('section');viewer.className='profile-photo-viewer';viewer.setAttribute('role','dialog');viewer.setAttribute('aria-modal','true');viewer.setAttribute('aria-label','Profile photo');viewer.innerHTML='<button type="button" class="profile-photo-viewer-close" aria-label="Close photo">×</button><img src="'+photoUrl+'" alt="Profile photo for '+manageEscape(state.user.name)+'">';const close=()=>viewer.remove();viewer.querySelector('button').onclick=close;viewer.onclick=event=>{if(event.target===viewer)close()};document.body.append(viewer)};
    document.querySelector('#changeProfilePhoto').onchange=async event=>{const file=event.target.files?.[0];if(!file)return;closeMenu();const form=new FormData();form.set('image',file);try{const res=await fetch('/api/profile/photo',{method:'POST',body:form}),out=await res.json();if(!res.ok)throw new Error(out.error||'Could not update profile photo.');notice('Profile picture updated.');profileDashboard()}catch(error){notice(error.message||'Could not update profile photo.')}};
    document.querySelector('#removeProfilePhoto').onclick=async()=>{if(!await tcConfirm('Your initials will be shown instead.',{title:'Remove profile photo',confirmLabel:'Remove photo',danger:true}))return;closeMenu();try{const out=await api('/api/profile/photo','DELETE');if(!out.ok)throw new Error('Could not remove profile photo.');notice('Profile picture removed.');profileDashboard()}catch(error){notice(error.message||'Could not remove profile photo.')}};
  }catch(error){notice(error.message)}
}
