// Testes de ponta a ponta com um PostgreSQL de verdade. Rodam só quando
// TESTE_DATABASE_URL aponta para um banco descartável (ele é APAGADO):
//   TESTE_DATABASE_URL=postgres://postgres@localhost:5433/financas_teste npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { aplicarEsquema, criarBanco, criarPool } from '../lib/banco.js';
import { criarLimitador, criarServidor } from '../servidor.js';
import { hashSenha, verificarSenha, validarSenha } from '../lib/contas.js';
import { clienteFalso } from './cliente-falso.js';

const URL_TESTE = process.env.TESTE_DATABASE_URL;
const pular = !URL_TESTE && 'defina TESTE_DATABASE_URL para rodar os testes com banco';

let pool, servidor, base;
const CLIENTE_GOOGLE = 'cliente-teste.apps.googleusercontent.com';
let respostaGoogle = async () => {
  throw new Error('sem resposta combinada');
};
const SENHA = 'Senha-forte-123';

before(async () => {
  if (pular) return;
  pool = criarPool(URL_TESTE);
  await pool.query('DROP TABLE IF EXISTS sessoes, lancamentos, dividas, usuarios CASCADE');
  await aplicarEsquema(pool);
  await aplicarEsquema(pool); // idempotente: rodar duas vezes não quebra
  const cliente = clienteFalso({ eventos: [{ type: 'content_block_delta', delta: { type: 'text_delta', text: 'ok' } }] });
  servidor = criarServidor({
    cliente,
    banco: criarBanco(pool),
    codigoAcesso: 'convite-123',
    limitadorLogin: criarLimitador({ maximo: 1000 }),
    google: { clientId: CLIENTE_GOOGLE, clientSecret: 'segredo-teste', trocarCodigo: (p) => respostaGoogle(p) },
  });
  await new Promise((r) => servidor.listen(0, r));
  base = `http://127.0.0.1:${servidor.address().port}`;
});
after(async () => {
  servidor?.close();
  await pool?.end();
});

// Navegador mínimo: guarda o cookie de sessão entre as chamadas.
function navegador() {
  const jarro = new Map();
  return async (metodo, caminho, corpo, extras = {}) => {
    const cookie = [...jarro].map(([k, v]) => `${k}=${v}`).join('; ');
    const r = await fetch(`${base}/api/${caminho}`, {
      method: metodo,
      redirect: 'manual',
      headers: { 'X-Financas': '1', ...(cookie ? { Cookie: cookie } : {}), ...(corpo !== undefined ? { 'Content-Type': 'application/json' } : {}), ...extras },
      body: corpo !== undefined ? JSON.stringify(corpo) : undefined,
    });
    for (const c of r.headers.getSetCookie()) {
      const [par] = c.split(';');
      const i = par.indexOf('=');
      const nome = par.slice(0, i);
      const valor = par.slice(i + 1);
      if (!valor || /Max-Age=0/.test(c)) jarro.delete(nome);
      else jarro.set(nome, valor);
    }
    const texto = await r.text();
    let json;
    try {
      json = JSON.parse(texto);
    } catch {
      json = texto;
    }
    return { status: r.status, json, setCookie: r.headers.get('set-cookie'), location: r.headers.get('location'), jarro };
  };
}

const lanc = (extra = {}) => ({ tipo: 'saida', valor: 4590, data: '2026-11-20', categoria: 'restaurantes', descricao: 'Pizza', fixo: false, ...extra });
const div = (extra = {}) => ({ nome: 'Cartão', saldo: 380000, jurosMes: 13.5, parcela: 30000, ...extra });

test('senha: hash scrypt confere e política mínima', { skip: false }, async () => {
  const h = await hashSenha(SENHA);
  assert.match(h, /^scrypt\$32768\$8\$3\$/);
  assert.equal(await verificarSenha(SENHA, h), true);
  assert.equal(await verificarSenha('outra-Senha-123', h), false);
  assert.ok(validarSenha('curta'));
  assert.ok(validarSenha('semmaiuscula123'));
  assert.equal(validarSenha(SENHA), null);
});

test('cadastro exige convite, e-mail válido e senha forte', { skip: pular }, async () => {
  const b = navegador();
  assert.equal((await b('POST', 'conta/cadastro', { nome: 'Ana', email: 'ana@exemplo.com', senha: SENHA })).status, 403);
  assert.equal((await b('POST', 'conta/cadastro', { nome: 'Ana', email: 'ana', senha: SENHA, codigo: 'convite-123' })).status, 400);
  assert.equal((await b('POST', 'conta/cadastro', { nome: 'Ana', email: 'ana@exemplo.com', senha: 'fraca', codigo: 'convite-123' })).status, 400);
  const ok = await b('POST', 'conta/cadastro', { nome: 'Ana', email: 'Ana@Exemplo.com', senha: SENHA, codigo: 'convite-123' });
  assert.equal(ok.status, 201);
  assert.equal(ok.json.usuario.email, 'ana@exemplo.com');
  assert.match(ok.setCookie, /HttpOnly/);
  assert.match(ok.setCookie, /SameSite=Lax/);
  assert.equal((await b('GET', 'conta')).json.usuario.nome, 'Ana');
  const dup = await navegador()('POST', 'conta/cadastro', { nome: 'Outra', email: 'ana@exemplo.com', senha: SENHA, codigo: 'convite-123' });
  assert.equal(dup.status, 409);
});

test('a senha e o token de sessão não ficam em texto no banco', { skip: pular }, async () => {
  const { rows } = await pool.query("SELECT senha_hash FROM usuarios WHERE email = 'ana@exemplo.com'");
  assert.doesNotMatch(rows[0].senha_hash, new RegExp(SENHA));
  const b = navegador();
  const r = await b('POST', 'conta/entrar', { email: 'ana@exemplo.com', senha: SENHA });
  const token = r.setCookie.split(';')[0].split('=')[1];
  const s = await pool.query('SELECT encode(token_hash, $1) AS h FROM sessoes', ['escape']);
  assert.ok(s.rows.every((x) => !x.h.includes(token)));
});

test('CRUD de lançamentos e dívidas grava no banco', { skip: pular }, async () => {
  const b = navegador();
  await b('POST', 'conta/entrar', { email: 'ana@exemplo.com', senha: SENHA });
  const criado = await b('POST', 'lancamentos', { lancamentos: [lanc(), lanc({ tipo: 'entrada', categoria: 'salario', valor: 420000, descricao: 'Salário', fixo: true })] });
  assert.equal(criado.status, 201);
  assert.equal(criado.json.lancamentos.length, 2);
  const id = criado.json.lancamentos[0].id;
  assert.match(id, /^[0-9a-f-]{36}$/);
  assert.equal(criado.json.lancamentos[0].data, '2026-11-20'); // sem deslocamento de fuso
  assert.equal(criado.json.lancamentos[0].valor, 4590);

  const editado = await b('PUT', `lancamentos/${id}`, lanc({ valor: 5000, descricao: 'Pizza grande' }));
  assert.equal(editado.json.lancamento.valor, 5000);

  const d = await b('POST', 'dividas', div());
  assert.equal(d.status, 201);
  assert.equal(d.json.divida.jurosMes, 13.5);

  const tudo = await b('GET', 'dados');
  assert.equal(tudo.json.lancamentos.length, 2);
  assert.equal(tudo.json.dividas.length, 1);
  const { rows } = await pool.query("SELECT valor_centavos, descricao FROM lancamentos WHERE id = $1", [id]);
  assert.deepEqual(rows[0], { valor_centavos: 5000, descricao: 'Pizza grande' });

  assert.equal((await b('DELETE', `lancamentos/${id}`)).status, 200);
  assert.equal((await b('DELETE', `lancamentos/${id}`)).status, 404);
  assert.equal((await b('GET', 'dados')).json.lancamentos.length, 1);
});

test('dados inválidos são recusados pelo servidor (não só pela tela)', { skip: pular }, async () => {
  const b = navegador();
  await b('POST', 'conta/entrar', { email: 'ana@exemplo.com', senha: SENHA });
  for (const ruim of [lanc({ valor: -1 }), lanc({ valor: 1.5 }), lanc({ categoria: 'salario' }), lanc({ data: '2026-02-31' }), lanc({ data: 'ontem' }), lanc({ descricao: 'x'.repeat(121) }), lanc({ tipo: 'outro' })]) {
    const r = await b('POST', 'lancamentos', ruim);
    assert.equal(r.status, 400, JSON.stringify(ruim));
  }
  assert.equal((await b('POST', 'dividas', div({ jurosMes: 80 }))).status, 400);
  assert.equal((await b('PUT', 'lancamentos/nao-e-uuid', lanc())).status, 404);
});

test('uma conta não enxerga nem altera os dados de outra', { skip: pular }, async () => {
  const ana = navegador();
  await ana('POST', 'conta/entrar', { email: 'ana@exemplo.com', senha: SENHA });
  const idAna = (await ana('GET', 'dados')).json.lancamentos[0].id;
  const idDivAna = (await ana('GET', 'dados')).json.dividas[0].id;

  const bia = navegador();
  await bia('POST', 'conta/cadastro', { nome: 'Bia', email: 'bia@exemplo.com', senha: SENHA, codigo: 'convite-123' });
  assert.deepEqual((await bia('GET', 'dados')).json, { lancamentos: [], dividas: [] });
  assert.equal((await bia('PUT', `lancamentos/${idAna}`, lanc({ valor: 1 }))).status, 404);
  assert.equal((await bia('DELETE', `lancamentos/${idAna}`)).status, 404);
  assert.equal((await bia('DELETE', `dividas/${idDivAna}`)).status, 404);
  assert.equal((await ana('GET', 'dados')).json.lancamentos.length, 1); // intacto
});

test('restaurar backup troca tudo de uma vez, e erro no meio não apaga nada', { skip: pular }, async () => {
  const b = navegador();
  await b('POST', 'conta/entrar', { email: 'ana@exemplo.com', senha: SENHA });
  const r = await b('PUT', 'dados', { lancamentos: [lanc(), lanc({ data: '2026-10-05' })], dividas: [div(), div({ nome: 'Cheque especial', jurosMes: 7.9 })] });
  assert.equal(r.status, 200);
  assert.equal(r.json.lancamentos.length, 2);
  const ruim = await b('PUT', 'dados', { lancamentos: [lanc(), lanc({ valor: 0 })], dividas: [] });
  assert.equal(ruim.status, 400);
  const depois = (await b('GET', 'dados')).json;
  assert.equal(depois.lancamentos.length, 2);
  assert.equal(depois.dividas.length, 2);
});

test('sem sessão, sem cabeçalho ou de outra origem: recusado', { skip: pular }, async () => {
  const anonimo = navegador();
  assert.equal((await anonimo('GET', 'dados')).status, 401);
  assert.deepEqual((await anonimo('GET', 'conta')).json, { usuario: null });
  assert.equal((await anonimo('POST', 'lancamentos', lanc())).status, 401);
  const b = navegador();
  await b('POST', 'conta/entrar', { email: 'ana@exemplo.com', senha: SENHA });
  assert.equal((await b('POST', 'lancamentos', lanc(), { 'X-Financas': '0' })).status, 403);
  assert.equal((await b('POST', 'lancamentos', lanc(), { Origin: 'https://site-malicioso.com' })).status, 403);
});

test('assistente com banco exige login (não o código)', { skip: pular }, async () => {
  const pedido = { contexto: { a: 1 }, mensagens: [{ papel: 'usuario', texto: 'oi' }] };
  assert.equal((await navegador()('POST', 'agente', pedido)).status, 401);
  const b = navegador();
  await b('POST', 'conta/entrar', { email: 'ana@exemplo.com', senha: SENHA });
  const r = await b('POST', 'agente', pedido);
  assert.equal(r.status, 200);
  assert.match(String(r.json), /"tipo":"texto","texto":"ok"/);
});

test('sair invalida a sessão no servidor', { skip: pular }, async () => {
  const b = navegador();
  const r = await b('POST', 'conta/entrar', { email: 'ana@exemplo.com', senha: SENHA });
  const cookie = r.setCookie.split(';')[0];
  await b('POST', 'conta/sair');
  const reuso = await fetch(`${base}/api/dados`, { headers: { Cookie: cookie } });
  assert.equal(reuso.status, 401);
});

test('5 senhas erradas bloqueiam a conta por 15 minutos', { skip: pular }, async () => {
  const b = navegador();
  await b('POST', 'conta/cadastro', { nome: 'Caio', email: 'caio@exemplo.com', senha: SENHA, codigo: 'convite-123' });
  for (let i = 0; i < 5; i++) assert.equal((await b('POST', 'conta/entrar', { email: 'caio@exemplo.com', senha: 'Errada-1234' })).status, 401);
  assert.equal((await b('POST', 'conta/entrar', { email: 'caio@exemplo.com', senha: SENHA })).status, 423);
  assert.equal((await b('POST', 'conta/entrar', { email: 'ninguem@exemplo.com', senha: SENHA })).status, 401);
});

test('excluir a conta apaga os dados dela (cascade)', { skip: pular }, async () => {
  const b = navegador();
  await b('POST', 'conta/entrar', { email: 'bia@exemplo.com', senha: SENHA });
  await b('POST', 'lancamentos', lanc());
  await b('POST', 'dividas', div());
  const { rows } = await pool.query("SELECT id FROM usuarios WHERE email = 'bia@exemplo.com'");
  assert.equal((await b('POST', 'conta/excluir', { senha: 'errada' })).status, 403);
  assert.equal((await b('POST', 'conta/excluir', { senha: SENHA })).status, 200);
  for (const t of ['lancamentos', 'dividas', 'sessoes']) {
    const c = await pool.query(`SELECT count(*)::int AS n FROM ${t} WHERE usuario_id = $1`, [rows[0].id]);
    assert.equal(c.rows[0].n, 0, t);
  }
});

test('banco derrubando conexões paradas não derruba o servidor', { skip: pular }, async () => {
  const b = navegador();
  await b('POST', 'conta/entrar', { email: 'ana@exemplo.com', senha: SENHA });
  assert.equal((await b('GET', 'dados')).status, 200); // deixa conexões abertas no pool
  const original = console.error;
  console.error = () => {};
  try {
    // simula o Neon suspendendo o banco: mata as conexões do servidor
    const admin = criarPool(URL_TESTE);
    await admin.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid()');
    await admin.end();
    await new Promise((r) => setTimeout(r, 200));
    assert.equal((await b('GET', 'dados')).status, 200); // o pool reconecta
  } finally {
    console.error = original;
  }
});

// ---------- Login com Google ----------

const jwt = (payload) => ['cabecalho', Buffer.from(JSON.stringify(payload)).toString('base64url'), 'assinatura'].join('.');

// Faz o caminho completo: iniciar -> (Google) -> retorno. `perfil` muda o
// id_token que o Google falso devolve; `estadoForjado` troca o state da URL.
async function viaGoogle(b, { intencao = 'entrar', codigo, perfil = {}, estadoForjado, retornoExtra = '' } = {}) {
  const ini = await b('POST', 'conta/google/iniciar', { intencao, codigo });
  if (ini.status !== 200) return { ini };
  const url = new URL(ini.json.url);
  const state = url.searchParams.get('state');
  const nonce = url.searchParams.get('nonce');
  let recebido;
  respostaGoogle = async (p) => {
    recebido = p;
    return {
      id_token: jwt({
        iss: 'https://accounts.google.com',
        aud: CLIENTE_GOOGLE,
        exp: Math.floor(Date.now() / 1000) + 3600,
        nonce,
        sub: 'google-sub-1',
        email: 'gui@gmail.com',
        email_verified: true,
        name: 'Gui',
        ...perfil,
      }),
    };
  };
  const ret = await b('GET', `conta/google/retorno?code=codigo-do-google&state=${estadoForjado ?? state}${retornoExtra}`);
  return { ini, url, ret, recebido };
}

test('Google: status anuncia a opção e o endereço vai para o Google com state e nonce', { skip: pular }, async () => {
  assert.equal((await navegador()('GET', 'status')).json.google, true);
  const b = navegador();
  const ini = await b('POST', 'conta/google/iniciar', { intencao: 'entrar' });
  const url = new URL(ini.json.url);
  assert.equal(url.origin + url.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  assert.equal(url.searchParams.get('client_id'), CLIENTE_GOOGLE);
  assert.equal(url.searchParams.get('scope'), 'openid email profile');
  assert.match(url.searchParams.get('redirect_uri'), /\/api\/conta\/google\/retorno$/);
  assert.ok(url.searchParams.get('state') && url.searchParams.get('nonce'));
  assert.match(ini.setCookie, /financas_oauth=.*HttpOnly.*SameSite=Lax/);
});

test('Google: criar conta exige o código de convite', { skip: pular }, async () => {
  const { ini } = await viaGoogle(navegador(), { intencao: 'cadastro', codigo: 'errado' });
  assert.equal(ini.status, 403);
  const semConta = await viaGoogle(navegador(), { intencao: 'entrar' });
  assert.equal(semConta.ret.location, '/?erro_google=sem-conta');
  const { rows } = await pool.query("SELECT count(*)::int AS n FROM usuarios WHERE email = 'gui@gmail.com'");
  assert.equal(rows[0].n, 0);
});

test('Google: cadastro com convite cria conta sem senha e já entra', { skip: pular }, async () => {
  const b = navegador();
  const { ret, recebido } = await viaGoogle(b, { intencao: 'cadastro', codigo: 'convite-123' });
  assert.equal(ret.status, 302);
  assert.equal(ret.location, '/');
  assert.equal(recebido.code, 'codigo-do-google');
  assert.match(recebido.redirectUri, /\/api\/conta\/google\/retorno$/);
  assert.equal((await b('GET', 'conta')).json.usuario.email, 'gui@gmail.com');
  assert.equal((await b('POST', 'lancamentos', lanc())).status, 201);
  const { rows } = await pool.query("SELECT nome, google_sub, senha_hash FROM usuarios WHERE email = 'gui@gmail.com'");
  assert.deepEqual(rows[0], { nome: 'Gui', google_sub: 'google-sub-1', senha_hash: null });
  // e o cookie de estado é apagado na volta
  assert.equal(ret.jarro.has('financas_oauth'), false);
});

test('Google: entrar de novo usa a mesma conta, sem duplicar', { skip: pular }, async () => {
  const b = navegador();
  const { ret } = await viaGoogle(b, { intencao: 'entrar', perfil: { email: 'gui@gmail.com', name: 'Outro Nome' } });
  assert.equal(ret.location, '/');
  assert.equal((await b('GET', 'dados')).json.lancamentos.length, 1);
  const { rows } = await pool.query("SELECT count(*)::int AS n FROM usuarios WHERE google_sub = 'google-sub-1'");
  assert.equal(rows[0].n, 1);
});

test('Google: conta só do Google não entra por senha', { skip: pular }, async () => {
  assert.equal((await navegador()('POST', 'conta/entrar', { email: 'gui@gmail.com', senha: SENHA })).status, 401);
});

test('Google: mesmo e-mail de uma conta com senha liga as duas', { skip: pular }, async () => {
  const b = navegador();
  const { ret } = await viaGoogle(b, { intencao: 'entrar', perfil: { sub: 'google-sub-ana', email: 'Ana@Exemplo.com' } });
  assert.equal(ret.location, '/');
  assert.equal((await b('GET', 'conta')).json.usuario.email, 'ana@exemplo.com');
  const { rows } = await pool.query("SELECT google_sub FROM usuarios WHERE email = 'ana@exemplo.com'");
  assert.equal(rows[0].google_sub, 'google-sub-ana');
  assert.equal((await navegador()('POST', 'conta/entrar', { email: 'ana@exemplo.com', senha: SENHA })).status, 200); // a senha continua valendo
});

test('Google: recusa state errado, cookie adulterado e tokens inválidos', { skip: pular }, async () => {
  const casos = [
    [{ estadoForjado: 'outro' }, 'sessao-expirada'],
    [{ perfil: { aud: 'outro-app.apps.googleusercontent.com' } }, 'falha-google'],
    [{ perfil: { iss: 'https://evil.example' } }, 'falha-google'],
    [{ perfil: { nonce: 'repetido' } }, 'falha-google'],
    [{ perfil: { exp: Math.floor(Date.now() / 1000) - 10 } }, 'falha-google'],
    [{ perfil: { email_verified: false } }, 'email-nao-verificado'],
    [{ retornoExtra: '&error=access_denied' }, 'cancelado'],
  ];
  const original = console.error;
  console.error = () => {};
  try {
    for (const [opcoes, codigo] of casos) {
      const { ret } = await viaGoogle(navegador(), { intencao: 'entrar', ...opcoes });
      assert.equal(ret.location, `/?erro_google=${codigo}`, JSON.stringify(opcoes));
      assert.equal(ret.jarro.has('financas_sessao'), false);
    }
    // cookie de estado adulterado para "convite aceito": a assinatura não confere
    const b = navegador();
    const ini = await b('POST', 'conta/google/iniciar', { intencao: 'entrar' });
    const [corpo, assinatura] = ini.jarro.get('financas_oauth').split('.');
    const dados = JSON.parse(Buffer.from(corpo, 'base64url').toString());
    dados.c = true;
    ini.jarro.set('financas_oauth', `${Buffer.from(JSON.stringify(dados)).toString('base64url')}.${assinatura}`);
    const ret = await b('GET', `conta/google/retorno?code=x&state=${dados.s}`);
    assert.equal(ret.location, '/?erro_google=sessao-expirada');
  } finally {
    console.error = original;
  }
});

test('Google: conta sem senha é excluída confirmando o e-mail', { skip: pular }, async () => {
  const b = navegador();
  await viaGoogle(b, { intencao: 'entrar' });
  assert.equal((await b('POST', 'conta/excluir', { senha: 'qualquer', confirmacao: 'outro@x.com' })).status, 403);
  assert.equal((await b('POST', 'conta/excluir', { senha: 'gui@gmail.com', confirmacao: 'GUI@gmail.com' })).status, 200);
  const { rows } = await pool.query("SELECT count(*)::int AS n FROM usuarios WHERE email = 'gui@gmail.com'");
  assert.equal(rows[0].n, 0);
});
