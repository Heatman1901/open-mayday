import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { telegramChats } from './channels/contacts.js';
import { STYLE, servePage, type LocalPage } from './local-page.js';
import { emergencyNumber } from './numbers.js';
import { raise, readConfig } from './relay.js';
import * as store from './store.js';
import { Config, Timing } from './types.js';

const SAVED = '(saved)';
type Loose = { contacts?: { id?: string; channel?: Record<string, unknown> }[]; dispatch?: Record<string, unknown> };

/** The page never gets saved secrets back. It gets a marker, and sends the marker when nothing changed. */
export function hideSecrets(c: Config) {
  const copy = structuredClone(c) as unknown as Loose;
  for (const k of copy.contacts ?? []) for (const f of ['botToken', 'authToken']) if (k.channel?.[f]) k.channel[f] = SAVED;
  for (const f of ['token', 'pin']) if (copy.dispatch?.[f]) copy.dispatch[f] = SAVED;
  return copy;
}
export function restoreSecrets(input: unknown, old: Config | undefined): unknown {
  const copy = structuredClone(input) as Loose;
  for (const k of copy.contacts ?? []) {
    const before = old?.contacts.find(c => c.id === k.id && c.channel.type === k.channel?.type)?.channel as Record<string, unknown> | undefined;
    for (const f of ['botToken', 'authToken']) if (k.channel?.[f] === SAVED) k.channel[f] = before?.[f] ?? '';
  }
  for (const f of ['token', 'pin']) if (copy.dispatch?.[f] === SAVED) copy.dispatch[f] = (old?.dispatch as Record<string, unknown> | undefined)?.[f] ?? '';
  return copy;
}

export async function settingsPage(): Promise<LocalPage> {
  return servePage(html, {
    load: () => {
      const { config, problem } = readConfig();
      return { config: config ? hideSecrets(config) : null, problem, timing: Timing.parse({}) };
    },
    save: body => {
      const { config: old } = readConfig();
      const r = Config.safeParse(restoreSecrets(body, old));
      if (!r.success) return { problems: r.error.issues.map(i => ({ path: i.path.join('.'), message: i.message })) };
      const file = path.join(store.home(), 'config.json');
      if (!old && fs.existsSync(file)) fs.copyFileSync(file, `${file}.broken-${Date.now()}`);
      store.saveConfig(r.data);
      return { ok: true };
    },
    number: body => ({ number: emergencyNumber(z.object({ country: z.string() }).parse(body)) }),
    'telegram-chats': body => {
      const { token, id } = z.object({ token: z.string(), id: z.string() }).parse(body);
      const saved = readConfig().config?.contacts.find(c => c.id === id)?.channel;
      return telegramChats(token === SAVED && saved?.type === 'telegram' ? saved.botToken : token).then(chats => ({ chats }));
    },
    drill: () => raise('drill', {
      what_happened: 'This is a drill started from the settings page.', evidence: 'The person pressed the drill button.',
      severity: 'life_threatening', category: 'other', person_responsive: 'yes', silent: false, agent: 'Open Mayday settings',
    }),
  }, 30 * 60_000);
}

const html = (nonce: string) => `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Open Mayday settings</title><style nonce="${nonce}">${STYLE}</style>
<main><h1>Open Mayday settings</h1>
<p class="dim">Everything here is saved on this computer only. The address and contacts always come from this page, never from an AI agent.</p>
<p class="error" id="problem" role="alert"></p>
<form id="f" novalidate>
<section><h2>You</h2><div class="row"><label>Name<input id="name" autocomplete="name"></label><label>Phone, with country code<input id="phone" type="tel" placeholder="+15554440003" autocomplete="tel"></label></div>
<label>Medical notes (optional)<input id="notes" maxlength="500"></label><label class="check"><input type="checkbox" id="share">Send my medical notes to my contacts in an emergency</label></section>
<section><h2>Places</h2><p class="dim">Where help should go. The first one is the default.</p><div id="places"></div><div class="actions"><button type="button" id="addplace">Add a place</button></div></section>
<section><h2>Contacts</h2><p class="dim">People who can check on you, best if at least one lives close by. Ask them first.</p><div id="contacts"></div><div class="actions"><button type="button" id="addcontact">Add a contact</button></div></section>
<details id="dispatchbox"><summary>Monitoring service (optional)</summary>
<p class="dim">Noonlight has staff who check an alert and contact emergency services. You need your own account and you pay them directly. The API covers US addresses only. Ask Noonlight to approve alerts raised by an AI agent before you go live.</p>
<label>Mode<select id="dmode"><option value="off">Off</option><option value="sandbox">Sandbox: test calls, no real help</option><option value="live">Live: real people will respond</option></select></label>
<label>Server token<input id="dtoken" type="password" autocomplete="off"></label><label>Your cancel PIN, four digits<input id="dpin" type="password" inputmode="numeric" maxlength="4" autocomplete="off"></label>
<label id="liveurl">Production URL from Noonlight<input id="durl" placeholder="https://"></label>
<label class="check" id="livecheck"><input type="checkbox" id="dok">I have a live agreement with Noonlight. I understand that an AI agent can send responders to my address by mistake, and that I am responsible for false alarms and their cost.</label></details>
<details><summary>Alarm and timing</summary>
<label class="check"><input type="checkbox" id="aon" checked>Sound an alarm on this computer</label><label>Alarm volume, 0 to 100<input id="avol" type="number" min="0" max="100" value="100"></label>
<label>What the alarm says (optional)<input id="amsg" maxlength="200" placeholder="Emergency. Sam may need help. Please check on them now."></label><div class="row" id="timing"></div></details>
<div class="actions"><button class="go" id="save">Save</button><button type="button" id="drill">Run a drill</button></div>
<p class="dim">A drill sounds the alarm for a few seconds and messages your contacts. It is marked as a drill and never reaches a live monitoring service.</p>
<p id="msg" role="status"></p></form></main>
<script nonce="${nonce}">
const $=id=>document.getElementById(id);
const post=async(p,b={})=>{const r=await fetch(p,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(b)});const j=await r.json();if(!r.ok)throw new Error(j.error||'Something went wrong');return j};
const el=(t,a={},...k)=>{const e=document.createElement(t);for(const[n,v]of Object.entries(a))n in e?e[n]=v:e.setAttribute(n,v);e.append(...k);return e};
const field=(label,name,value='',a={})=>el('label',{},label,el('input',{name,value,...a}));
const pick=(label,name,value,opts)=>{const s=el('select',{name},...opts.map(([v,t])=>el('option',{value:v},t)));s.value=value;return el('label',{},label,s)};
const get=(box,n)=>box.querySelector('[name='+n+']')?.value.trim()??'';
const newId=p=>p+'-'+Math.random().toString(36).slice(2,8);
const say=(t,bad)=>{$('msg').textContent=t;$('msg').className=bad?'error':'ok'};
const remove=box=>el('button',{type:'button',onclick:()=>box.remove()},'Remove');
const keep={};
const topic=()=>'mayday-'+[...crypto.getRandomValues(new Uint8Array(16))].map(b=>b.toString(16).padStart(2,'0')).join('');
function addPlace(p={}){
  const box=el('div',{className:'item'});box.dataset.id=p.id||newId('place');
  box.append(field('Name of this place','label',p.label||'Home'),field('Street address','line1',p.line1),field('Flat, floor (optional)','line2',p.line2),
   el('div',{className:'row'},field('City','city',p.city),field('State or region','state',p.state),field('Postcode','postcode',p.postcode),field('Country, two letters','country',p.country,{maxLength:2,placeholder:'US'})),
   el('div',{className:'row'},field('Emergency number there','emergencyNumber',p.emergencyNumber,{inputMode:'numeric',maxLength:6}),field('How to get in (optional)','entry',p.entry,{placeholder:'Gate code, spare key'})),
   el('div',{className:'actions'},remove(box)));
  const c=box.querySelector('[name=country]'),n=box.querySelector('[name=emergencyNumber]');
  const fill=async()=>{const r=await post('number',{country:c.value.trim().toUpperCase()});n.placeholder=r.number?r.number+' (please check)':'Please fill this in'};
  c.onchange=fill;if(c.value)fill();$('places').append(box)}
function addContact(k={}){
  const ch=k.channel||{type:'ntfy'},box=el('div',{className:'item'}),rest=el('div');box.dataset.id=k.id||newId('contact');
  const type=pick('How to reach them','type',ch.type,[['ntfy','ntfy app: free, no account'],['telegram','Telegram: free, needs a bot'],['twilio','Phone call and SMS: your paid Twilio account'],['webhook','Webhook: for developers']]);
  const draw=()=>{const t=get(box,'type'),v=t===ch.type?ch:{};rest.replaceChildren();
    if(t==='ntfy'){const tp=v.topic||topic();rest.append(el('p',{className:'dim'},'They install the free ntfy app and subscribe to the topic below. Keep it private: anyone who has it can read your alerts.'),field('Topic','topic',tp),field('Server','server',v.server||'https://ntfy.sh'))}
    if(t==='telegram'){const out=el('div'),b=el('button',{type:'button'},'Find their chat');b.onclick=async()=>{out.textContent='Looking...';try{const r=await post('telegram-chats',{token:get(box,'botToken'),id:box.dataset.id});out.replaceChildren(...(r.chats.length?r.chats.map(c=>el('button',{type:'button',onclick:()=>{box.querySelector('[name=chatId]').value=c.id}},c.name)):['No messages yet. Ask them to send the bot any message, then try again.']))}catch(e){out.textContent=e.message}};
      rest.append(el('p',{className:'dim'},'Make a bot with @BotFather in Telegram and paste its token. Your contact sends the bot any message, then you press the button.'),field('Bot token','botToken',v.botToken,{type:'password',autocomplete:'off'}),field('Chat id','chatId',v.chatId),el('div',{className:'actions'},b),out)}
    if(t==='twilio')rest.append(el('div',{className:'row'},field('Account SID','accountSid',v.accountSid),field('Auth token','authToken',v.authToken,{type:'password',autocomplete:'off'}),field('Your Twilio number','from',v.from,{placeholder:'+15554440003'}),field('Their number','to',v.to,{placeholder:'+15554440003'})),pick('Send','method',v.method||'both',[['both','Call and SMS'],['call','Call only'],['sms','SMS only']]));
    if(t==='webhook')rest.append(field('URL','url',v.url,{placeholder:'https://'}))};
  box.append(field('Name','name',k.name),type,rest,el('div',{className:'actions'},remove(box)));type.querySelector('select').onchange=draw;draw();$('contacts').append(box)}
const TIMES=[['urgentCancel','Urgent: seconds to cancel before contacts are told'],['lifeCancel','Life-threatening: seconds to cancel before the monitoring service is told'],['concernCancel','Concern: seconds to cancel before contacts are told'],['dispatchAfterNoAnswer','Urgent: seconds to wait for a contact before the monitoring service is told']];
const FIELDS={ntfy:['topic','server'],telegram:['botToken','chatId'],twilio:['accountSid','authToken','from','to','method'],webhook:['url']};
function collect(){
  const places=[...$('places').children].map(b=>{const o={id:b.dataset.id};for(const n of['label','line1','line2','city','state','postcode','entry'])o[n]=get(b,n);o.country=get(b,'country').toUpperCase();const e=get(b,'emergencyNumber');if(e)o.emergencyNumber=e;return o});
  const contacts=[...$('contacts').children].map(b=>{const type=get(b,'type');return{id:b.dataset.id,name:get(b,'name'),channel:{type,...Object.fromEntries(FIELDS[type].map(n=>[n,get(b,n)]))}}});
  const timing={...keep.timing};for(const[n]of TIMES)timing[n]=Number($('t-'+n).value);
  return{person:{name:$('name').value,phone:$('phone').value.replace(/[\\s().-]/g,''),medicalNotes:$('notes').value,shareMedicalNotes:$('share').checked},places,defaultPlaceId:places[0]?.id||'',contacts,
   dispatch:{provider:'noonlight',mode:$('dmode').value,token:$('dtoken').value,liveUrl:$('durl').value.trim(),pin:$('dpin').value},alarm:{enabled:$('aon').checked,volume:Number($('avol').value),message:$('amsg').value},timing}}
const IDS={'person.name':'name','person.phone':'phone','person.medicalNotes':'notes','dispatch.token':'dtoken','dispatch.pin':'dpin','dispatch.liveUrl':'durl','alarm.volume':'avol','alarm.message':'amsg',places:'addplace'};
const find=p=>{const[a,i,...x]=p.split('.');return(a==='places'||a==='contacts')&&i!==undefined?$(a).children[i]?.querySelector('[name='+x.at(-1)+']'):a==='timing'?$('t-'+i):$(IDS[p])};
function mark(problems){
  document.querySelectorAll('.fielderror').forEach(e=>e.remove());document.querySelectorAll('[aria-invalid]').forEach(e=>e.removeAttribute('aria-invalid'));
  let first;for(const p of problems){const e=find(p.path);if(!e||e.hasAttribute('aria-invalid'))continue;first??=e;e.setAttribute('aria-invalid','true');const d=e.closest('details');if(d)d.open=true;
    e.after(el('span',{className:'error fielderror'},p.path==='places'?p.message:!e.value?'Please fill this in':/^(Invalid|Too|Expected)/.test(p.message)?'This does not look right. Please check it':p.message))}
  first?.focus()}
async function save(){
  if($('dmode').value==='live'&&!$('dok').checked){$('dispatchbox').open=true;say('Tick the box under Monitoring service to go live.',true);return false}
  const r=await post('save',collect());
  mark(r.problems||[]);if(r.problems){say('Not saved yet. Please fix the marked fields.',true);return false}
  $('problem').textContent='';say('Saved.');return true}
const live=()=>{$('liveurl').hidden=$('livecheck').hidden=$('dmode').value!=='live'};
$('f').onsubmit=e=>{e.preventDefault();save().catch(x=>say(x.message,true))};
$('drill').onclick=async()=>{$('drill').disabled=true;try{if(await save()){await post('drill');say('Drill started. Ask your contacts if it arrived.')}}catch(e){say(e.message,true)}setTimeout(()=>{$('drill').disabled=false},10000)};
$('addplace').onclick=()=>addPlace({label:' '});$('addcontact').onclick=()=>addContact();$('dmode').onchange=live;
(async()=>{const r=await post('load'),c=r.config;keep.timing=c?.timing||r.timing;$('problem').textContent=c?'':r.problem;
  for(const[n,l]of TIMES)$('timing').append(el('label',{},l,el('input',{id:'t-'+n,type:'number',min:0,value:keep.timing[n]})));
  if(c){$('name').value=c.person.name;$('phone').value=c.person.phone;$('notes').value=c.person.medicalNotes;$('share').checked=c.person.shareMedicalNotes;
   [...c.places].sort((a,b)=>(b.id===c.defaultPlaceId)-(a.id===c.defaultPlaceId)).forEach(addPlace);c.contacts.forEach(addContact);
   $('dmode').value=c.dispatch.mode;$('dtoken').value=c.dispatch.token;$('dpin').value=c.dispatch.pin;$('durl').value=c.dispatch.liveUrl;$('dok').checked=c.dispatch.mode==='live';$('dispatchbox').open=c.dispatch.mode!=='off';
   $('aon').checked=c.alarm.enabled;$('avol').value=c.alarm.volume;$('amsg').value=c.alarm.message}
  else{addPlace();addContact()}live()})().catch(e=>say(e.message,true));
</script></html>`;
