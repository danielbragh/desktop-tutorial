// Regras de negócio do app, sem nada de tela: categorias, totais do mês,
// diagnóstico e o resumo que vai para o agente de IA. É usado pelo navegador
// (site/js/app.js) e pelos testes (test/financas.test.js).
//
// Valores são guardados em CENTAVOS (inteiros) para não acumular erro de
// arredondamento de ponto flutuante (0,1 + 0,2 ≠ 0,3).

export const CATEGORIAS = {
  entrada: [
    { id: 'salario', nome: 'Salário' },
    { id: 'renda-extra', nome: 'Renda extra / bicos' },
    { id: 'beneficios', nome: 'Benefícios (VA, VR, auxílios)' },
    { id: 'rendimentos', nome: 'Rendimentos' },
    { id: 'outras-entradas', nome: 'Outras entradas' },
  ],
  // grupo: "essencial" = difícil de cortar no curto prazo;
  //        "variavel"  = dá para reduzir já no próximo mês;
  //        "divida"    = pagamento de dívida (parcela, fatura em atraso, empréstimo).
  saida: [
    { id: 'moradia', nome: 'Moradia (aluguel, condomínio, IPTU)', grupo: 'essencial' },
    { id: 'contas', nome: 'Contas da casa (luz, água, gás, internet)', grupo: 'essencial' },
    { id: 'mercado', nome: 'Mercado', grupo: 'essencial' },
    { id: 'transporte', nome: 'Transporte', grupo: 'essencial' },
    { id: 'saude', nome: 'Saúde', grupo: 'essencial' },
    { id: 'educacao', nome: 'Educação', grupo: 'essencial' },
    { id: 'restaurantes', nome: 'Restaurantes e delivery', grupo: 'variavel' },
    { id: 'lazer', nome: 'Lazer', grupo: 'variavel' },
    { id: 'compras', nome: 'Compras (roupas, eletrônicos etc.)', grupo: 'variavel' },
    { id: 'assinaturas', nome: 'Assinaturas (streaming, apps)', grupo: 'variavel' },
    { id: 'cuidados', nome: 'Cuidados pessoais', grupo: 'variavel' },
    { id: 'outras-saidas', nome: 'Outras saídas', grupo: 'variavel' },
    { id: 'dividas', nome: 'Pagamento de dívidas / parcelas', grupo: 'divida' },
  ],
};

const MAPA_CATEGORIAS = new Map(
  [...CATEGORIAS.entrada.map((c) => ({ ...c, tipo: 'entrada' })), ...CATEGORIAS.saida.map((c) => ({ ...c, tipo: 'saida' }))].map((c) => [c.id, c])
);

export function categoria(id) {
  return MAPA_CATEGORIAS.get(id) || { id, nome: id, grupo: 'variavel' };
}

// ---------- Dinheiro ----------

// "1.234,56" | "1234,56" | "1234.56" | "R$ 50" -> centavos (inteiro). Inválido -> NaN.
export function paraCentavos(texto) {
  if (typeof texto === 'number') return Math.round(texto * 100);
  let s = String(texto ?? '').replace(/R\$/gi, '').replace(/\s/g, '');
  if (!s) return NaN;
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
  if (!/^-?\d+(\.\d{1,2})?$/.test(s)) return NaN;
  return Math.round(Number(s) * 100);
}

const FORMATO_BRL = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

export function formatarReais(centavos) {
  return FORMATO_BRL.format((centavos || 0) / 100);
}

export function centavosParaReais(centavos) {
  return Math.round(centavos) / 100;
}

// ---------- Datas ----------

export function mesDe(dataISO) {
  return String(dataISO).slice(0, 7); // "2026-11-26" -> "2026-11"
}

export function mesAnterior(mes, passos = 1) {
  let [a, m] = mes.split('-').map(Number);
  m -= passos;
  while (m < 1) {
    m += 12;
    a -= 1;
  }
  while (m > 12) {
    m -= 12;
    a += 1;
  }
  return `${a}-${String(m).padStart(2, '0')}`;
}

const NOMES_MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];

export function nomeDoMes(mes) {
  const [a, m] = mes.split('-').map(Number);
  return `${NOMES_MESES[m - 1]} de ${a}`;
}

// ---------- Validação ----------

export function validarLancamento(l) {
  const erros = [];
  if (l.tipo !== 'entrada' && l.tipo !== 'saida') erros.push('Escolha se é entrada ou saída.');
  if (!Number.isInteger(l.valor) || l.valor <= 0) erros.push('Informe um valor maior que zero.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(l.data || '')) erros.push('Informe a data.');
  const cat = MAPA_CATEGORIAS.get(l.categoria);
  if (!cat || cat.tipo !== l.tipo) erros.push('Escolha uma categoria.');
  if ((l.descricao || '').length > 120) erros.push('Descrição com no máximo 120 caracteres.');
  return erros;
}

export function validarDivida(d) {
  const erros = [];
  if (!(d.nome || '').trim()) erros.push('Dê um nome para a dívida (ex.: cartão Nubank).');
  if (!Number.isInteger(d.saldo) || d.saldo <= 0) erros.push('Informe quanto falta pagar.');
  if (!Number.isFinite(d.jurosMes) || d.jurosMes < 0 || d.jurosMes > 50) erros.push('Juros ao mês entre 0 e 50%.');
  if (!Number.isInteger(d.parcela) || d.parcela < 0) erros.push('Informe a parcela mensal (0 se não houver).');
  return erros;
}

// ---------- Cálculos ----------

export function lancamentosDoMes(lancamentos, mes) {
  return lancamentos.filter((l) => mesDe(l.data) === mes);
}

export function resumoDoMes(lancamentos, mes) {
  const doMes = lancamentosDoMes(lancamentos, mes);
  let entradas = 0;
  let saidas = 0;
  const grupos = { essencial: 0, variavel: 0, divida: 0 };
  const porCat = new Map();
  for (const l of doMes) {
    if (l.tipo === 'entrada') {
      entradas += l.valor;
      continue;
    }
    saidas += l.valor;
    const cat = categoria(l.categoria);
    grupos[cat.grupo] = (grupos[cat.grupo] || 0) + l.valor;
    porCat.set(l.categoria, (porCat.get(l.categoria) || 0) + l.valor);
  }
  const porCategoria = [...porCat.entries()]
    .map(([id, total]) => ({ id, nome: categoria(id).nome, grupo: categoria(id).grupo, total, pct: saidas ? total / saidas : 0 }))
    .sort((a, b) => b.total - a.total);
  return { mes, entradas, saidas, saldo: entradas - saidas, grupos, porCategoria, quantidade: doMes.length };
}

// Saldo de tudo o que entrou menos tudo o que saiu até o fim do mês (inclusive).
export function saldoAcumulado(lancamentos, ateMes) {
  return lancamentos.filter((l) => mesDe(l.data) <= ateMes).reduce((s, l) => s + (l.tipo === 'entrada' ? l.valor : -l.valor), 0);
}

// Juros que a dívida gera em um mês, sobre o saldo atual (juros simples do mês).
export function jurosDoMes(divida) {
  return Math.round(divida.saldo * (divida.jurosMes / 100));
}

// Meses para quitar pagando "parcela" por mês com juros compostos mensais.
// Retorna Infinity se a parcela não cobre nem os juros.
export function mesesParaQuitar(divida) {
  const i = divida.jurosMes / 100;
  if (divida.parcela <= 0) return Infinity;
  if (i === 0) return Math.ceil(divida.saldo / divida.parcela);
  if (divida.parcela <= divida.saldo * i) return Infinity;
  return Math.ceil(-Math.log(1 - (i * divida.saldo) / divida.parcela) / Math.log(1 + i));
}

// Diagnóstico por regras fixas e explicáveis: cada alerta diz qual número o
// gerou. Não depende da IA — serve de base para a conversa com o agente.
export function diagnostico(lancamentos, dividas, mes) {
  const atual = resumoDoMes(lancamentos, mes);
  const anteriores = [1, 2, 3].map((p) => resumoDoMes(lancamentos, mesAnterior(mes, p))).filter((r) => r.quantidade > 0);
  const acumulado = saldoAcumulado(lancamentos, mes);
  const totalDividas = dividas.reduce((s, d) => s + d.saldo, 0);
  const parcelas = dividas.reduce((s, d) => s + d.parcela, 0);
  const juros = dividas.reduce((s, d) => s + jurosDoMes(d), 0);
  const taxaPoupanca = atual.entradas ? atual.saldo / atual.entradas : null;
  const comprometimento = atual.entradas ? parcelas / atual.entradas : null;
  const mediaSaidas = anteriores.length ? Math.round(anteriores.reduce((s, r) => s + r.saidas, 0) / anteriores.length) : null;

  const alertas = [];
  if (atual.quantidade === 0) {
    alertas.push({ nivel: 'info', texto: 'Nenhum lançamento neste mês ainda.' });
  } else {
    if (atual.saldo < 0) alertas.push({ nivel: 'critico', texto: `Você gastou ${formatarReais(-atual.saldo)} a mais do que recebeu neste mês.` });
    if (acumulado < 0) alertas.push({ nivel: 'critico', texto: `Somando todos os meses lançados, o saldo está negativo em ${formatarReais(-acumulado)}.` });
    if (atual.entradas === 0 && atual.saidas > 0) alertas.push({ nivel: 'atencao', texto: 'Há saídas lançadas, mas nenhuma entrada neste mês.' });
    if (taxaPoupanca !== null && taxaPoupanca >= 0 && taxaPoupanca < 0.1) {
      alertas.push({ nivel: 'atencao', texto: `Sobrou ${(taxaPoupanca * 100).toFixed(0)}% da renda. O ideal é guardar pelo menos 10%.` });
    }
    if (atual.entradas && atual.grupos.variavel / atual.entradas > 0.3) {
      alertas.push({
        nivel: 'atencao',
        texto: `Gastos variáveis (lazer, delivery, compras…) somam ${((atual.grupos.variavel / atual.entradas) * 100).toFixed(0)}% da renda. Referência: até 30%.`,
      });
    }
    if (mediaSaidas && atual.saidas > mediaSaidas * 1.15) {
      alertas.push({ nivel: 'atencao', texto: `Saídas ${(((atual.saidas - mediaSaidas) / mediaSaidas) * 100).toFixed(0)}% acima da média dos meses anteriores (${formatarReais(mediaSaidas)}).` });
    }
  }
  if (comprometimento !== null && comprometimento > 0.3) {
    alertas.push({ nivel: 'critico', texto: `Parcelas de dívidas comprometem ${(comprometimento * 100).toFixed(0)}% da renda. Acima de 30% é zona de risco.` });
  }
  for (const d of dividas) {
    if (d.parcela > 0 && mesesParaQuitar(d) === Infinity) {
      alertas.push({ nivel: 'critico', texto: `A parcela de "${d.nome}" não cobre nem os juros (${formatarReais(jurosDoMes(d))}/mês): a dívida só cresce.` });
    }
    if (d.jurosMes >= 8) alertas.push({ nivel: 'atencao', texto: `"${d.nome}" cobra ${String(d.jurosMes).replace('.', ',')}% ao mês — típico de rotativo/cheque especial. Priorize trocar por uma dívida mais barata.` });
  }
  if (!alertas.some((a) => a.nivel !== 'info') && atual.quantidade > 0) alertas.push({ nivel: 'ok', texto: 'Nenhum sinal de alerta neste mês.' });

  return {
    mes,
    atual,
    acumulado,
    noVermelho: atual.saldo < 0 || acumulado < 0,
    taxaPoupanca,
    comprometimento,
    mediaSaidas,
    totalDividas,
    parcelas,
    juros,
    alertas,
  };
}

// O que é enviado ao agente de IA: só totais, categorias, as maiores saídas do
// mês e as dívidas. A tela "Assistente" mostra exatamente este objeto.
export function contextoParaAgente(lancamentos, dividas, mes) {
  const d = diagnostico(lancamentos, dividas, mes);
  const reais = centavosParaReais;
  const meses = [0, 1, 2, 3, 4, 5].map((p) => resumoDoMes(lancamentos, mesAnterior(mes, p))).filter((r) => r.quantidade > 0);
  const maioresSaidas = lancamentosDoMes(lancamentos, mes)
    .filter((l) => l.tipo === 'saida')
    .sort((a, b) => b.valor - a.valor)
    .slice(0, 15)
    .map((l) => ({ data: l.data, valor: reais(l.valor), categoria: categoria(l.categoria).nome, descricao: (l.descricao || '').slice(0, 80), fixo: !!l.fixo }));

  return {
    moeda: 'BRL',
    mes_analisado: mes,
    meses: meses.map((r) => ({
      mes: r.mes,
      entradas: reais(r.entradas),
      saidas: reais(r.saidas),
      saldo: reais(r.saldo),
      saidas_por_grupo: { essenciais: reais(r.grupos.essencial), variaveis: reais(r.grupos.variavel), pagamento_de_dividas: reais(r.grupos.divida) },
      saidas_por_categoria: r.porCategoria.map((c) => ({ categoria: c.nome, total: reais(c.total) })),
    })),
    saldo_acumulado_ate_o_mes: reais(d.acumulado),
    maiores_saidas_do_mes: maioresSaidas,
    dividas: dividas.map((x) => ({
      nome: x.nome.slice(0, 60),
      saldo_devedor: reais(x.saldo),
      juros_ao_mes_pct: x.jurosMes,
      parcela_mensal: reais(x.parcela),
      juros_gerados_por_mes: reais(jurosDoMes(x)),
      meses_para_quitar_com_a_parcela_atual: Number.isFinite(mesesParaQuitar(x)) ? mesesParaQuitar(x) : 'nunca (parcela não cobre os juros)',
    })),
    indicadores: {
      taxa_de_poupanca_pct: d.taxaPoupanca === null ? null : Math.round(d.taxaPoupanca * 1000) / 10,
      comprometimento_da_renda_com_parcelas_pct: d.comprometimento === null ? null : Math.round(d.comprometimento * 1000) / 10,
      juros_totais_por_mes: reais(d.juros),
      media_de_saidas_meses_anteriores: d.mediaSaidas === null ? null : reais(d.mediaSaidas),
    },
    alertas_automaticos: d.alertas.filter((a) => a.nivel !== 'info').map((a) => a.texto),
  };
}

// ---------- Exportação ----------

export function paraCSV(lancamentos) {
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const linhas = [['data', 'tipo', 'categoria', 'descricao', 'valor', 'fixo'].join(';')];
  for (const l of [...lancamentos].sort((a, b) => a.data.localeCompare(b.data))) {
    const valor = ((l.tipo === 'saida' ? -l.valor : l.valor) / 100).toFixed(2).replace('.', ',');
    linhas.push([l.data, l.tipo, esc(categoria(l.categoria).nome), esc(l.descricao), valor, l.fixo ? 'sim' : 'não'].join(';'));
  }
  return '﻿' + linhas.join('\r\n');
}
