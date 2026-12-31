import assert from 'node:assert/strict';
import { test } from 'node:test';

import { nameBeside, stationLine } from '../src/stationline.ts';

test('stationLine: the street is written once', () => {
  assert.equal(
    stationLine({ name: 'CM Faro - Rua Doutor José Filipe Alvares', address: 'Rua Dr. José Filipe Alvares 20-34', municipality: 'Faro' }),
    'CM Faro · Rua Dr. José Filipe Alvares 20-34, Faro',
  );
  assert.equal(stationLine({ name: 'Rua Adriao Batalha', address: 'RUA ADRIÃO BATALHA 1', municipality: 'Nazaré' }), 'RUA ADRIÃO BATALHA 1, Nazaré');
  assert.equal(stationLine({ name: 'Posto', address: null, municipality: 'Faro' }), 'Posto · Faro');
  assert.equal(stationLine({ name: null, address: null, municipality: null }), '');
});

test('nameBeside: only what the address starts with, word by word', () => {
  assert.equal(nameBeside('Junta Freguesia Benfica_Rua Augusto Costa Costinha', 'Rua Augusto Costa Costinha 1'), 'Junta Freguesia Benfica');
  assert.equal(nameBeside('Lidl Av. da Liberdade', 'Avenida da Liberdade, 3'), 'Lidl');
  assert.equal(nameBeside('Parque (Piso 1) - Rua Nova', 'Rua Nova 10'), 'Parque (Piso 1)');
  assert.equal(nameBeside('Lidl (Rua Nova)', 'Rua Nova 10'), 'Lidl');
  // The address does not say these again.
  for (const [name, address] of [
    ['Rua Irene Lisboa 2', 'Rua Irene Lisboa 1'],
    ['Rua do Norte 1', 'Rua do Norte 10'],
    ['Rua do Mercado - Minde', 'Rua do Mercado'],
    ['Mercadona São Julião', 'Rua de São Julião'],
    ['Hotel Quinta do Lago', 'Quinta do Lago'],
    ['Faro', 'Faro, Rua X'],
    ['Lugares de Estacionamento na Rua Nova', 'Rua Nova, nº64'],
    ['Estacionamento junto à Rua Nova', 'Rua Nova 10'],
    ['Acesso pela Rua Nova', 'Rua Nova 10'],
    ['Na Rua Nova', 'Rua Nova 10'],
    // Cut there, a bracket would stay open.
    ['Parque (Piso 1 - Rua Nova)', 'Rua Nova 10'],
    ['CM Faro (Piso 1, Av. da Liberdade)', 'Avenida da Liberdade 3'],
  ]) assert.equal(nameBeside(name, address), name);
});
