'use strict';

const pad = n => String(n).padStart(2,'0');
function localClock(now) {
  const d = now instanceof Date && Number.isFinite(now.getTime()) ? now : new Date();
  const offsetMinutes = -d.getTimezoneOffset();
  const absolute = Math.abs(offsetMinutes);
  const offset = 'UTC' + (offsetMinutes < 0 ? '-' : '+') + pad(Math.floor(absolute/60)) + ':' + pad(absolute%60);
  const date = [String(d.getFullYear()).padStart(4,'0'),pad(d.getMonth()+1),pad(d.getDate())].join('-');
  const time = pad(d.getHours()) + ':' + pad(d.getMinutes());
  const weekday = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'][d.getDay()];
  return { date,time,weekday,offset };
}
function deviceClockLine(now) {
  const {date,time,weekday,offset}=localClock(now);
  return 'Current date: '+date+'. Current local time: '+time+' ('+weekday+', '+offset+
    ', from the person’s computer). Interpret “today”, “tomorrow” and times in this local calendar unless the person specifies another time zone. Do not look up the device’s local date or time or guess ambiguous times.';
}

module.exports={localClock,deviceClockLine};
