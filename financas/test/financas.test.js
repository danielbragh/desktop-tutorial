import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  contextoParaAgente,
  diagnostico,
  jurosDoMes,
  mesAnterior,
  mesesParaQuitar,
  paraCSV,
  paraCentavos,
  resumoDoMes,
  saldoAcumulado,
  validarLancamento,
} from '../site/js/financas.js';
import { gerarExemplo } from '../site/js/exemplo.js';

const l = (tipo, categoria, valor, data, extra = {}) => ({ id: Math.random().toString(), tipo, categoria, valor, data, descricao: '', ...extra });

test('paraCentavos entende os formatos brasileiros e recusa lixo', () => {
  assert.equal(paraCentavos('1.234,56'), 123456);
  assert.equal(paraCentavos('1234,5'), 123450);
  assert.equal(paraCentavos('R$ 50'), 5000);
  assert.equal(paraCentavos('19.90'), 1990);
  assert.equal(paraCentavos('1.000'), 100000);
  assert.equal(paraCentavos('0,1') + paraCentavos('0,2'), 30); // sem erro de ponto flutuante
  assert.ok(Number.isNaN(paraCentavos('abc')));
  assert.ok(Number.isNaN(paraCentavos('')));
  assert.ok(Number.isNaN(paraCentavos('1,234')));
});

test('mesAnterior atravessa a virada do ano', () => {
  assert.equal(mesAnterior('2026-01'), '2025-12');
  assert.equal(mesAnterior('2026-03', 14), '2025-01');
  assert.equal(mesAnterior('2026-12', -1), '2027-01');
});

test('resumoDoMes soma por tipo, grupo e categoria só do mês pedido', () => {
  const ls = [
    l('entrada', 'salario', 300000, '2026-11-05'),
    l('saida', 'moradia', 100000, '2026-11-10'),
    l('saida', 'restaurantes', 30000, '2026-11-12'),
    l('saida', 'restaurantes', 20000, '2026-11-20'),
    l('saida', 'dividas', 50000, '2026-11-25'),
    l('saida', 'lazer', 99999, '2026-10-30'), // outro mês
  ];
  const r = resumoDoMes(ls, '2026-11');
  assert.equal(r.entradas, 300000);
  assert.equal(r.saidas, 200000);
  assert.equal(r.saldo, 100000);
  assert.deepEqual(r.grupos, { essencial: 100000, variavel: 50000, divida: 50000 });
  assert.equal(r.porCategoria[0].id, 'moradia');
  assert.equal(r.porCategoria.find((c) => c.id === 'restaurantes').total, 50000);
  assert.equal(saldoAcumulado(ls, '2026-11'), 300000 - 200000 - 99999);
});

test('juros e prazo de quitação', () => {
  const d = { saldo: 100000, jurosMes: 10, parcela: 5000 };
  assert.equal(jurosDoMes(d), 10000);
  assert.equal(mesesParaQuitar(d), Infinity); // parcela < juros
  assert.equal(mesesParaQuitar({ saldo: 120000, jurosMes: 0, parcela: 10000 }), 12);
  // 10.000 a 2% a.m. com parcela de 1.000: n = -ln(1 - 0,02*10000/1000)/ln(1,02) ≈ 11,27 -> 12
  assert.equal(mesesParaQuitar({ saldo: 1000000, jurosMes: 2, parcela: 100000 }), 12);
});

test('diagnóstico aponta vermelho, rotativo e parcela que não cobre os juros', () => {
  const { lancamentos, dividas } = gerarExemplo('2026-11');
  const d = diagnostico(lancamentos, dividas, '2026-11');
  assert.equal(d.atual.entradas, 420000);
  assert.equal(d.atual.saidas, 482990);
  assert.equal(d.noVermelho, true);
  const textos = d.alertas.map((a) => a.texto).join('\n');
  assert.match(textos, /gastou R\$\s?629,90 a mais/);
  assert.match(textos, /não cobre nem os juros/);
  assert.match(textos, /13,5% ao mês/);
});

test('mês sem lançamentos não gera alerta de vermelho', () => {
  const d = diagnostico([], [], '2026-11');
  assert.equal(d.noVermelho, false);
  assert.deepEqual(d.alertas.map((a) => a.nivel), ['info']);
});

test('contexto para o agente traz reais (não centavos) e limita as maiores saídas a 15', () => {
  const ls = Array.from({ length: 30 }, (_, i) => l('saida', 'compras', 1000 * (i + 1), '2026-11-10', { descricao: `item ${i}` }));
  ls.push(l('entrada', 'salario', 500000, '2026-11-05'));
  const c = contextoParaAgente(ls, [{ nome: 'Cartão', saldo: 200000, jurosMes: 12, parcela: 10000 }], '2026-11');
  assert.equal(c.maiores_saidas_do_mes.length, 15);
  assert.equal(c.maiores_saidas_do_mes[0].valor, 300);
  assert.equal(c.meses[0].entradas, 5000);
  assert.equal(c.dividas[0].juros_gerados_por_mes, 240);
  assert.match(String(c.dividas[0].meses_para_quitar_com_a_parcela_atual), /nunca/);
  assert.ok(JSON.stringify(c).length < 40000);
});

test('validação de lançamento', () => {
  assert.deepEqual(validarLancamento(l('saida', 'mercado', 1000, '2026-11-01')), []);
  assert.ok(validarLancamento(l('saida', 'salario', 1000, '2026-11-01')).length); // categoria de entrada numa saída
  assert.ok(validarLancamento(l('saida', 'mercado', 0, '2026-11-01')).length);
  assert.ok(validarLancamento(l('saida', 'mercado', NaN, '2026-11-01')).length);
});

test('CSV usa ; e vírgula decimal, com saídas negativas', () => {
  const csv = paraCSV([l('saida', 'mercado', 12345, '2026-11-01', { descricao: 'Feira "boa"' })]);
  assert.match(csv, /2026-11-01;saida;"Mercado";"Feira ""boa""";-123,45;não/);
});
