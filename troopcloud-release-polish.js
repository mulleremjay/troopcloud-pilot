/* Release-quality interaction guards: keep appearance changes in place and keep footer navigation consistent. */
(()=>{
  const valid=new Set(['dark','light','system']);
  const resolve=preference=>preference==='system'?(matchMedia('(prefers-color-scheme: light)').matches?'light':'dark'):preference;
  const apply=preference=>{
    const selected=valid.has(preference)?preference:'dark';
    try{localStorage.setItem('troopcloud_theme',selected)}catch{}
    const mode=resolve(selected);
    document.documentElement.dataset.theme=mode;
    document.documentElement.dataset.themePreference=selected;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content',mode==='light'?'#f6f9fd':'#071d49');
    document.querySelectorAll('[data-theme-preference]').forEach(option=>{
      const active=option.dataset.themePreference===selected;
      option.classList.toggle('selected',active);
      option.setAttribute('aria-pressed',String(active));
    });
  };

  /* Capture prevents the legacy profile handler from rebuilding the screen or showing a notice. */
  document.addEventListener('click',event=>{
    const option=event.target instanceof Element?event.target.closest('[data-theme-preference]'):null;
    if(!option)return;
    const preference=option.dataset.themePreference;
    if(!valid.has(preference))return;
    event.preventDefault();
    event.stopImmediatePropagation();
    apply(preference);
    option.blur();
  },true);

  const syncFooter=()=>{
    const privacy=document.querySelector('#footerPrivacyNotice');
    if(privacy&&!document.querySelector('#footerAbout')){
      const links=document.createElement('span');
      links.className='footer-links';
      privacy.before(links);
      links.append(privacy);
      const about=document.createElement('button');
      about.type='button';
      about.id='footerAbout';
      about.className='about-link';
      about.textContent='About TroopCloud';
      about.addEventListener('click',()=>window.about?.());
      links.append(about);
    }
    document.querySelector('#aboutLink')?.remove();
  };
  new MutationObserver(syncFooter).observe(document.body,{childList:true,subtree:true});
  syncFooter();
})();
