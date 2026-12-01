import {
  CATEGORIAS,
  categoria,
  contextoParaAgente,
  diagnostico,
  formatarReais,
  jurosDoMes,
  lancamentosDoMes,
  mesAnterior,
  mesDe,
  mesesParaQuitar,
  nomeDoMes,
  paraCSV,
  paraCentavos,
  resumoDoMes,
  validarDivida,
  validarLancamento,
} from './financas.js';
import { renderizarMarkdown } from './markdown.js';
import { gerarExemplo } from './exemplo.js';

// Dois modos de guardar os dados:
//  - "conta": o servidor tem banco de dados; os dados ficam na conta da pessoa
//    (PostgreSQL) e aparecem em qualquer aparelho.
//  - "local": servidor sem banco; os dados ficam só no navegador.
const CHAVE_LOCAL = 'financas:v1';
const CHAVE_MODO = 'financas:modo';
const $ = (s) => document.querySelector(s);
const el = (tag, props = {}, ...filhos) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v);
  }
  for (const f of filhos) if (f != null) e.append(f);
  return e;
};

// ---------- Estado ----------

function hojeISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function estadoVazio() {
  return { lancamentos: [], dividas: [], conversa: null, codigo: '' };
}

function lerJSONLocal(chave) {
  try {
    return JSON.parse(localStorage.getItem(chave) || 'null');
  } catch {
    return null;
  }
}

function carregarLocal() {
  const e = lerJSONLocal(CHAVE_LOCAL);
  if (!e) return estadoVazio();
  return { ...estadoVazio(), ...e, lancamentos: Array.isArray(e.lancamentos) ? e.lancamentos : [], dividas: Array.isArray(e.dividas) ? e.dividas : [] };
}

let modo = 'local';
let usuario = null;
let estado = estadoVazio();
let mes = mesDe(hojeISO());
let filtro = 'todos';
let abaAtual = 'resumo';
let statusServidor = null;
let enviando = false;

const chaveConversa = () => `financas:conversa:${usuario?.id}`;

// No modo conta, o navegador guarda só a conversa com o assistente; os dados
// em si ficam no banco.
function salvar() {
  try {
    if (modo === 'conta') localStorage.setItem(chaveConversa(), JSON.stringify(estado.conversa));
    else localStorage.setItem(CHAVE_LOCAL, JSON.stringify(estado));
  } catch {
    if (modo === 'local') alert('Não foi possível salvar neste navegador (armazenamento cheio ou bloqueado). Faça um backup em "Dados".');
  }
}

function novoId() {
  return crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2);
}

// ---------- Servidor ----------

async function api(metodo, caminho, corpo) {
  const r = await fetch(`/api/${caminho}`, {
    method: metodo,
    credentials: 'same-origin',
    headers: { 'X-Financas': '1', ...(corpo !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: corpo !== undefined ? JSON.stringify(corpo) : undefined,
  }).catch(() => {
    throw new Error('Sem conexão com o servidor. Verifique a internet e tente de novo.');
  });
  const dados = await r.json().catch(() => ({}));
  if (r.status === 401 && modo === 'conta' && !caminho.startsWith('conta/')) {
    usuario = null;
    mostrarTelaConta('Sua sessão expirou. Entre de novo.');
  }
  if (!r.ok) throw new Error(dados.erro || `Erro ${r.status}`);
  return dados;
}

const semId = ({ id, criadoEm, ...resto }) => resto;

// Todas as alterações passam por aqui: no modo conta vão ao servidor primeiro
// e só entram na tela se o banco gravou.
const repo = {
  async criarLancamentos(lista) {
    if (modo === 'conta') estado.lancamentos.push(...(await api('POST', 'lancamentos', { lancamentos: lista })).lancamentos);
    else estado.lancamentos.push(...lista.map((l) => ({ id: novoId(), criadoEm: Date.now(), ...l })));
    salvar();
  },
  async atualizarLancamento(original, dados) {
    Object.assign(original, modo === 'conta' ? (await api('PUT', `lancamentos/${original.id}`, dados)).lancamento : dados);
    salvar();
  },
  async excluirLancamento(l) {
    if (modo === 'conta') await api('DELETE', `lancamentos/${l.id}`);
    estado.lancamentos = estado.lancamentos.filter((x) => x !== l);
    salvar();
  },
  async criarDivida(d) {
    estado.dividas.push(modo === 'conta' ? (await api('POST', 'dividas', d)).divida : { id: novoId(), ...d });
    salvar();
  },
  async atualizarDivida(original, dados) {
    Object.assign(original, modo === 'conta' ? (await api('PUT', `dividas/${original.id}`, dados)).divida : dados);
    salvar();
  },
  async excluirDivida(d) {
    if (modo === 'conta') await api('DELETE', `dividas/${d.id}`);
    estado.dividas = estado.dividas.filter((x) => x !== d);
    salvar();
  },
  async substituirTudo({ lancamentos, dividas }) {
    if (modo === 'conta') {
      const r = await api('PUT', 'dados', { lancamentos: lancamentos.map(semId), dividas: dividas.map(semId) });
      estado.lancamentos = r.lancamentos;
      estado.dividas = r.dividas;
    } else {
      estado.lancamentos = lancamentos.map((l) => ({ ...l, id: novoId(), criadoEm: l.criadoEm || Date.now() }));
      estado.dividas = dividas.map((d) => ({ ...d, id: novoId() }));
    }
    salvar();
  },
};

async function tentar(fn, ondeMostrarErro) {
  try {
    await fn();
    return true;
  } catch (e) {
    if (ondeMostrarErro) ondeMostrarErro.textContent = e.message;
    else alert(e.message);
    return false;
  }
}

// ---------- Conta ----------

function mostrarTelaConta(aviso) {
  document.body.classList.add('sem-conta');
  $('#tela-conta').hidden = false;
  if (aviso) $('#conta-aviso').textContent = aviso;
  $('#campo-convite').hidden = !statusServidor?.exigeCodigo;
  document.querySelectorAll('.google-area').forEach((g) => (g.hidden = !statusServidor?.google));
  document.querySelectorAll('dialog[open]').forEach((d) => d.close());
}

async function carregarConta() {
  const dados = await api('GET', 'dados');
  const conversa = lerJSONLocal(chaveConversa());
  estado = { ...estadoVazio(), ...dados, conversa };
  document.body.classList.remove('sem-conta');
  $('#tela-conta').hidden = true;
  irPara('resumo');

  // Dados que estavam só neste navegador (de antes de existir a conta).
  const local = carregarLocal();
  const temLocal = local.lancamentos.length || local.dividas.length;
  if (temLocal && !dados.lancamentos.length && !dados.dividas.length) {
    if (confirm(`Este aparelho tem ${local.lancamentos.length} lançamento(s) e ${local.dividas.length} dívida(s) salvos fora da conta. Enviar para a sua conta?`)) {
      const ok = await tentar(() => repo.substituirTudo(local));
      if (ok) {
        localStorage.setItem(CHAVE_LOCAL, JSON.stringify({ ...estadoVazio(), codigo: local.codigo }));
        renderizar();
      }
    }
  }
}

async function enviarFormConta(ev, caminho) {
  ev.preventDefault();
  const form = ev.target;
  const erro = form.querySelector('.erro');
  erro.textContent = '';
  const corpo = Object.fromEntries(new FormData(form));
  form.classList.add('carregando');
  const ok = await tentar(async () => {
    usuario = (await api('POST', caminho, corpo)).usuario;
  }, erro);
  form.classList.remove('carregando');
  if (!ok) return;
  form.reset();
  localStorage.setItem(CHAVE_MODO, 'conta');
  await tentar(carregarConta);
}

const ERROS_GOOGLE = {
  cancelado: 'Login com o Google cancelado.',
  'sessao-expirada': 'O login com o Google demorou demais ou foi aberto em outra aba. Tente de novo.',
  'sem-conta': 'Não há conta ligada a esse Google. Para criar uma, toque em "Criar conta" e informe o código de convite.',
  convite: 'Para criar conta é preciso o código de convite.',
  'email-nao-verificado': 'O e-mail dessa conta Google não está verificado. Verifique-o no Google ou use e-mail e senha.',
};

async function entrarComGoogle(botao) {
  const intencao = botao.dataset.google;
  const form = botao.closest('form');
  const erro = form.querySelector('.erro');
  erro.textContent = '';
  const codigo = intencao === 'cadastro' ? form.elements.codigo?.value.trim() : undefined;
  if (intencao === 'cadastro' && statusServidor?.exigeCodigo && !codigo) {
    erro.textContent = 'Informe o código de convite antes de criar a conta.';
    form.elements.codigo.focus();
    return;
  }
  form.classList.add('carregando');
  await tentar(async () => {
    const { url } = await api('POST', 'conta/google/iniciar', { intencao, codigo });
    localStorage.setItem(CHAVE_MODO, 'conta');
    location.assign(url); // vai para o Google e volta logado
  }, erro);
  form.classList.remove('carregando');
}

async function sair() {
  if (!confirm('Sair da conta neste aparelho?')) return;
  await tentar(() => api('POST', 'conta/sair'));
  try {
    localStorage.removeItem(chaveConversa());
  } catch {}
  usuario = null;
  estado = estadoVazio();
  mostrarTelaConta('Você saiu da conta.');
}

async function excluirConta() {
  const senha = prompt('Isto apaga a sua conta e TODOS os lançamentos e dívidas dela, sem volta. Para confirmar, digite a sua senha (se você só entra pelo Google, digite o seu e-mail):');
  if (!senha) return;
  const ok = await tentar(() => api('POST', 'conta/excluir', { senha, confirmacao: senha }));
  if (!ok) return;
  try {
    localStorage.removeItem(chaveConversa());
  } catch {}
  usuario = null;
  estado = estadoVazio();
  mostrarTelaConta('Conta excluída. Os dados foram apagados do banco.');
}

// ---------- Navegação ----------

function irPara(aba) {
  abaAtual = aba;
  document.body.dataset.aba = aba;
  document.querySelectorAll('.abas button').forEach((b) => {
    if (b.dataset.aba === aba) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
  document.querySelectorAll('.aba').forEach((s) => (s.hidden = s.id !== `aba-${aba}`));
  renderizar();
  window.scrollTo({ top: 0 });
}

function renderizar() {
  $('#mes-atual').textContent = nomeDoMes(mes).replace(/^./, (c) => c.toUpperCase());
  if (abaAtual === 'resumo') renderResumo();
  if (abaAtual === 'lancamentos') renderLancamentos();
  if (abaAtual === 'dividas') renderDividas();
  if (abaAtual === 'assistente') renderAssistente();
  if (abaAtual === 'dados') renderDados();
}

// ---------- Resumo ----------

function renderResumo() {
  const d = diagnostico(estado.lancamentos, estado.dividas, mes);
  const r = d.atual;
  const status = $('#status');
  status.classList.toggle('vermelho', d.noVermelho);
  status.classList.toggle('azul', !d.noVermelho && r.quantidade > 0);
  $('#status-rotulo').textContent = r.quantidade === 0 ? 'Saldo do mês' : d.noVermelho ? 'Saldo do mês · no vermelho' : 'Saldo do mês · no azul';
  $('#status-saldo').textContent = formatarReais(r.saldo);
  $('#status-entradas').textContent = formatarReais(r.entradas);
  $('#status-saidas').textContent = formatarReais(r.saidas);
  const acc = $('#status-acumulado');
  acc.textContent = formatarReais(d.acumulado);
  acc.className = d.acumulado < 0 ? 'negativo' : 'positivo';

  $('#alertas').replaceChildren(...d.alertas.map((a) => el('li', { class: a.nivel, text: a.texto })));

  const grupos = [
    ['essencial', 'Essenciais', r.grupos.essencial],
    ['variavel', 'Variáveis', r.grupos.variavel],
    ['divida', 'Dívidas', r.grupos.divida],
  ];
  $('#barra-grupos').replaceChildren(
    ...grupos.filter(([, , v]) => v > 0).map(([cls, , v]) => {
      const i = el('i', { class: cls });
      i.style.width = `${(v / r.saidas) * 100}%`;
      return i;
    })
  );
  $('#legenda-grupos').replaceChildren(
    ...grupos.map(([cls, nome, v]) => el('li', {}, el('i', { class: `ponto ${cls}` }), `${nome}: ${formatarReais(v)}${r.saidas ? ` (${Math.round((v / r.saidas) * 100)}%)` : ''}`))
  );

  const cats = $('#categorias');
  if (!r.porCategoria.length) {
    cats.replaceChildren(el('li', { class: 'vazio', text: 'Sem saídas neste mês. Toque em + para lançar.' }));
  } else {
    const maior = r.porCategoria[0].total;
    cats.replaceChildren(
      ...r.porCategoria.map((c) => {
        const barra = el('i', { class: c.grupo });
        barra.style.width = `${(c.total / maior) * 100}%`;
        return el(
          'li',
          {},
          el('div', { class: 'topo-cat' }, el('span', { text: c.nome }), el('strong', { text: `${formatarReais(c.total)} · ${Math.round(c.pct * 100)}%` })),
          el('div', { class: 'trilho' }, barra)
        );
      })
    );
  }

  const meses = [5, 4, 3, 2, 1, 0].map((p) => resumoDoMes(estado.lancamentos, mesAnterior(mes, p)));
  const teto = Math.max(1, ...meses.flatMap((m) => [m.entradas, m.saidas]));
  $('#grafico-meses').replaceChildren(
    ...meses.map((m, idx) => {
      const ent = el('i', { class: 'entrada', title: `Entradas: ${formatarReais(m.entradas)}` });
      const sai = el('i', { class: 'saida', title: `Saídas: ${formatarReais(m.saidas)}` });
      ent.style.height = `${(m.entradas / teto) * 100}%`;
      sai.style.height = `${(m.saidas / teto) * 100}%`;
      return el(
        'div',
        { class: `coluna-mes${idx === 5 ? ' atual' : ''}`, 'aria-label': `${nomeDoMes(m.mes)}: entradas ${formatarReais(m.entradas)}, saídas ${formatarReais(m.saidas)}` },
        el('div', { class: 'barras' }, ent, sai),
        el('small', { text: nomeDoMes(m.mes).slice(0, 3) })
      );
    })
  );
}

// ---------- Lançamentos ----------

function renderLancamentos() {
  const doMes = lancamentosDoMes(estado.lancamentos, mes)
    .filter((l) => filtro === 'todos' || l.tipo === filtro)
    .sort((a, b) => b.data.localeCompare(a.data) || (b.criadoEm || 0) - (a.criadoEm || 0));
  const lista = $('#lista-lancamentos');
  if (!doMes.length) {
    lista.replaceChildren(el('p', { class: 'vazio', text: 'Nenhum lançamento aqui. Toque em + para adicionar o primeiro.' }));
    return;
  }
  const r = resumoDoMes(estado.lancamentos, mes);
  const blocos = [el('div', { class: 'total-mes' }, el('span', { text: `${doMes.length} lançamento(s)` }), el('span', { text: `Saldo do mês: ${formatarReais(r.saldo)}` }))];
  const porDia = new Map();
  for (const l of doMes) porDia.set(l.data, [...(porDia.get(l.data) || []), l]);
  const fmtDia = new Intl.DateTimeFormat('pt-BR', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  for (const [data, itens] of porDia) {
    blocos.push(
      el(
        'div',
        { class: 'dia' },
        el('h3', { text: fmtDia.format(new Date(`${data}T00:00:00Z`)) }),
        el(
          'div',
          { class: 'itens' },
          ...itens.map((l) => {
            const cat = categoria(l.categoria);
            return el(
              'button',
              { type: 'button', class: 'item', onclick: () => abrirLancamento(l) },
              el('span', { class: `marcador ${l.tipo === 'entrada' ? 'ponto entrada' : cat.grupo}` }),
              el('span', { class: 'texto' }, el('strong', { text: l.descricao || cat.nome }), el('small', { text: `${cat.nome}${l.fixo ? ' · fixo' : ''}` })),
              el('span', { class: `valor ${l.tipo === 'entrada' ? 'positivo' : 'negativo'}`, text: `${l.tipo === 'entrada' ? '+' : '−'} ${formatarReais(l.valor)}` })
            );
          })
        )
      )
    );
  }
  lista.replaceChildren(...blocos);
}

function preencherCategorias(tipo, selecionada) {
  const sel = $('#form-lancamento').elements.categoria;
  sel.replaceChildren(el('option', { value: '', text: 'Escolha…' }), ...CATEGORIAS[tipo].map((c) => el('option', { value: c.id, text: c.nome })));
  sel.value = selecionada && CATEGORIAS[tipo].some((c) => c.id === selecionada) ? selecionada : '';
}

let editandoLancamento = null;

function abrirLancamento(l = null) {
  editandoLancamento = l;
  const f = $('#form-lancamento');
  f.reset();
  f.classList.remove('carregando');
  $('#erro-lancamento').textContent = '';
  $('#titulo-lancamento').textContent = l ? 'Editar lançamento' : 'Novo lançamento';
  $('#excluir-lancamento').hidden = !l;
  const tipo = l?.tipo || 'saida';
  f.elements.tipo.value = tipo;
  preencherCategorias(tipo, l?.categoria);
  f.elements.valor.value = l ? (l.valor / 100).toFixed(2).replace('.', ',') : '';
  const hoje = hojeISO();
  f.elements.data.value = l?.data || (mesDe(hoje) === mes ? hoje : `${mes}-01`);
  f.elements.descricao.value = l?.descricao || '';
  f.elements.fixo.checked = !!l?.fixo;
  $('#dialogo-lancamento').showModal();
  if (!l) f.elements.valor.focus();
}

async function salvarLancamento(ev) {
  ev.preventDefault();
  const form = ev.target;
  const f = form.elements;
  const dados = {
    tipo: f.tipo.value,
    valor: paraCentavos(f.valor.value),
    data: f.data.value,
    categoria: f.categoria.value,
    descricao: f.descricao.value.trim(),
    fixo: f.fixo.checked,
  };
  const erros = validarLancamento(dados);
  if (erros.length) {
    $('#erro-lancamento').textContent = erros.join(' ');
    return;
  }
  form.classList.add('carregando');
  const ok = await tentar(() => (editandoLancamento ? repo.atualizarLancamento(editandoLancamento, dados) : repo.criarLancamentos([dados])), $('#erro-lancamento'));
  form.classList.remove('carregando');
  if (!ok) return;
  $('#dialogo-lancamento').close();
  if (mesDe(dados.data) !== mes) mes = mesDe(dados.data);
  renderizar();
}

async function excluirLancamento() {
  if (!editandoLancamento || !confirm('Excluir este lançamento?')) return;
  if (!(await tentar(() => repo.excluirLancamento(editandoLancamento), $('#erro-lancamento')))) return;
  $('#dialogo-lancamento').close();
  renderizar();
}

async function repetirFixos() {
  const anterior = mesAnterior(mes);
  const fixos = lancamentosDoMes(estado.lancamentos, anterior).filter((l) => l.fixo);
  if (!fixos.length) {
    alert(`Nenhum lançamento marcado como fixo em ${nomeDoMes(anterior)}.`);
    return;
  }
  const jaTem = new Set(lancamentosDoMes(estado.lancamentos, mes).filter((l) => l.fixo).map((l) => `${l.tipo}|${l.categoria}|${l.descricao}`));
  const novos = fixos.filter((l) => !jaTem.has(`${l.tipo}|${l.categoria}|${l.descricao}`));
  if (!novos.length) {
    alert('Os fixos do mês anterior já estão neste mês.');
    return;
  }
  if (!confirm(`Copiar ${novos.length} lançamento(s) fixo(s) de ${nomeDoMes(anterior)} para ${nomeDoMes(mes)}?`)) return;
  const [a, m] = mes.split('-').map(Number);
  const ultimoDia = new Date(Date.UTC(a, m, 0)).getUTCDate();
  const copias = novos.map((l) => {
    const dia = Math.min(Number(l.data.slice(8, 10)), ultimoDia);
    return { ...semId(l), data: `${mes}-${String(dia).padStart(2, '0')}` };
  });
  await tentar(() => repo.criarLancamentos(copias));
  renderizar();
}

// ---------- Dívidas ----------

function renderDividas() {
  const ordenadas = [...estado.dividas].sort((a, b) => b.jurosMes - a.jurosMes || a.saldo - b.saldo);
  const total = estado.dividas.reduce((s, d) => s + d.saldo, 0);
  const parcelas = estado.dividas.reduce((s, d) => s + d.parcela, 0);
  const juros = estado.dividas.reduce((s, d) => s + jurosDoMes(d), 0);
  $('#dividas-totais').replaceChildren(
    el('div', {}, el('span', { class: 'rotulo', text: 'Total devido' }), el('strong', { class: 'negativo', text: formatarReais(total) })),
    el('div', {}, el('span', { class: 'rotulo', text: 'Parcelas/mês' }), el('strong', { text: formatarReais(parcelas) })),
    el('div', {}, el('span', { class: 'rotulo', text: 'Juros/mês' }), el('strong', { class: 'negativo', text: formatarReais(juros) }))
  );
  const lista = $('#lista-dividas');
  if (!ordenadas.length) {
    lista.replaceChildren(el('p', { class: 'vazio', text: 'Nenhuma dívida cadastrada. Se você tem cartão parcelado, cheque especial ou empréstimo, cadastre aqui: o assistente usa isso para montar o plano.' }));
    return;
  }
  lista.replaceChildren(
    ...ordenadas.map((d, i) => {
      const meses = mesesParaQuitar(d);
      const prazo = meses === Infinity ? (d.parcela > 0 ? 'Nunca: parcela menor que os juros' : 'Sem pagamento mensal') : meses <= 1 ? '1 mês' : `${meses} meses`;
      return el(
        'div',
        { class: 'cartao cartao-divida', role: 'button', tabindex: '0', onclick: () => abrirDivida(d), onkeydown: (e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), abrirDivida(d)) },
        el('div', { class: 'cabeca' }, el('strong', {}, el('span', { class: 'ordem', text: `${i + 1}º` }), d.nome), el('span', { class: 'negativo', text: formatarReais(d.saldo) })),
        el(
          'dl',
          {},
          el('div', {}, el('dt', { text: 'Juros ao mês' }), el('dd', { text: `${String(d.jurosMes).replace('.', ',')}%` })),
          el('div', {}, el('dt', { text: 'Juros gerados/mês' }), el('dd', { class: 'negativo', text: formatarReais(jurosDoMes(d)) })),
          el('div', {}, el('dt', { text: 'Pagamento mensal' }), el('dd', { text: formatarReais(d.parcela) })),
          el('div', {}, el('dt', { text: 'Quita em' }), el('dd', { class: meses === Infinity ? 'alerta' : '', text: prazo }))
        )
      );
    })
  );
}

let editandoDivida = null;

function abrirDivida(d = null) {
  editandoDivida = d;
  const f = $('#form-divida');
  f.reset();
  f.classList.remove('carregando');
  $('#erro-divida').textContent = '';
  $('#titulo-divida').textContent = d ? 'Editar dívida' : 'Nova dívida';
  $('#excluir-divida').hidden = !d;
  if (d) {
    f.elements.nome.value = d.nome;
    f.elements.saldo.value = (d.saldo / 100).toFixed(2).replace('.', ',');
    f.elements.jurosMes.value = String(d.jurosMes).replace('.', ',');
    f.elements.parcela.value = (d.parcela / 100).toFixed(2).replace('.', ',');
  }
  $('#dialogo-divida').showModal();
}

async function salvarDivida(ev) {
  ev.preventDefault();
  const form = ev.target;
  const f = form.elements;
  const juros = Number(String(f.jurosMes.value).replace('%', '').replace(',', '.').trim());
  const dados = {
    nome: f.nome.value.trim(),
    saldo: paraCentavos(f.saldo.value),
    jurosMes: f.jurosMes.value.trim() === '' ? NaN : juros,
    parcela: f.parcela.value.trim() === '' ? 0 : paraCentavos(f.parcela.value),
  };
  const erros = validarDivida(dados);
  if (erros.length) {
    $('#erro-divida').textContent = erros.join(' ');
    return;
  }
  form.classList.add('carregando');
  const ok = await tentar(() => (editandoDivida ? repo.atualizarDivida(editandoDivida, dados) : repo.criarDivida(dados)), $('#erro-divida'));
  form.classList.remove('carregando');
  if (!ok) return;
  $('#dialogo-divida').close();
  renderizar();
}

async function excluirDivida() {
  if (!editandoDivida || !confirm(`Excluir "${editandoDivida.nome}"?`)) return;
  if (!(await tentar(() => repo.excluirDivida(editandoDivida), $('#erro-divida')))) return;
  $('#dialogo-divida').close();
  renderizar();
}

// ---------- Assistente ----------

// Só no modo local o assistente é protegido por código; no modo conta,
// pelo login.
const precisaCodigo = () => modo === 'local' && statusServidor?.exigeCodigo && !estado.codigo;

function contextoAtual() {
  return contextoParaAgente(estado.lancamentos, estado.dividas, mes);
}

function renderAssistente() {
  const conv = estado.conversa;
  const indisponivel = $('#assistente-indisponivel');
  if (statusServidor && !statusServidor.assistente) {
    indisponivel.hidden = false;
    indisponivel.textContent = statusServidor.offline
      ? 'Sem conexão com o servidor. O assistente volta quando a internet voltar.'
      : 'O assistente de IA não está configurado neste servidor (falta a chave ANTHROPIC_API_KEY). Veja o README do app.';
  } else indisponivel.hidden = true;
  $('#assistente-codigo').hidden = !precisaCodigo();

  const contexto = conv?.contexto || contextoAtual();
  $('#contexto-enviado').textContent = JSON.stringify(contexto, null, 2);
  $('#conversa-info').textContent = conv
    ? `Conversa sobre ${nomeDoMes(conv.mes)}, com os dados de ${new Date(conv.inicio).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}. Mudou algo? Toque em "Nova conversa".`
    : `A conversa vai usar os dados de ${nomeDoMes(mes)}.`;

  const msgs = conv?.mensagens || [];
  $('#chat').replaceChildren(...msgs.map((m) => balao(m)));
  $('#sugestoes').hidden = msgs.length > 0;
  $('#enviar').disabled = enviando;
}

function balao(m) {
  if (m.papel === 'usuario') return el('div', { class: 'msg usuario', text: m.texto });
  const b = el('div', { class: 'msg assistente' });
  b.append(renderizarMarkdown(m.texto));
  if (m.aviso) b.append(el('span', { class: 'aviso-msg', text: m.aviso }));
  return b;
}

async function perguntar(texto) {
  texto = texto.trim();
  if (!texto || enviando) return;
  if (precisaCodigo()) {
    renderAssistente();
    $('#codigo').focus();
    return;
  }
  if (!estado.conversa) estado.conversa = { mes, inicio: Date.now(), contexto: contextoAtual(), mensagens: [] };
  const conv = estado.conversa;
  conv.mensagens.push({ papel: 'usuario', texto });
  salvar();
  enviando = true;
  renderAssistente();

  const resposta = el('div', { class: 'msg assistente' }, el('span', { class: 'pensando', text: 'Analisando seus números' }));
  $('#chat').append(resposta);
  resposta.scrollIntoView({ block: 'end', behavior: 'smooth' });

  let acumulado = '';
  let aviso = '';
  let erro = '';
  try {
    const r = await fetch('/api/agente', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-Financas': '1', ...(modo === 'local' && estado.codigo ? { 'X-Codigo-Acesso': estado.codigo } : {}) },
      body: JSON.stringify({ contexto: conv.contexto, mensagens: conv.mensagens.map(({ papel, texto }) => ({ papel, texto })) }),
    });
    if (!r.ok) {
      const corpo = await r.json().catch(() => ({}));
      if (r.status === 401 && modo === 'local') {
        estado.codigo = '';
        salvar();
      }
      throw new Error(corpo.erro || `Erro ${r.status}`);
    }
    const leitor = r.body.getReader();
    const dec = new TextDecoder();
    let buffer = '';
    let ultimoDesenho = 0;
    for (;;) {
      const { value, done } = await leitor.read();
      if (done) break;
      buffer += dec.decode(value, { stream: true });
      let quebra;
      while ((quebra = buffer.indexOf('\n')) >= 0) {
        const linha = buffer.slice(0, quebra).trim();
        buffer = buffer.slice(quebra + 1);
        if (!linha) continue;
        const ev = JSON.parse(linha);
        if (ev.tipo === 'texto') acumulado += ev.texto;
        else if (ev.tipo === 'aviso') aviso = ev.texto;
        else if (ev.tipo === 'erro') erro = ev.texto;
      }
      const agora = performance.now();
      if (acumulado && agora - ultimoDesenho > 60) {
        ultimoDesenho = agora;
        resposta.replaceChildren(renderizarMarkdown(acumulado));
      }
    }
  } catch (e) {
    erro = e.message === 'Failed to fetch' ? 'Sem conexão com o servidor.' : e.message;
  }

  enviando = false;
  if (acumulado) {
    conv.mensagens.push({ papel: 'assistente', texto: acumulado, ...(aviso || erro ? { aviso: aviso || erro } : {}) });
  } else {
    // Sem resposta: desfaz a pergunta para a conversa continuar alternando
    // usuário/assistente, e devolve o texto à caixa para tentar de novo.
    conv.mensagens.pop();
    if (!conv.mensagens.length) estado.conversa = null;
    $('#pergunta').value = texto;
  }
  salvar();
  renderAssistente();
  if (!acumulado) $('#chat').append(el('div', { class: 'msg erro', text: erro || aviso || 'O assistente não respondeu. Tente de novo.' }));
  $('#chat').lastElementChild?.scrollIntoView({ block: 'end', behavior: 'smooth' });
}

// ---------- Dados ----------

function renderDados() {
  $('#cartao-conta').hidden = modo !== 'conta';
  if (usuario) $('#conta-info').textContent = `Conectado como ${usuario.nome} (${usuario.email}).`;
  $('#onde-ficam').textContent =
    modo === 'conta'
      ? 'Seus lançamentos e dívidas ficam guardados no banco de dados, na sua conta: aparecem em qualquer aparelho em que você entrar. O backup serve como cópia extra.'
      : 'Os lançamentos e dívidas ficam salvos só neste navegador. Faça um backup de vez em quando e use-o para levar os dados para outro aparelho.';
}

function baixar(nome, conteudo, tipo) {
  const url = URL.createObjectURL(new Blob([conteudo], { type: tipo }));
  const a = el('a', { href: url, download: nome });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function importar(ev) {
  const arquivo = ev.target.files[0];
  ev.target.value = '';
  if (!arquivo) return;
  let dados;
  try {
    dados = JSON.parse(await arquivo.text());
    if (!Array.isArray(dados.lancamentos) || !Array.isArray(dados.dividas)) throw new Error('formato');
  } catch {
    alert('Arquivo de backup inválido.');
    return;
  }
  const lancamentos = dados.lancamentos.filter((l) => validarLancamento(l).length === 0);
  const dividas = dados.dividas.filter((d) => validarDivida(d).length === 0);
  if (!confirm(`Restaurar ${lancamentos.length} lançamento(s) e ${dividas.length} dívida(s)? Os dados atuais serão substituídos.`)) return;
  if (await tentar(() => repo.substituirTudo({ lancamentos, dividas }))) renderizar();
}

// ---------- Eventos ----------

document.querySelectorAll('.abas button').forEach((b) => b.addEventListener('click', () => irPara(b.dataset.aba)));
$('#mes-anterior').addEventListener('click', () => ((mes = mesAnterior(mes)), renderizar()));
$('#mes-seguinte').addEventListener('click', () => ((mes = mesAnterior(mes, -1)), renderizar()));
$('#novo-lancamento').addEventListener('click', () => (abaAtual === 'dividas' ? abrirDivida() : abrirLancamento()));
$('#form-lancamento').addEventListener('submit', salvarLancamento);
$('#form-lancamento').addEventListener('change', (e) => {
  if (e.target.name === 'tipo') preencherCategorias(e.target.value);
});
$('#excluir-lancamento').addEventListener('click', excluirLancamento);
$('#form-divida').addEventListener('submit', salvarDivida);
$('#excluir-divida').addEventListener('click', excluirDivida);
$('#nova-divida').addEventListener('click', () => abrirDivida());
document.querySelectorAll('[data-fechar]').forEach((b) => b.addEventListener('click', () => b.closest('dialog').close()));
document.querySelectorAll('dialog').forEach((d) =>
  d.addEventListener('click', (e) => {
    if (e.target === d) d.close();
  })
);
document.querySelectorAll('[data-filtro]').forEach((b) =>
  b.addEventListener('click', () => {
    filtro = b.dataset.filtro;
    document.querySelectorAll('[data-filtro]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    renderLancamentos();
  })
);
$('#repetir-fixos').addEventListener('click', repetirFixos);

$('#pedir-dicas').addEventListener('click', () => {
  if (estado.conversa && estado.conversa.mes !== mes) estado.conversa = null;
  irPara('assistente');
  if (!estado.conversa) perguntar(`Analise meu mês de ${nomeDoMes(mes)} e me diga o que fazer para sair do vermelho (ou não entrar nele).`);
});
$('#form-chat').addEventListener('submit', (e) => {
  e.preventDefault();
  const t = $('#pergunta').value;
  $('#pergunta').value = '';
  perguntar(t);
});
$('#pergunta').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && matchMedia('(pointer: fine)').matches) {
    e.preventDefault();
    $('#form-chat').requestSubmit();
  }
});
$('#sugestoes').addEventListener('click', (e) => {
  if (e.target.matches('button')) perguntar(e.target.textContent);
});
$('#nova-conversa').addEventListener('click', () => {
  if (enviando) return;
  estado.conversa = null;
  salvar();
  renderAssistente();
});
$('#form-codigo').addEventListener('submit', (e) => {
  e.preventDefault();
  estado.codigo = $('#codigo').value.trim();
  $('#codigo').value = '';
  salvar();
  renderAssistente();
});

$('#exportar-json').addEventListener('click', () =>
  baixar(`financas-backup-${hojeISO()}.json`, JSON.stringify({ versao: 1, exportadoEm: new Date().toISOString(), lancamentos: estado.lancamentos, dividas: estado.dividas }, null, 2), 'application/json')
);
$('#importar-json').addEventListener('change', importar);
$('#exportar-csv').addEventListener('click', () => baixar(`financas-lancamentos-${hojeISO()}.csv`, paraCSV(estado.lancamentos), 'text/csv;charset=utf-8'));
$('#carregar-exemplo').addEventListener('click', async () => {
  if ((estado.lancamentos.length || estado.dividas.length) && !confirm('Substituir seus dados pelo exemplo?')) return;
  if (await tentar(() => repo.substituirTudo(gerarExemplo(mes)))) irPara('resumo');
});
$('#apagar-tudo').addEventListener('click', async () => {
  if (!confirm('Apagar todos os lançamentos e dívidas? Isso não pode ser desfeito.')) return;
  if (await tentar(() => repo.substituirTudo({ lancamentos: [], dividas: [] }))) {
    estado.conversa = null;
    salvar();
    irPara('resumo');
  }
});
$('#sair').addEventListener('click', sair);
$('#excluir-conta').addEventListener('click', excluirConta);

$('#form-entrar').addEventListener('submit', (e) => enviarFormConta(e, 'conta/entrar'));
document.querySelectorAll('[data-google]').forEach((b) => b.addEventListener('click', () => entrarComGoogle(b)));
$('#form-cadastro').addEventListener('submit', (e) => enviarFormConta(e, 'conta/cadastro'));
document.querySelectorAll('[data-ir]').forEach((b) =>
  b.addEventListener('click', () => {
    $('#form-entrar').hidden = b.dataset.ir !== 'entrar';
    $('#form-cadastro').hidden = b.dataset.ir !== 'cadastro';
    $(`#form-${b.dataset.ir} input`).focus();
  })
);

window.addEventListener('storage', (e) => {
  if (modo === 'local' && e.key === CHAVE_LOCAL) {
    estado = carregarLocal();
    renderizar();
  }
});

// ---------- Início ----------

async function iniciar() {
  try {
    const r = await fetch('/api/status', { cache: 'no-store' });
    statusServidor = r.ok ? await r.json() : { assistente: false };
  } catch {
    statusServidor = { assistente: false, offline: true };
  }

  // Volta do Google com erro: /?erro_google=codigo
  const erroGoogle = new URLSearchParams(location.search).get('erro_google');
  if (erroGoogle) history.replaceState(null, '', location.pathname);

  if (statusServidor.banco) {
    modo = 'conta';
    localStorage.setItem(CHAVE_MODO, 'conta');
    try {
      usuario = (await api('GET', 'conta')).usuario;
    } catch {
      usuario = null;
    }
    if (!usuario) {
      mostrarTelaConta(erroGoogle ? ERROS_GOOGLE[erroGoogle] || 'Não foi possível entrar com o Google. Tente de novo.' : undefined);
      return;
    }
    if (!(await tentar(carregarConta))) mostrarTelaConta('Não foi possível carregar seus dados. Tente de novo.');
    return;
  }

  if (statusServidor.offline && localStorage.getItem(CHAVE_MODO) === 'conta') {
    mostrarTelaConta('Sem conexão com o servidor. Seus dados estão na sua conta e voltam a aparecer quando a internet voltar.');
    $('#form-entrar').hidden = true;
    $('#form-cadastro').hidden = true;
    return;
  }
  modo = 'local';
  estado = carregarLocal();
  irPara('resumo');
}

iniciar();

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
