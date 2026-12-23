import type { Place } from './types.js';

// Only countries with one well-known number. People check and can change it during setup.
const EU112 = 'AT BE BG CH CY CZ DE DK EE ES FI FR GR HR HU IE IS IT LI LT LU LV MT NL NO PL PT RO SE SI SK'.split(' ');
const NUMBERS: Record<string, string> = {
  ...Object.fromEntries(EU112.map(c => [c, '112'])),
  GB: '999', US: '911', CA: '911', MX: '911', AU: '000', NZ: '111', IN: '112', RU: '112', TR: '112',
};

export const emergencyNumber = (place?: Pick<Place, 'country' | 'emergencyNumber'>): string | undefined =>
  place?.emergencyNumber ?? (place && NUMBERS[place.country]);
