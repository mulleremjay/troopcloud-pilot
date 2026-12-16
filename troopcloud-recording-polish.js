/* Recording-confirmed display refinements. Does not alter navigation or app data. */
function polishRenderedShifts(scope){
  const tones=new Map([
    ['requested','is-pending'],['pending','is-pending'],['standby','is-pending'],
    ['confirmed',''],['declined','is-cancelled'],['cancelled','is-cancelled']
  ]);
  const friendlyDate=value=>value.replace(/(\d{4})[/-](\d{1,2})[/-](\d{1,2}),?\s+(\d{1,2}):(\d{2})(?::\d{2})?/,(match,year,month,day,hour,minute)=>{
    const date=new Date(Number(year),Number(month)-1,Number(day),Number(hour),Number(minute));
    if(Number.isNaN(date.getTime()))return match;
    return date.toLocaleString('en-ZA',{weekday:'short',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});
  });
  const styleStatus=node=>{
    const raw=node.textContent.trim().toLowerCase();
    if(!tones.has(raw)||node.dataset.tcStatus)return;
    const tone=tones.get(raw);
    node.dataset.tcStatus='true';
    node.textContent=shiftStatusLabel(raw);
    node.classList.add('tc-status-chip');
    if(tone)node.classList.add(tone);
  };
  scope.querySelectorAll('.shift>div>span').forEach(node=>{
    if(node.dataset.tcFriendly)return;
    const next=friendlyDate(node.textContent);
    if(next!==node.textContent){node.textContent=next;node.dataset.tcFriendly='true';node.classList.add('tc-friendly-date')}
  });
  scope.querySelectorAll('.shift > span').forEach(node=>{
    if(node.children.length===0)styleStatus(node);
    node.querySelectorAll('small').forEach(styleStatus);
  });
}

function polishEventRequestReasons(scope){
  scope.querySelectorAll('[data-join]').forEach(button=>{
    if(!button.disabled)return;
    const event=state?.events?.find(item=>String(item.id)===String(button.dataset.event));
    const role=button.closest('.role');
    const current=String(event?.myStatus||'').toLowerCase();
    const tier=Number(role?.querySelector('strong')?.textContent.match(/Tier\s+(\d+)/)?.[1]||0);
    const places=role?.querySelector('small')?.textContent.match(/(\d+) of (\d+) places open/);
    const reason=current?shiftStatusLabel(current,'Unavailable'):tier>Number(state?.user?.tier||0)?'Needs Tier '+tier:places&&Number(places[1])===0?'Role full':'Unavailable';
    let label=role?.querySelector('.tc-role-why');
    if(!label&&role){label=document.createElement('small');label.className='tc-role-why';button.insertAdjacentElement('beforebegin',label)}
    if(label&&label.textContent!==reason)label.textContent=reason;
  });
}
