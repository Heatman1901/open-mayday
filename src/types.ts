import { z } from 'zod';

export const PROTOCOL = 'open-mayday/0.1';

export const Severity = z.enum(['concern', 'urgent', 'life_threatening']);
export const Category = z.enum(['medical', 'fire', 'safety_threat', 'self_harm', 'other']);

/** What an agent sends. There is no address or phone field on purpose: see SPEC.md section 4. */
export const Report = z.strictObject({
  what_happened: z.string().trim().min(1).max(500)
    .describe('What you believe is wrong, in one or two plain sentences.'),
  evidence: z.string().trim().min(1).max(1000)
    .describe('What you actually observed that makes you think so. Quote the person where you can.'),
  severity: Severity.describe(
    'concern: worth a check, no sign of danger yet. urgent: may need help soon. life_threatening: someone could die without help now.'),
  category: Category.describe(
    'safety_threat means danger from another person. Pick the closest one.'),
  person_responsive: z.enum(['yes', 'no', 'unknown'])
    .describe('Is the person answering you right now?'),
  place_id: z.string().max(40).optional()
    .describe('Id of one of the saved places from emergency_status. Leave out to use the default place.'),
  silent: z.boolean().default(false)
    .describe('true means no sound and nothing on screen. Use it when noise could put the person at risk, for example an intruder or a violent partner.'),
  agent: z.string().trim().max(100).optional().describe('Your name, for example the product you run in.'),
});
export type Report = z.infer<typeof Report>;

export const Place = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]{1,40}$/),
  label: z.string().trim().min(1).max(60),
  line1: z.string().trim().min(1).max(200),
  line2: z.string().trim().max(200).default(''),
  city: z.string().trim().min(1).max(100),
  state: z.string().trim().max(60).default(''),
  postcode: z.string().trim().max(20).default(''),
  country: z.string().regex(/^[A-Z]{2}$/, 'Use a two-letter country code, for example US'),
  emergencyNumber: z.string().regex(/^[0-9]{2,6}$/).optional(),
  entry: z.string().trim().max(300).default(''),
});
export type Place = z.infer<typeof Place>;

const httpUrl = z.url({ protocol: /^https?$/ });
/** Full international numbers only. This also makes it impossible to save 911 or 112 as a contact. */
export const Phone = z.string().regex(/^\+[1-9][0-9]{7,14}$/, 'Use the full international number, for example +15554440003');

export const Channel = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('ntfy'), server: httpUrl.default('https://ntfy.sh'), topic: z.string().regex(/^[A-Za-z0-9_-]{16,60}$/, 'Use a random topic of at least 16 characters') }),
  z.strictObject({ type: z.literal('telegram'), botToken: z.string().regex(/^[0-9]+:[A-Za-z0-9_-]+$/), chatId: z.string().regex(/^-?[0-9]+$/) }),
  z.strictObject({ type: z.literal('twilio'), accountSid: z.string().regex(/^AC[0-9a-fA-F]{32}$/), authToken: z.string().min(1), from: Phone, to: Phone, method: z.enum(['sms', 'call', 'both']).default('both') }),
  z.strictObject({ type: z.literal('webhook'), url: httpUrl }),
]);
export type Channel = z.infer<typeof Channel>;

export const Contact = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]{1,40}$/),
  name: z.string().trim().min(1).max(80),
  channel: Channel,
});
export type Contact = z.infer<typeof Contact>;

export const Dispatch = z.strictObject({
  provider: z.literal('noonlight').default('noonlight'),
  mode: z.enum(['off', 'sandbox', 'live']).default('off'),
  token: z.string().default(''),
  liveUrl: z.string().default(''),
  pin: z.string().regex(/^([0-9]{4})?$/, 'The PIN is four digits').default(''),
}).superRefine((d, ctx) => {
  if (d.mode === 'off') return;
  if (!d.token) ctx.addIssue({ code: 'custom', path: ['token'], message: 'A server token is needed' });
  if (!d.pin) ctx.addIssue({ code: 'custom', path: ['pin'], message: 'A four-digit PIN is needed to cancel a dispatch' });
  if (d.mode === 'live') {
    let ok = false;
    try { const u = new URL(d.liveUrl); ok = u.protocol === 'https:' && u.hostname.endsWith('.noonlight.com') && !u.hostname.includes('sandbox'); } catch { /* not a URL */ }
    if (!ok) ctx.addIssue({ code: 'custom', path: ['liveUrl'], message: 'Paste the production URL Noonlight gave you' });
  }
});

export const Timing = z.strictObject({
  /** Seconds the person has to cancel before contacts are told. */
  concernCancel: z.number().min(0).max(3600).default(120),
  urgentCancel: z.number().min(0).max(3600).default(60),
  /** Life-threatening reports tell contacts at once. This is the cancel window before dispatch. */
  lifeCancel: z.number().min(0).max(300).default(15),
  /** Urgent only: how long to wait for a contact to answer before dispatch. */
  dispatchAfterNoAnswer: z.number().min(0).max(3600).default(300),
  repeatEvery: z.number().min(0.1).max(3600).default(120),
  repeatTimes: z.number().int().min(0).max(10).default(3),
  alarmFor: z.number().min(1).max(3600).default(600),
  endAfter: z.number().min(1).max(86400).default(1800),
});

export const Config = z.strictObject({
  person: z.strictObject({
    name: z.string().trim().min(1).max(80),
    phone: z.union([Phone, z.literal('')]).default(''),
    medicalNotes: z.string().trim().max(500).default(''),
    shareMedicalNotes: z.boolean().default(false),
  }),
  places: z.array(Place).max(10).default([]),
  defaultPlaceId: z.string().default(''),
  contacts: z.array(Contact).max(10).default([]),
  dispatch: Dispatch.prefault({}),
  alarm: z.strictObject({
    enabled: z.boolean().default(true),
    volume: z.number().int().min(0).max(100).default(100),
    message: z.string().trim().max(200).default(''),
  }).prefault({}),
  timing: Timing.prefault({}),
}).superRefine((c, ctx) => {
  if (c.places.length && !c.places.some(p => p.id === c.defaultPlaceId))
    ctx.addIssue({ code: 'custom', path: ['defaultPlaceId'], message: 'Pick one of the saved places as the default' });
  if (new Set(c.contacts.map(x => x.id)).size !== c.contacts.length)
    ctx.addIssue({ code: 'custom', path: ['contacts'], message: 'Contact ids must be unique' });
  if (c.dispatch.mode !== 'off') {
    if (!c.person.phone) ctx.addIssue({ code: 'custom', path: ['person', 'phone'], message: 'Dispatch needs your phone number' });
    if (!c.places.length) ctx.addIssue({ code: 'custom', path: ['places'], message: 'Dispatch needs a saved address' });
  }
});
export type Config = z.infer<typeof Config>;

export type Kind = 'real' | 'drill';
export type ContactState = { id: string; name: string; status: 'waiting' | 'sent' | 'failed' | 'acknowledged'; detail?: string };
export type DispatchState = { status: 'off' | 'waiting' | 'held' | 'contacting' | 'sent' | 'failed' | 'skipped' | 'cancelled'; mode: 'off' | 'sandbox' | 'live'; detail?: string; ref?: string };
export type Cancel = { by: 'agent' | 'person'; reason: string; pin?: string };
export type State = {
  protocol: string; id: string; kind: Kind; status: 'active' | 'cancelled' | 'ended';
  report: Report; startedAt: number; heartbeat: number; pid: number;
  contactsAt: number | null; dispatchAt: number | null;
  contacts: ContactState[]; dispatch: DispatchState;
  alarm: 'off' | 'playing' | 'stopped' | 'failed';
  cancelledBy?: string; cancelReason?: string;
  /** Set when the relay process has nothing left to do for this incident. */
  finishedAt?: number;
};
