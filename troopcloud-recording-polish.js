/* Recording-confirmed display refinements. Does not alter navigation or app data. */
(()=>{
  const root=document.querySelector('#app');
  const statuses={
    requested:['Awaiting approval','is-pending'],
    pending:['Awaiting approval','is-pending'],
    confirmed:['Confirmed',''],
    declined:['Declined','is-cancelled'],
    cancelled:['Cancelled','is-cancelled']
  };
  const friendlyDate=value=>value.replace(/(\d{4})[/-](\d{1,2})[/-](\d{1,2}),?\s+(\d{1,2}):(\d{2})(?::\d{2})?/,(match,year,month,day,hour,minute)=>{
    const date=new Date(Number(year),Number(month)-1,Number(day),Number(hour),Number(minute));
    if(Number.isNaN(date.getTime()))return match;
    return date.toLocaleString('en-ZA',{weekday:'short',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});
  });
  const styleStatus=node=>{
    const raw=node.textContent.trim().toLowerCase();
    if(!statuses[raw]||node.dataset.tcStatus)return;
    const [label,tone]=statuses[raw];
    node.dataset.tcStatus='true';
    node.textContent=label;
    node.classList.add('tc-status-chip');
    if(tone)node.classList.add(tone);
  };
  const requestReason=button=>{
    if(!button.disabled)return;
    const event=state?.events?.find(item=>String(item.id)===String(button.dataset.event));
    const role=button.closest('.role');
    const current=String(event?.myStatus||'').toLowerCase();
    const tier=Number(role?.querySelector('strong')?.textContent.match(/Tier\s+(\d+)/)?.[1]||0);
    const places=role?.querySelector('small')?.textContent.match(/(\d+) of (\d+) places open/);
    let reason=current==='requested'?'Request pending':current==='confirmed'?'You’re confirmed':current==='cancelled'?'Event unavailable':tier>Number(state?.user?.tier||0)?'Needs '+tierLabel(tier):places&&Number(places[1])===0?'Role full':'Unavailable';
    let label=role?.querySelector('.tc-role-why');
    if(!label&&role){label=document.createElement('small');label.className='tc-role-why';button.insertAdjacentElement('beforebegin',label)}
    if(label)label.textContent=reason;
  };
  const refresh=()=>{
    root.querySelectorAll('.shift>div>span').forEach(node=>{
      if(node.dataset.tcFriendly)return;
      const next=friendlyDate(node.textContent);
      if(next!==node.textContent){node.textContent=next;node.dataset.tcFriendly='true';node.classList.add('tc-friendly-date')}
    });
    root.querySelectorAll('.shift > span').forEach(node=>{
      if(node.children.length===0)styleStatus(node);
      node.querySelectorAll('small').forEach(styleStatus);
    });
    root.querySelectorAll('.event-upcoming [data-join]').forEach(requestReason);
  };
  let queued=false;
  const schedule=()=>{if(queued)return;queued=true;requestAnimationFrame(()=>{queued=false;refresh()})};
  new MutationObserver(schedule).observe(root,{childList:true,subtree:true});
  refresh();
})();
