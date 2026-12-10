/* Scalable supervisor workspace. Keeps existing operations and action handlers. */
const manageEscape=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const manageDate=value=>{const date=new Date(value);return Number.isNaN(date.getTime())?'Date to be confirmed':date.toLocaleString('en-ZA',{weekday:'short',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})};
const manageEventState=event=>{
  const status=String(event.status||'').toLowerCase();
  const roles=event.roles||[],capacity=roles.reduce((sum,role)=>sum+Number(role.capacity||0),0),assigned=roles.reduce((sum,role)=>sum+Number(role.assigned||0),0),open=Math.max(0,capacity-assigned);
  if(status==='completed')return {label:'Completed',tone:'complete',open};
  if(status==='cancelled')return {label:'Cancelled',tone:'cancelled',open};
  if(open===0&&capacity)return {label:'Fully staffed',tone:'ready',open};
  return {label:open===1?'1 place to fill':open+' places to fill',tone:open<=2?'attention':'open',open};
};
function manageEventCard(event){
  const stateInfo=manageEventState(event),started=Date.parse(event.startsAt||event.starts_at)<=Date.now(),completed=String(event.status||'').toLowerCase()==='completed';
  const actions='<div class="manage-event-actions"><button class="action" data-manage-roster="'+event.id+'">Roster</button><button class="action outline" data-manage-event="'+event.id+'">Event details</button>'+(completed?'<button class="action outline" data-manage-rate="'+event.id+'">Rate crew</button>':started?'<button class="action outline" data-manage-complete="'+event.id+'">Complete event</button>':'')+'</div>';
  return '<article class="manage-event-card"><header><div><span class="eyebrow">EVENT</span><h3>'+manageEscape(event.title)+'</h3><p>'+manageDate(event.startsAt||event.starts_at)+' · '+manageEscape(event.venue||'Venue to be confirmed')+'</p></div><span class="manage-event-status '+stateInfo.tone+'">'+stateInfo.label+'</span></header><div class="manage-event-roles">'+(event.roles||[]).map(role=>'<span>'+manageEscape(role.title)+' <small>Tier '+role.tier+' · '+Math.max(0,Number(role.capacity||0)-Number(role.assigned||0))+' open</small></span>').join('')+'</div>'+actions+'</article>';
}
function manageStaffCard(member){
  const status=String(member.status||'active').toLowerCase();
  return '<article class="manage-staff-card"><div class="manage-staff-main"><b>'+manageEscape(member.name)+' '+manageEscape(member.surname)+'</b><span>Tier '+manageEscape(member.tier)+' · '+manageEscape(member.region||'Profile incomplete')+'</span><small>'+manageEscape(member.email||'')+' · '+manageEscape(member.shifts||0)+' confirmed shift'+(Number(member.shifts||0)===1?'':'s')+'</small></div><div class="manage-staff-meta"><span class="manage-staff-status '+(status==='disabled'?'disabled':'')+'">'+(status==='disabled'?'Disabled':'Active')+'</span><small>'+manageEscape(member.rating??'—')+' avg rating</small></div><div class="manage-staff-actions"><button class="action outline" data-manage-tier="'+member.id+'">Set tier</button><button class="action outline" data-manage-status="'+member.id+'" data-current="'+manageEscape(member.status)+'">'+(status==='disabled'?'Reactivate':'Deactivate')+'</button></div></article>';
}
function supervisor(){if(state.user?.role!=='supervisor'){state.view='home';shell('<section class="section"><h2>Supervisor tools</h2><div class="panel"><p class="muted">These tools are available only to approved supervisors.</p></div></section>');return}return buildManageWorkspace()}
async function buildManageWorkspace(){
  try{
    const [pendingData,staffData]=await Promise.all([api('/api/supervisor/pending'),api('/api/supervisor/staff')]);
    state.view='supervisor';
    const pending=pendingData.users||[],staff=staffData.staff||[],events=state.events||[],regions=[...new Set(staff.map(member=>member.region).filter(Boolean))].sort();
    const approvalRows=pending.map(member=>'<article class="manage-approval"><div><b>'+manageEscape(member.name)+' '+manageEscape(member.surname)+'</b><span>'+manageEscape(member.email)+' · '+manageEscape(member.mobile||'No mobile number')+'</span></div><button class="action" data-manage-approve="'+member.id+'">Approve</button></article>').join('');
    shell('<section class="section manage-workspace"><header class="manage-workspace-head"><div><span class="eyebrow">SUPERVISOR WORKSPACE</span><h2>Manage crew &amp; events</h2><p>Prioritise approvals, then manage each event and your wider team.</p></div><div class="manage-summary"><span><b>'+pending.length+'</b> pending</span><span><b>'+events.length+'</b> events</span><span><b>'+staff.length+'</b> staff</span></div></header><section class="manage-block manage-approvals-block"><div class="manage-block-head"><div><h3>Staff approvals</h3><p>New registrations waiting for a decision.</p></div><span class="manage-count">'+pending.length+'</span></div><div class="manage-approval-list">'+(approvalRows||'<div class="manage-empty"><b>All caught up</b><span>No staff are waiting for approval.</span></div>')+'</div></section><section class="manage-block"><div class="manage-block-head"><div><h3>Event management</h3><p>Each event has its own staffing status and actions.</p></div></div><div class="manage-event-grid">'+(events.map(manageEventCard).join('')||'<div class="manage-empty"><b>No upcoming events</b><span>Create an event from Home to start building a crew.</span></div>')+'</div></section><details class="manage-staff-directory" id="manageStaffDirectory"><summary><span><b>Staff directory</b><small>Search and manage '+staff.length+' staff member'+(staff.length===1?'':'s')+'</small></span><i>⌄</i></summary><div class="manage-staff-tools"><label class="manage-search"><span>Search staff</span><input id="manageStaffSearch" type="search" placeholder="Name, email, city or tier"></label><label><span>Tier</span><select id="manageStaffTier"><option value="">All tiers</option><option value="1">Tier 1</option><option value="2">Tier 2</option><option value="3">Tier 3</option></select></label><label><span>Location</span><select id="manageStaffRegion"><option value="">All locations</option>'+regions.map(region=>'<option value="'+manageEscape(region)+'">'+manageEscape(region)+'</option>').join('')+'</select></label><label><span>Status</span><select id="manageStaffStatus"><option value="">All staff</option><option value="active">Active</option><option value="disabled">Disabled</option></select></label></div><div id="manageStaffResults"></div></details></section>');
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
      document.querySelectorAll('[data-manage-tier]').forEach(button=>button.onclick=()=>changeTier(button.dataset.manageTier));
      document.querySelectorAll('[data-manage-status]').forEach(button=>button.onclick=()=>changeStatus(button.dataset.manageStatus,button.dataset.current));
    };
    document.querySelectorAll('[data-manage-approve]').forEach(button=>button.onclick=()=>approve(button.dataset.manageApprove));
    document.querySelectorAll('[data-manage-roster]').forEach(button=>button.onclick=()=>showRoster(button.dataset.manageRoster));
    document.querySelectorAll('[data-manage-event]').forEach(button=>button.onclick=()=>eventDetails(button.dataset.manageEvent));
    document.querySelectorAll('[data-manage-rate]').forEach(button=>button.onclick=()=>rateStaff(button.dataset.manageRate));
    document.querySelectorAll('[data-manage-complete]').forEach(button=>button.onclick=()=>completeEvent(button.dataset.manageComplete));
    ['#manageStaffSearch','#manageStaffTier','#manageStaffRegion','#manageStaffStatus'].forEach(selector=>document.querySelector(selector)?.addEventListener(selector==='#manageStaffSearch'?'input':'change',()=>{visible=12;renderStaff()}));
    document.querySelector('#manageStaffDirectory').addEventListener('toggle',event=>{if(event.currentTarget.open&&!event.currentTarget.dataset.loaded){event.currentTarget.dataset.loaded='true';renderStaff()}});
  }catch(error){notice(error.message)}
}
