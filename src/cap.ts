import { PROTOCOL, type Config, type Report, type State } from './types.js';
import { addressLine, clean, placeFor } from './message.js';

const esc = (s: string) => s.replace(/\p{Cc}+/gu, ' ').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
/** CAP 1.2 writes UTC as -00:00, not Z. */
export const capTime = (ms: number) => new Date(ms).toISOString().replace(/\.\d+Z$/, '-00:00');

const CATEGORY = { medical: 'Health', fire: 'Fire', safety_threat: 'Security', self_harm: 'Health', other: 'Safety' } as const;
const URGENCY = { concern: 'Unknown', urgent: 'Expected', life_threatening: 'Immediate' } as const;
const SEVERITY = { concern: 'Unknown', urgent: 'Severe', life_threatening: 'Extreme' } as const;

const SENDER = 'open-mayday';
type Ref = { id: string; sent: number };

/** Common Alerting Protocol 1.2 message. `Possible` is the highest certainty an agent can claim. */
export function toCap(
  s: Pick<State, 'id' | 'kind'>, report: Report, config: Config | undefined,
  msg: { type: 'Alert' | 'Update' | 'Cancel'; id: string; sent: number; ref?: Ref; note?: string },
): string {
  const place = placeFor(config, report);
  const el = (n: string, v?: string) => (v ? `<${n}>${esc(v)}</${n}>` : '');
  const param = (n: string, v: string) => `<parameter><valueName>${n}</valueName><value>${esc(v)}</value></parameter>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">` + [
    el('identifier', msg.id), el('sender', SENDER), el('sent', capTime(msg.sent)),
    el('status', s.kind === 'drill' ? 'Exercise' : 'Actual'), el('msgType', msg.type),
    el('source', clean(report.agent ?? 'AI agent')), el('scope', 'Private'),
    el('addresses', config?.contacts.map(c => c.id).join(' ') || 'none'),
    el('note', msg.note ? clean(msg.note) : s.kind === 'drill' ? 'Drill. No one is in danger.' : undefined),
    msg.ref ? el('references', `${SENDER},${msg.ref.id},${capTime(msg.ref.sent)}`) : '',
    el('incidents', s.id),
    '<info>',
    el('category', CATEGORY[report.category]), el('event', 'Person may need help'),
    el('urgency', URGENCY[report.severity]), el('severity', SEVERITY[report.severity]), el('certainty', 'Possible'),
    el('senderName', 'AI agent report, not checked by a person'),
    el('headline', `${config?.person.name ?? 'A person'} may need help`),
    el('description', `${clean(report.what_happened)} Evidence: ${clean(report.evidence)}`),
    el('contact', config?.person.phone),
    param('protocol', PROTOCOL), param('personResponsive', report.person_responsive), param('silent', String(report.silent)),
    place ? `<area>${el('areaDesc', addressLine(place))}</area>` : '',
    '</info>',
  ].filter(Boolean).join('\n') + '\n</alert>\n';
}
