function southAfricanPhoneNumber(number) {
  const value = String(number ?? '').replace(/[\s()-]/g,'');
  if (/^0[1-9]\d{8}$/.test(value)) return '27'+value.slice(1);
  if (/^\+?27[1-9]\d{8}$/.test(value)) return value.replace(/^\+/,'');
  return '';
}

function whatsappLink(number, message) {
  const phone = southAfricanPhoneNumber(number);
  return phone ? 'https://wa.me/'+phone+'?text='+encodeURIComponent(message ?? '') : '';
}

function whatsappButton(number, message, className = 'action outline') {
  const link = whatsappLink(number,message);
  return link ? '<a'+(className ? ' class="'+className+'"' : '')+' href="'+esc(link)+
    '" target="_blank" rel="noopener">WhatsApp</a>' : '';
}

function contactButtons(number, message, callLabel = 'Call') {
  const phone = southAfricanPhoneNumber(number);
  if (!phone) return '';
  return '<a class="action outline" href="tel:+'+phone+'">'+callLabel+'</a> '+whatsappButton(phone,message);
}

function contactEventLabel(title, startsAt) {
  const name = title || 'the event';
  const time = String(startsAt ?? '').trim().replace(' ','T');
  const date = new Date(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(time) ? time : time+'Z');
  if (!Number.isFinite(date.getTime())) return name;
  return name+' on '+date.toLocaleDateString('en-ZA',{
    day:'numeric',month:'long',year:'numeric',timeZone:'Africa/Johannesburg'
  });
}

function eventContactMessage(name, eventTitle, startsAt) {
  return 'Hi '+(name || 'there')+', about '+contactEventLabel(eventTitle,startsAt)+': ';
}

function troopcloudContactMessage(name) {
  return 'Hi '+(name || 'there')+', I’m contacting you from TroopCloud: ';
}
