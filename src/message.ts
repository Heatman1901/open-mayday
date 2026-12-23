import { emergencyNumber } from './numbers.js';
import type { Config, Kind, Place, Report } from './types.js';

export function placeFor(config: Config | undefined, report: Report): Place | undefined {
  return config?.places.find(p => p.id === report.place_id) ?? config?.places.find(p => p.id === config.defaultPlaceId);
}
export const addressLine = (p: Place) =>
  [p.line1, p.line2, p.city, p.state, p.postcode, p.country].filter(Boolean).join(', ');

/**
 * Agent text can come from a tricked agent, and contacts will trust it. Take out anything they could
 * be sent to: links, web addresses and phone numbers. Control characters go too.
 */
export const clean = (s: string, max = 1500) => [...s.toWellFormed()
  .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ')
  .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, '[link removed]')
  .replace(/(?<=[\p{L}\p{N}-])\.(?=\p{L}{2,})/gu, '[.]')
  .replace(/\+?\p{Nd}(?:[\s().\/-]{0,3}\p{Nd}){8,}/gu, '[number removed]')
  .replace(/\s+/g, ' ').trim()].slice(0, max).join('');

export type Text = { title: string; body: string };

export function raiseText(config: Config, report: Report, kind: Kind): Text {
  const { name, phone, medicalNotes, shareMedicalNotes } = config.person;
  const place = placeFor(config, report);
  const number = emergencyNumber(place);
  const risky = report.silent || report.category === 'safety_threat';
  const lines = kind === 'drill' ? [
    `This is a drill. ${name} is testing Open Mayday and is not in danger.`,
    'You do not need to do anything. If there is an "I\'m on it" button, please press it.',
  ] : [
    `An AI agent on ${name}'s computer reported this. No person has checked it.`,
    '',
    risky
      ? 'Be careful: a phone call or a knock could put them at risk.'
      : `Please check on ${name} now${phone ? `. Call ${phone}` : ''}.`,
    `If you can't reach them, or they are in danger, call emergency services${number ? ` (${number} at that address)` : ''}.`,
    'If you are in another country, tell your own emergency number where they are.',
  ];
  // The steps to take come first, because long texts can be cut off.
  lines.push(
    '',
    `What happened: ${clean(report.what_happened, 300)}`,
    `Why it thinks so: ${clean(report.evidence, 400)}`,
    `Answering the agent: ${report.person_responsive}`,
    place ? `Saved address (they may be somewhere else): ${place.label}, ${addressLine(place)}` : 'No address is saved.',
    ...(place?.entry ? [`Getting in: ${place.entry}`] : []),
    ...(shareMedicalNotes && medicalNotes ? [`Medical notes: ${medicalNotes}`] : []),
    '',
    'Open Mayday never asks for money, passwords or codes.',
  );
  return {
    title: kind === 'drill' ? `DRILL: test alert from ${name}` : `MAYDAY: ${name} may need help`,
    body: lines.join('\n'),
  };
}

export function updateText(config: Config, report: Report, kind: Kind): Text {
  const t = raiseText(config, report, kind);
  return { ...t, title: `UPDATE - ${t.title}` };
}

export function cancelText(config: Config, reason: string, by: string, dispatched: boolean, kind: Kind): Text {
  const { name } = config.person;
  if (kind === 'drill') return { title: `DRILL: the test from ${name} is over`, body: 'If you also get a message that starts with MAYDAY, that one is real.' };
  return {
    title: `Open Mayday: alert for ${name} was cancelled`,
    body: [
      `Cancelled by ${by === 'agent' ? 'the AI agent' : 'someone at the computer'}. Reason: ${clean(reason, 300)}`,
      ...(dispatched ? ['The monitoring service was contacted before this and may still send help.'] : []),
      `Please still check that ${name} is all right.`,
    ].join('\n'),
  };
}

export const alarmText = (config: Config | undefined, kind: Kind) => kind === 'drill'
  ? 'This is a drill. Open Mayday is testing its alarm.'
  : config?.alarm.message || `Emergency. ${config?.person.name ?? 'The person at this computer'} may need help. Please check on them now.`;
