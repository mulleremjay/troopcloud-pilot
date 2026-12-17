/* Focused event-day tools. Kept separate so the existing interface remains untouched. */
const addShiftTools=(()=>{
  const escape=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const dayFormatter=new Intl.DateTimeFormat('en-CA',{timeZone:'Africa/Johannesburg',year:'numeric',month:'2-digit',day:'2-digit'});
  const day=value=>{
    if(!value)return '';
    const input=typeof value==='string'&&!value.includes('T')?value.replace(' ','T')+'Z':value;
    const date=new Date(input);
    if(!Number.isFinite(date.getTime()))return '';
    const parts=Object.fromEntries(dayFormatter.formatToParts(date).map(({type,value})=>[type,value]));
    return parts.year+'-'+parts.month+'-'+parts.day;
  };
  const currentLocation=()=>new Promise((resolve,reject)=>{if(!navigator.geolocation){reject(new Error('Location services are not available in this browser.'));return}navigator.geolocation.getCurrentPosition(position=>resolve({latitude:position.coords.latitude,longitude:position.coords.longitude,accuracy:position.coords.accuracy}),error=>{const message=error.code===1?'Location access is required for this venue check-in. Ask your supervisor to record your attendance if you cannot share it.':'We could not get a precise location. Please try again or ask your supervisor to record your attendance.';reject(new Error(message))},{enableHighAccuracy:true,maximumAge:0,timeout:12000})});
  const calendarFile=shift=>{const start=new Date(shift.starts_at),end=new Date(shift.ends_at),stamp=d=>d.toISOString().replace(/[-:]/g,'').replace(/\.\d{3}Z/,'Z'),clean=v=>String(v||'').replace(/[\r\n,;]/g,' '),ics='BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:troopcloud-'+shift.id+'@troopcloud\r\nDTSTAMP:'+stamp(new Date())+'\r\nDTSTART:'+stamp(start)+'\r\nDTEND:'+stamp(end)+'\r\nSUMMARY:'+clean(shift.title)+'\r\nLOCATION:'+clean(shift.venue)+'\r\nDESCRIPTION:Role: '+clean(shift.role_title)+'\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n',url=URL.createObjectURL(new Blob([ics],{type:'text/calendar;charset=utf-8'})),a=Object.assign(document.createElement('a'),{href:url,download:'troopcloud-'+clean(shift.title).replace(/[^a-z0-9]+/gi,'-').toLowerCase()+'.ics'});document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000)};
  async function showCalendar(){try{const data=await api('/api/calendar'),rows=(data.shifts||[]).map((s,i)=>'<article class="tc-schedule-row event-schedule-card">'+eventCardHeading(s,'<b class="event-card-title">'+escape(s.title)+'</b><p>'+escape(s.role_title)+' · '+new Date(s.starts_at).toLocaleString('en-ZA',{weekday:'short',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})+'</p><small>⌖ '+escape(s.venue)+'</small>')+(s.assignment_status==='confirmed'?'<button class="action outline" data-tc-calendar="'+i+'">Add to calendar</button>':'<span class="tc-pending">'+escape(shiftStatusLabel(s.assignment_status))+'</span>')+'</article>').join('')||'<p class="muted">Your shifts will appear here once you request or confirm them.</p>';window.__tcCalendar=data.shifts||[];shell('<button class="back" id="tcBack">← My shifts</button><section class="section tc-day"><span class="eyebrow">MY SCHEDULE</span><h2>Calendar</h2><p class="muted">Confirmed shifts can be added to your device calendar.</p><div class="tc-schedule-list">'+rows+'</div></section>');document.querySelector('#tcBack').onclick=myShifts;document.querySelectorAll('[data-tc-calendar]').forEach(b=>b.onclick=()=>calendarFile(window.__tcCalendar[Number(b.dataset.tcCalendar)]))}catch(e){notice(e.message)}}
  async function showToday(){try{
    const schedule=await api('/api/calendar?view=today'),today=day(Date.now());
    const todayShifts=(schedule.shifts||[]).filter(shift=>{
      if(shift.assignment_status!=='confirmed')return false;
      if(shift.checked_in_at&&!shift.checked_out_at)return true;
      const start=day(shift.starts_at),end=day(shift.ends_at);
      return Boolean(start&&end&&start<=today&&end>=today)||Boolean(shift.call_time&&day(shift.call_time)===today);
    });
    const cards=todayShifts.map(shift=>{
      const map=mapForEvent(shift),directions='<a class="action outline" target="_blank" rel="noopener noreferrer" href="'+escape(map.directions)+'">'+(map.embed?'Directions':'Open in Google Maps')+'</a>',call=shift.call_time?new Date(shift.call_time).toLocaleTimeString('en-ZA',{hour:'2-digit',minute:'2-digit'}):'Check event shifts',end=new Date(shift.ends_at),ends=end.toLocaleString('en-ZA',{weekday:'short',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'}),checkInClosed=shift.status==='completed'||Date.now()>=end.getTime(),supervisor=Number(shift.is_supervisor)===1,attendance=supervisor?'<span><small>CREW CHECK-IN</small><b>'+Number(shift.crew_checked_in||0)+' of '+Number(shift.crew_confirmed||0)+'</b></span>':'',attendanceRecorded=Boolean(shift.attendance_status),checkedIn=Boolean(shift.checked_in_at),checkedOut=Boolean(shift.checked_out_at),checkLabel=attendanceRecorded?shiftStatusLabel(shift.attendance_status,'Attendance recorded'):shift.checkin_required?'Verify location & check in':'Check in',supervisorContact=state.user.role==='staff'?contactButtons(shift.supervisor_mobile,eventContactMessage(shift.supervisor_name,shift.title,shift.starts_at),'Call supervisor'):'',staffDirections=directions+supervisorContact,staffActions=!attendanceRecorded?staffDirections+'<button class="action" data-tc-checkin="'+shift.id+'" data-tc-geofence="'+(shift.checkin_required?'yes':'no')+'"'+(checkInClosed?' disabled':'')+'>'+(checkInClosed?'Check-in closed':checkLabel)+'</button>':checkedIn&&!checkedOut?staffDirections+'<button class="action" data-tc-checkout="'+shift.id+'">Check out</button>':staffDirections+'<span>'+checkLabel+'</span>',actions=supervisor?directions+'<button class="action" data-tc-roster="'+shift.id+'">Open roster</button>':staffActions;
      return '<article class="tc-today-card'+(supervisor?' tc-supervisor-today':'')+'">'+eventCardHeading(shift,'<span class="eyebrow">TODAY · '+escape(supervisor?'EVENT SUPERVISOR':shift.role_title)+'</span><h2 class="event-card-title">'+escape(shift.title)+'</h2>')+'<div class="tc-today-info"><span><small>CALL TIME</small><b>'+call+'</b></span><span><small>ENDS</small><b>'+escape(ends)+'</b></span><span><small>VENUE</small><b>'+escape(shift.venue)+'</b></span>'+attendance+'</div><div class="tc-today-actions">'+actions+(!supervisor&&state.user.role==='staff'?reportIssueButton(shift.id,shift.title):'')+'</div></article>'
    }).join('')||'<article class="tc-empty"><span>✦</span><h2>No confirmed shift today</h2><p>Your event-day call sheet appears here when you are rostered.</p></article>';
    shell('<button class="back" id="tcBack">← My shifts</button><section class="section tc-day"><span class="eyebrow">EVENT DAY</span><h2>Today</h2><p class="muted">Your call time, venue and check-in.</p>'+cards+'</section>');
    document.querySelector('#tcBack').onclick=myShifts;
    bindReportIssue(showToday,'Back to Today');
    document.querySelectorAll('[data-tc-roster]').forEach(b=>b.onclick=()=>showRoster(Number(b.dataset.tcRoster)));
    document.querySelectorAll('[data-tc-checkin]').forEach(b=>b.onclick=async()=>{if(b.disabled)return;b.disabled=true;b.textContent='Checking in…';try{const location=b.dataset.tcGeofence==='yes'?await currentLocation():null;const result=await api('/api/events/'+b.dataset.tcCheckin+'/check-in','POST',location?{location}:{});notice(result.alreadyCheckedIn?'Your check-in is already recorded.':'You are '+(result.status==='late'?'checked in late':'checked in')+'. Your supervisor can see you are on site.');await showToday()}catch(e){b.disabled=false;b.textContent=b.dataset.tcGeofence==='yes'?'Verify location & check in':'Check in';notice(e.message)}});
    document.querySelectorAll('[data-tc-checkout]').forEach(button=>button.onclick=async()=>{
      if(button.disabled||!await tcConfirm('Check out now? This ends your working time for this event.',{
        title:'Check out',confirmLabel:'Check out'
      }))return;
      if(!button.isConnected||button.disabled)return;
      button.disabled=true;
      button.textContent='Checking out…';
      try{
        const result=await api('/api/events/'+button.dataset.tcCheckout+'/check-out','POST',{});
        const hours=result.hoursWorked==null?'':' Hours worked: '+Number(result.hoursWorked).toFixed(2)+'.';
        notice(result.alreadyCheckedOut?'Your check-out is already recorded.':'You are checked out.'+hours);
        await showToday();
      }catch(error){
        button.disabled=false;
        button.textContent='Check out';
        notice(error.message);
      }
    });
  }catch(e){notice(e.message)}}
  return function addShiftTools(title){const tools=document.createElement('div');tools.id='tcShiftTools';tools.className='tc-shift-tools';tools.innerHTML='<button class="action outline" id="tcToday">Today</button><button class="action" id="tcCalendar">Calendar</button>';title.insertAdjacentElement('afterend',tools);document.querySelector('#tcToday').onclick=showToday;document.querySelector('#tcCalendar').onclick=showCalendar};
})();
