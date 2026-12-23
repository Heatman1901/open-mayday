import type { Engine, Page } from './engine.js';
import { openBrowser } from './alarm.js';
import { emergencyNumber } from './numbers.js';
import { placeFor } from './message.js';
import { STYLE, servePage } from './local-page.js';
import { contactsOnly, summary } from './relay.js';
import * as store from './store.js';

const html = (nonce: string) => `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Emergency alert</title><style nonce="${nonce}">${STYLE}
main{text-align:center}#cancel{font-size:24px;padding:22px 34px;margin:20px 0}section{text-align:left}</style>
<main><h1 id="title">Emergency alert</h1><p id="lead"></p>
<p id="call"></p>
<div id="form"><label id="pinbox" hidden>PIN, to stop the monitoring service<input id="pin" inputmode="numeric" maxlength="4" autocomplete="off"></label>
<button class="stop" id="cancel">Everyone is OK. Stop the alert</button></div>
<p class="error" id="error" role="alert"></p>
<section><h2>Who has been told</h2><div id="who" aria-live="polite"></div></section></main>
<script nonce="${nonce}">
const $=id=>document.getElementById(id);
const post=async(p,b={})=>{const r=await fetch(p,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(b)});const j=await r.json();if(!r.ok)throw new Error(j.error||'Something went wrong');return j};
const LABEL={waiting:'not told yet',sent:'told',failed:'could not be reached',acknowledged:'on it',held:'on hold',contacting:'being contacted',off:'not connected',skipped:'not used',cancelled:'cancelled'};
let over=false;
const line=t=>{const p=document.createElement('p');p.textContent=t;$('who').append(p)};
function show(s){
  const drill=s.kind==='drill',c=s.contacts_told_in_seconds,d=s.dispatch;
  $('title').textContent=s.status!=='active'?'The alert has ended':drill?'Drill: no one is in danger':'An AI agent has raised an emergency alert';
  $('lead').textContent=s.status!=='active'?'You can close this page.':drill?'This is a test of Open Mayday.':s.name+' may need help. If you can hear or see this, please check on them now.';
  $('call').textContent=s.status==='active'&&!drill?'If they need help, call '+(s.number||'your local emergency number')+'.':'';
  $('form').hidden=s.status!=='active';$('pinbox').hidden=!s.needs_pin;over=s.status!=='active';
  $('who').replaceChildren();
  if(!s.contacts.length)line('No contacts are saved.');
  for(const k of s.contacts)line(k.name+': '+(k.status==='waiting'&&c!=null?'will be told in '+c+' s':LABEL[k.status]));
  line('Monitoring service: '+(d.status==='waiting'&&d.in_seconds!=null?'will be told in '+d.in_seconds+' s':LABEL[d.status])+(d.mode==='sandbox'?' (sandbox, no real help)':'')+(d.detail?'. '+d.detail:''));
}
async function refresh(){try{show(await post('status'))}catch{over=true;$('lead').textContent='The alert has ended or this page has lost contact with it.';$('form').hidden=true}if(!over)setTimeout(refresh,1000)}
$('cancel').onclick=async()=>{$('cancel').disabled=true;$('error').textContent='';try{await post('cancel',{pin:$('pin').value})}catch(e){$('error').textContent=e.message;$('cancel').disabled=false}};
refresh();
</script></html>`;

export async function incidentPage(engine: Engine, open = openBrowser): Promise<Page> {
  const { config, state } = engine;
  const page = await servePage(html, {
    status: () => ({ ...summary(state), needs_pin: engine.needsPin, name: config?.person.name ?? 'The person at this computer', number: emergencyNumber(placeFor(config, state.report)) }),
    cancel: body => {
      const pin = String((body as { pin?: unknown }).pin ?? '');
      if (engine.needsPin && pin !== config!.dispatch.pin) throw new Error('That PIN is not right. The monitoring service is still on its way to help.');
      store.sendCancel(state.id, { by: 'person', reason: 'Someone at the computer said everyone is OK', pin });
    },
  });
  if (!contactsOnly()) open(page.url);
  return page;
}
