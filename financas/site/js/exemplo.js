// Dados fictícios de 3 meses (o mês escolhido e os 2 anteriores) de alguém
// que está entrando no vermelho: renda de R$ 4.200, cartão no rotativo,
// cheque especial e gastos variáveis altos. Só para experimentar o app.
import { mesAnterior } from './financas.js';

const FIXOS = [
  ['entrada', 'salario', 'Salário', 420000, 5],
  ['saida', 'moradia', 'Aluguel', 135000, 10],
  ['saida', 'contas', 'Luz', 18000, 12],
  ['saida', 'contas', 'Internet e celular', 15000, 15],
  ['saida', 'assinaturas', 'Streaming (3 serviços)', 8990, 8],
  ['saida', 'transporte', 'Transporte por app e ônibus', 32000, 28],
  ['saida', 'dividas', 'Parcela do empréstimo pessoal', 48000, 20],
];

// [tipo, categoria, descrição, valor em centavos, dia] — variam por mês
const VARIAVEIS = [
  [
    ['saida', 'mercado', 'Mercado', 68000, 6],
    ['saida', 'restaurantes', 'Delivery', 31000, 14],
    ['saida', 'lazer', 'Bar com amigos', 18000, 21],
    ['saida', 'compras', 'Roupas', 25000, 23],
    ['saida', 'dividas', 'Pagamento mínimo do cartão', 30000, 25],
  ],
  [
    ['saida', 'mercado', 'Mercado', 72000, 6],
    ['saida', 'restaurantes', 'Delivery', 42000, 14],
    ['saida', 'lazer', 'Show', 32000, 18],
    ['saida', 'saude', 'Farmácia', 9000, 19],
    ['entrada', 'renda-extra', 'Freela', 60000, 22],
    ['saida', 'dividas', 'Pagamento mínimo do cartão', 30000, 25],
  ],
  [
    ['saida', 'mercado', 'Mercado', 75000, 6],
    ['saida', 'restaurantes', 'Delivery', 52000, 14],
    ['saida', 'compras', 'Fone de ouvido parcelado', 35000, 16],
    ['saida', 'lazer', 'Cinema e jantar', 22000, 20],
    ['saida', 'cuidados', 'Salão / barbearia', 12000, 21],
    ['saida', 'dividas', 'Pagamento mínimo do cartão', 30000, 25],
  ],
];

export function gerarExemplo(mesAtual) {
  const lancamentos = [];
  let n = 0;
  [2, 1, 0].forEach((passos, idx) => {
    const mes = mesAnterior(mesAtual, passos);
    for (const [tipo, categoria, descricao, valor, dia] of [...FIXOS, ...VARIAVEIS[idx]]) {
      lancamentos.push({
        id: `exemplo-${++n}`,
        criadoEm: n,
        tipo,
        categoria,
        descricao,
        valor,
        data: `${mes}-${String(dia).padStart(2, '0')}`,
        fixo: FIXOS.some((f) => f[2] === descricao),
      });
    }
  });
  const dividas = [
    { id: 'exemplo-d1', nome: 'Cartão de crédito (rotativo)', saldo: 380000, jurosMes: 13.5, parcela: 30000 },
    { id: 'exemplo-d2', nome: 'Cheque especial', saldo: 90000, jurosMes: 7.9, parcela: 0 },
    { id: 'exemplo-d3', nome: 'Empréstimo pessoal', saldo: 720000, jurosMes: 3.2, parcela: 48000 },
  ];
  return { lancamentos, dividas };
}
