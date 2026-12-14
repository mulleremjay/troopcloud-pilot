/* Release interaction guards: bind appearance controls locally so navigation remains completely independent. */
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

  const bindThemeControls=()=>{
    document.querySelectorAll('[data-theme-preference]').forEach(option=>{
      if(option.dataset.releaseThemeBound==='true')return;
      const control=option.cloneNode(true);
      control.dataset.releaseThemeBound='true';
      option.replaceWith(control);
      control.addEventListener('click',event=>{
        event.preventDefault();
        const preference=control.dataset.themePreference;
        if(valid.has(preference))apply(preference);
        control.blur();
      });
    });
  };

  const syncFooter=()=>{
    bindThemeControls();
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
      about.addEventListener('click',()=>{if(typeof window.about==='function')window.about()});
      links.append(about);
    }
    document.querySelector('#aboutLink')?.remove();
  };

  let scheduled=false;
  new MutationObserver(()=>{
    if(scheduled)return;
    scheduled=true;
    queueMicrotask(()=>{scheduled=false;syncFooter()});
  }).observe(document.body,{childList:true,subtree:true});
  syncFooter();
})();
