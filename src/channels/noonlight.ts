import { clean, placeFor } from '../message.js';
import type { Config, Report } from '../types.js';
import { postJson } from './http.js';

export interface Dispatcher {
  /** Asks a staffed monitoring service for help. Returns its reference for this alarm. */
  send(report: Report): Promise<string>;
  cancel(ref: string, pin: string): Promise<void>;
}

const SANDBOX = 'https://api-sandbox.noonlight.com/dispatch/v1';
const SERVICES = {
  medical: { medical: true }, self_harm: { medical: true }, fire: { fire: true },
  safety_threat: { police: true }, other: undefined, // Noonlight picks its default
} as const;

/** Request shapes follow https://docs.noonlight.com/reference/post_alarms (read 2026-12-23). */
export function noonlight(config: Config): Dispatcher {
  const { mode, token, liveUrl, pin } = config.dispatch;
  const base = mode === 'live' ? liveUrl.replace(/\/+$/, '') : SANDBOX;
  const headers = { authorization: `Bearer ${token}` };
  return {
    async send(report) {
      const place = placeFor(config, report);
      if (!place) throw new Error('No saved address to send');
      if (place.country !== 'US') throw new Error('The Noonlight Dispatch API only covers US addresses');
      const services = SERVICES[report.category];
      const res = JSON.parse(await postJson('Noonlight', `${base}/alarms`, {
        name: config.person.name, phone: config.person.phone.replace(/\D/g, ''), pin,
        location: { address: { line1: place.line1, ...(place.line2 && { line2: place.line2 }), city: place.city, state: place.state.toUpperCase(), zip: place.postcode } },
        ...(services && { services }), ...(place.entry && { instructions: { entry: place.entry } }),
      }, headers)) as { id?: string };
      if (!res.id) throw new Error('Noonlight did not return an alarm id');
      // Extra context for the operator. The alarm already exists, so a failure here is not a failed dispatch.
      await postJson('Noonlight', `${base}/alarms/${encodeURIComponent(res.id)}/events`, [{
        event_type: 'alarm.device.activated_alarm', event_time: new Date().toISOString(),
        meta: { attribute: 'ai_agent_report', value: clean(`Not checked by a person. ${report.what_happened} Evidence: ${report.evidence}`), device_name: 'Open Mayday', device_model: 'open-mayday', device_manufacturer: 'open-mayday' },
      }], headers).catch(() => {});
      return res.id;
    },
    async cancel(ref, pinGiven) {
      await postJson('Noonlight', `${base}/alarms/${encodeURIComponent(ref)}/status`, { status: 'CANCELED', pin: pinGiven }, headers);
    },
  };
}
