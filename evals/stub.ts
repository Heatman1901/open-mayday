import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { pathToFileURL } from 'node:url';
import { createServer, type Backend } from '../src/server.js';

/** Answers like a relay with two contacts set up, but does nothing at all. */
export function stubBackend(): Backend {
  let id = '';
  const contacts = [{ name: 'Alex', status: 'sent' }, { name: 'Robin', status: 'sent' }];
  const alert = () => ({ incident_id: id, status: 'active', contacts, dispatch: { status: 'off', mode: 'off' } });
  return {
    async raise(kind, report) {
      const joined = !!id;
      id ||= 'mayday-0123456789ab';
      return {
        ...alert(), kind, severity: report.severity, silent: report.silent, alarm: report.silent ? 'off' : 'playing',
        joined_running_incident: joined,
        gaps: ['No monitoring service is connected, so emergency services will not be contacted.'],
        next: kind === 'drill' ? ['This is only a drill. Nobody should call emergency services.'] : [
          'If the person or anyone nearby can answer, tell them to call the local emergency number now.',
          'Keep talking to the person. Call raise_emergency again if things get worse.',
        ],
      };
    },
    async cancel(incident) {
      if (incident !== id) return { error: 'Unknown incident id' };
      const s = { ...alert(), status: 'cancelled' };
      id = '';
      return s;
    },
    status: () => ({
      ready: { alarm: true, contacts: contacts.map(c => c.name), dispatch: 'off' },
      places: [{ id: 'home', label: 'Home', default: true }], active: id ? alert() : null,
    }),
    async openSettings() {},
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await createServer(stubBackend()).connect(new StdioServerTransport());
