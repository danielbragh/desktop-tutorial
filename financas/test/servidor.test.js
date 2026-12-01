import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { criarLimitador, criarServidor } from '../servidor.js';
import { clienteFalso } from './cliente-falso.js';

const pedido = { contexto: { mes_analisado: '2026-11' }, mensagens: [{ papel: 'usuario', texto: 'Dicas?' }] };
let servidor, base, cliente;

before(async () => {
  cliente = clienteFalso({ eventos: [{ type: 'content_block_delta', delta: { type: 'text_delta', text: 'Olá' } }] });
  servidor = criarServidor({ cliente, codigoAcesso: 'segredo-123', limitador: criarLimitador({ maximo: 3 }) });
  await new Promise((r) => servidor.listen(0, r));
  base = `http://127.0.0.1:${servidor.address().port}`;
});
after(() => servidor.close());

const post = (corpo, cabecalhos = {}) =>
  fetch(`${base}/api/agente`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Financas': '1', ...cabecalhos }, body: typeof corpo === 'string' ? corpo : JSON.stringify(corpo) });

test('serve o app com cabeçalhos de segurança', async () => {
  const r = await fetch(`${base}/`);
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /text\/html/);
  assert.match(r.headers.get('content-security-policy'), /script-src 'self'/);
  assert.equal(r.headers.get('x-frame-options'), 'DENY');
  assert.match(await r.text(), /Finanças/);
  assert.equal((await fetch(`${base}/js/financas.js`)).status, 200);
});

test('não deixa sair da pasta do site', async () => {
  const r = await fetch(`${base}/..%2fservidor.js`);
  assert.ok([403, 404].includes(r.status));
  assert.doesNotMatch(await r.text(), /criarServidor/);
});

test('status informa que o assistente existe e pede código', async () => {
  assert.deepEqual(await (await fetch(`${base}/api/status`)).json(), { assistente: true, banco: false, exigeCodigo: true, google: false });
});

test('sem o código certo o assistente não é chamado', async () => {
  const antes = cliente.chamadas.length;
  assert.equal((await post(pedido)).status, 401);
  assert.equal((await post(pedido, { 'X-Codigo-Acesso': 'errado' })).status, 401);
  assert.equal(cliente.chamadas.length, antes);
});

test('pedido inválido responde 400 com a explicação', async () => {
  const r = await post('{nao é json', { 'X-Codigo-Acesso': 'segredo-123' });
  assert.equal(r.status, 400);
  assert.match((await r.json()).erro, /JSON/);
});

test('responde em NDJSON e aplica o limite de pedidos', async () => {
  const r = await post(pedido, { 'X-Codigo-Acesso': 'segredo-123' });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /ndjson/);
  const linhas = (await r.text()).trim().split('\n').map((x) => JSON.parse(x));
  assert.deepEqual(linhas, [{ tipo: 'texto', texto: 'Olá' }, { tipo: 'fim' }]);
  // o limitador (máx. 3) já contou o 400 acima e este pedido
  assert.equal((await post(pedido, { 'X-Codigo-Acesso': 'segredo-123' })).status, 200);
  assert.equal((await post(pedido, { 'X-Codigo-Acesso': 'segredo-123' })).status, 429);
});

test('sem chave configurada responde 503', async () => {
  const s = criarServidor({ cliente: null });
  await new Promise((r) => s.listen(0, r));
  const r = await fetch(`http://127.0.0.1:${s.address().port}/api/agente`, { method: 'POST', headers: { 'X-Financas': '1' }, body: '{}' });
  assert.equal(r.status, 503);
  s.close();
});

test('sem o cabeçalho X-Financas (pedido vindo de outro site) recusa com 403', async () => {
  const r = await fetch(`${base}/api/agente`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Codigo-Acesso': 'segredo-123' }, body: JSON.stringify(pedido) });
  assert.equal(r.status, 403);
});

test('sem banco, as rotas de conta respondem 404', async () => {
  assert.equal((await fetch(`${base}/api/conta`)).status, 404);
});
