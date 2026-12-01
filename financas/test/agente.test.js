import { test } from 'node:test';
import assert from 'node:assert/strict';
import Anthropic from '@anthropic-ai/sdk';
import { clienteFalso } from './cliente-falso.js';
import { INSTRUCOES, MODELO, PedidoInvalido, montarMensagens, parametrosDaRequisicao, responder, validarPedido } from '../lib/agente.js';


const texto = (t) => ({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: t } });
const pedidoOk = { contexto: { mes_analisado: '2026-11' }, mensagens: [{ papel: 'usuario', texto: 'Como saio do vermelho?' }] };

async function coletar(gerador) {
  const saida = [];
  for await (const e of gerador) saida.push(e);
  return saida;
}

test('validarPedido aceita conversa alternada terminando no usuário', () => {
  const p = validarPedido({
    contexto: { a: 1 },
    mensagens: [
      { papel: 'usuario', texto: 'oi' },
      { papel: 'assistente', texto: 'olá' },
      { papel: 'usuario', texto: 'e agora?' },
    ],
  });
  assert.equal(p.contextoTexto, '{"a":1}');
});

test('validarPedido recusa pedidos malformados', () => {
  const casos = [
    null,
    { mensagens: [{ papel: 'usuario', texto: 'x' }] },
    { contexto: {}, mensagens: [] },
    { contexto: {}, mensagens: [{ papel: 'assistente', texto: 'x' }] },
    { contexto: {}, mensagens: [{ papel: 'usuario', texto: 'x' }, { papel: 'assistente', texto: 'y' }] },
    { contexto: {}, mensagens: [{ papel: 'usuario', texto: '   ' }] },
    { contexto: {}, mensagens: [{ papel: 'usuario', texto: 'x'.repeat(4001) }] },
    { contexto: { grande: 'x'.repeat(40001) }, mensagens: [{ papel: 'usuario', texto: 'x' }] },
    { contexto: {}, mensagens: [{ papel: 'sistema', texto: 'x' }] },
  ];
  for (const c of casos) assert.throws(() => validarPedido(c), PedidoInvalido, JSON.stringify(c)?.slice(0, 80));
});

test('os dados vão na primeira mensagem do usuário e o histórico só cresce no fim', () => {
  const p = validarPedido({
    contexto: { x: 1 },
    mensagens: [
      { papel: 'usuario', texto: 'a' },
      { papel: 'assistente', texto: 'b' },
      { papel: 'usuario', texto: 'c' },
    ],
  });
  const m = montarMensagens(p);
  assert.equal(m[0].role, 'user');
  assert.match(m[0].content[0].text, /^<dados_financeiros>\n\{"x":1\}\n<\/dados_financeiros>$/);
  assert.equal(m[0].content[1].text, 'a');
  assert.deepEqual(m.slice(1), [{ role: 'assistant', content: 'b' }, { role: 'user', content: 'c' }]);
});

test('parâmetros: modelo, esforço, fallback de recusa e sistema fixo', () => {
  const params = parametrosDaRequisicao(validarPedido(pedidoOk));
  assert.equal(params.model, MODELO);
  assert.equal(params.model, 'claude-opus-5-5');
  assert.deepEqual(params.output_config, { effort: 'medium' });
  assert.deepEqual(params.betas, ['server-side-fallback-2026-07-01']);
  assert.equal(params.fallbacks, 'default');
  assert.equal(params.system, INSTRUCOES);
  assert.equal(params.thinking, undefined); // Opus 5.5: sempre adaptativo
  assert.doesNotMatch(INSTRUCOES, /\d{4}-\d{2}-\d{2}/); // nada variável no prompt de sistema
});

test('responder repassa o texto em pedaços e termina com fim', async () => {
  const cliente = clienteFalso({ eventos: [{ type: 'message_start' }, texto('Corte '), texto('o delivery.')] });
  const eventos = await coletar(responder(cliente, validarPedido(pedidoOk)));
  assert.deepEqual(eventos, [
    { tipo: 'texto', texto: 'Corte ' },
    { tipo: 'texto', texto: 'o delivery.' },
    { tipo: 'fim' },
  ]);
  assert.equal(cliente.chamadas.length, 1);
});

test('recusa e corte por tamanho viram aviso', async () => {
  let ev = await coletar(responder(clienteFalso({ final: { stop_reason: 'refusal' } }), validarPedido(pedidoOk)));
  assert.equal(ev[0].tipo, 'aviso');
  assert.match(ev[0].texto, /não pôde responder/);
  ev = await coletar(responder(clienteFalso({ eventos: [texto('...')], final: { stop_reason: 'max_tokens' } }), validarPedido(pedidoOk)));
  assert.deepEqual(ev.map((e) => e.tipo), ['texto', 'aviso', 'fim']);
});

test('erros da API viram mensagem amigável, sem vazar detalhes', async () => {
  const erroAuth = new Anthropic.AuthenticationError(401, { error: { message: 'invalid x-api-key sk-ant-secreta' } }, 'invalid x-api-key', new Headers());
  const original = console.error;
  console.error = () => {};
  try {
    const ev = await coletar(responder(clienteFalso({ erro: erroAuth }), validarPedido(pedidoOk)));
    assert.equal(ev.length, 1);
    assert.equal(ev[0].tipo, 'erro');
    assert.match(ev[0].texto, /chave de API/);
    assert.doesNotMatch(ev[0].texto, /sk-ant/);
  } finally {
    console.error = original;
  }
});
