// A station's name and address on one line, as its page and the lists show
// them. Many names carry the street the address starts with («CM Faro - Rua
// Doutor José Filipe Alvares», «Rua Dr. José Filipe Alvares 20-34»): there it
// is left out of the name. Only what the address says again, word by word, so
// nothing is lost. The data, the API and the search keep the whole name.

// Abbreviations, only to compare: what is shown stays as it was written.
const SHORT: Record<string, string> = {
  r: 'rua', av: 'avenida', avda: 'avenida', estr: 'estrada', lg: 'largo', pc: 'praca', pct: 'praceta', tv: 'travessa', trav: 'travessa',
  urb: 'urbanizacao', dr: 'doutor', dra: 'doutora', eng: 'engenheiro', prof: 'professor', d: 'dom', s: 'sao', sto: 'santo', sta: 'santa',
  gen: 'general', cel: 'coronel', cap: 'capitao', cmdt: 'comandante', alm: 'almirante', mal: 'marechal', pe: 'padre',
};
const STREET = new Set(['rua', 'avenida', 'estrada', 'largo', 'praca', 'praceta', 'travessa', 'alameda', 'rotunda', 'beco', 'calcada', 'caminho', 'urbanizacao']);

const words = (text: string) => [...text.matchAll(/[\p{L}\p{M}\p{N}]+/gu)].map((m) => {
  const w = m[0].normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  return { at: m.index, word: SHORT[w] ?? w };
});

// The name without the street at its end, or null when nothing is left.
export function nameBeside(name: string | null, address: string | null): string | null {
  if (!name || !address) return name || null;
  const inName = words(name);
  const inAddress = words(address);
  // One word alone (a town, a brand) is not a street.
  for (let i = 0; i <= inName.length - 2; i++) {
    const { at, word } = inName[i];
    // Where a part of the name starts: the name, after a dash, a comma or an
    // underscore, or a street («Lidl Rua X»).
    if (i > 0 && !STREET.has(word) && !/[-–—,_]\s*$/.test(name.slice(0, at))) continue;
    if (!inName.slice(i).every((w, j) => w.word === inAddress[j]?.word)) continue;
    const rest = name.slice(0, at).replace(/[\s\-–—,_(:]+$/, '');
    // «Parque (Piso 1 - Rua X)»: cutting there would leave the bracket open.
    if (rest.split('(').length > rest.split(')').length) return name;
    // «Lugares de Estacionamento na Rua X», «Acesso pela Rua X»: a sentence, not
    // a name and a street.
    const plain = rest.normalize('NFD').replace(/\p{M}/gu, '');
    return /(?:^|\s)(?:de|em|n?[ao]s?|d[ao]s?|pel[ao]s?)$/i.test(plain) ? name : rest || null;
  }
  return name;
}

export function stationLine(s: { name: string | null; address: string | null; municipality: string | null }): string {
  const place = [s.address, s.municipality].filter(Boolean).join(', ');
  return [nameBeside(s.name, s.address), place].filter(Boolean).join(' · ');
}
