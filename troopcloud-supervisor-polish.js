/* Small visual and interaction enhancements; leaves the existing screens and floating updates cloud intact. */
function passwordControls(){
  for(const input of document.querySelectorAll('input[type="password"]')){
    if(input.dataset.tcEye)continue;
    const label=input.closest('label');
    if(!label)continue;
    const existing=input.closest('.password-entry')?.querySelector('.password-visibility');
    const toggle=existing||document.createElement('button');
    if(!existing){
      label.classList.add('tc-password-label');
      toggle.className='tc-password-eye';
      input.insertAdjacentElement('afterend',toggle);
    }
    input.dataset.tcEye='true';
    toggle.type='button';
    toggle.setAttribute('aria-label','Show password');
    toggle.setAttribute('aria-pressed','false');
    toggle.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2.5 12s3.3-6 9.5-6 9.5 6 9.5 6-3.3 6-9.5 6-9.5-6-9.5-6Z"/><circle cx="12" cy="12" r="2.8"/></svg>';
    toggle.onclick=()=>{
      const show=input.type==='password';
      input.type=show?'text':'password';
      toggle.setAttribute('aria-label',show?'Hide password':'Show password');
      toggle.setAttribute('aria-pressed',String(show));
      toggle.classList.toggle('showing',show);
    };
  }
  const login=document.querySelector('#loginForm');
  if(login&&!login.querySelector('.tc-lock-note')){
    const note=document.createElement('p');
    note.className='tc-lock-note';
    note.textContent='For your security, sign-in is temporarily locked after repeated failed attempts.';
    login.querySelector('button.action')?.insertAdjacentElement('afterend',note);
  }
}
function enhanceEvents(scope){scope.querySelectorAll('.event-upcoming .role').forEach(role=>{const button=role.querySelector('[data-join],[data-role-tier-info]'),strong=role.querySelector('strong'),small=role.querySelector('small');if(!button||button.dataset.tcPolished)return;button.dataset.tcPolished='true';const isSupervisor=state.user?.role==='supervisor',text=small?.textContent||'',match=text.match(/(\d+) of (\d+) places open/),tier=Number((strong?.textContent||'').match(/Tier (\d+)/)?.[1]||0);if(match){const open=Number(match[1]),total=Number(match[2]),filled=Math.max(0,total-open),tone=open===0?'full':open===1?'almost':'open',meter=document.createElement('div');meter.className='tc-capacity '+tone;meter.innerHTML='<i><span style="width:'+Math.round((filled/Math.max(total,1))*100)+'%"></span></i><b>'+(open===0?'Full':open===1?'Almost full':'Open')+'</b>';small?.insertAdjacentElement('afterend',meter)}if(isSupervisor){button.remove();return}if(button.disabled){const why=document.createElement('small');why.className='tc-role-why';why.textContent=tier>Number(state.user?.tier||0)?'Needs Tier '+tier:(match&&Number(match[1])===0?'Role full':'Unavailable');button.insertAdjacentElement('beforebegin',why)}})}
