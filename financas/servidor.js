// Servidor do app Finanças: entrega os arquivos de site/, guarda os dados no
// PostgreSQL (contas com e-mail e senha) e atende POST /api/agente, que
// conversa com o Claude usando a chave do servidor.
//
//   DATABASE_URL=postgres://... ANTHROPIC_API_KEY=... npm start   (http://localhost:3100)
//
// Variáveis de ambiente:
//   DATABASE_URL       PostgreSQL. Sem ela o app funciona como antes: dados só
//                      no navegador, sem contas.
//   DB_SSL=true        conexão com TLS (Neon, Render, RDS…)
//   ANTHROPIC_API_KEY  chave da API da Anthropic (para o assistente)
//   CODIGO_ACESSO      com banco: código de convite pedido ao criar conta;
//                      sem banco: senha pedida antes de usar o assistente.
//                      Obrigatório com NODE_ENV=production.
//   GOOGLE_CLIENT_ID e GOOGLE_CLIENT_SECRET
//                      cliente OAuth do Google Cloud: liga o "Continuar com
//                      o Google" (opcional; precisa do banco)
//   PORT               porta HTTP (padrão 3100)
//   TRUST_PROXY=true   atrás de proxy (Render, Railway…): usa o IP real
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { timingSafeEqual, createHash } from 'node:crypto';
import Anthropic from '@anthropic-ai/sdk';
import { PedidoInvalido, responder, validarPedido } from './lib/agente.js';
import { aplicarEsquema, criarBanco, criarPool, ehUuid } from './lib/banco.js';
import {
  cookieApagado,
  cookieSessao,
  hashParaComparacaoFalsa,
  hashSenha,
  hashToken,
  lerCookie,
  normalizarEmail,
  novoToken,
  validarSenha,
  verificarSenha,
} from './lib/contas.js';
import { validarDivida, validarLancamento } from './site/js/financas.js';
import { COOKIE_OAUTH, ErroGoogle, criarEstado, lerEstado, trocarCodigo, urlDeAutorizacao, validarIdToken } from './lib/google.js';

const RAIZ = fileURLToPath(new URL('./site/', import.meta.url));
const TIPOS = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};
const CABECALHOS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), geolocation=(), microphone=()',
  'Content-Security-Policy':
    "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
};
const LIMITE_CORPO = 64 * 1024;
const LIMITE_CORPO_BACKUP = 8 * 1024 * 1024;
const MAX_LANCAMENTOS = 20000;
const MAX_DIVIDAS = 200;

class ErroHttp extends Error {
  constructor(status, mensagem) {
    super(mensagem);
    this.status = status;
  }
}

function igualSeguro(a, b) {
  const ha = createHash('sha256').update(String(a)).digest();
  const hb = createHash('sha256').update(String(b)).digest();
  return timingSafeEqual(ha, hb);
}

// Limite simples em memória: N pedidos por chave (IP ou usuário) por janela.
export function criarLimitador({ maximo = 20, janelaMs = 10 * 60 * 1000 } = {}) {
  const acessos = new Map();
  return (chave, agora = Date.now()) => {
    const lista = (acessos.get(chave) || []).filter((t) => agora - t < janelaMs);
    if (lista.length >= maximo) {
      acessos.set(chave, lista);
      return false;
    }
    lista.push(agora);
    acessos.set(chave, lista);
    if (acessos.size > 5000) acessos.clear();
    return true;
  };
}

async function lerJSON(req, limite = LIMITE_CORPO) {
  const partes = [];
  let tamanho = 0;
  for await (const p of req) {
    tamanho += p.length;
    if (tamanho > limite) throw new PedidoInvalido('Pedido grande demais.');
    partes.push(p);
  }
  try {
    return JSON.parse(Buffer.concat(partes).toString('utf8') || '{}');
  } catch {
    throw new PedidoInvalido('JSON inválido.');
  }
}

function enviarJSON(res, status, objeto, extras = {}) {
  res.writeHead(status, { ...CABECALHOS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extras });
  res.end(JSON.stringify(objeto));
}

// Só os campos conhecidos, já validados com as mesmas regras do app.
function lancamentoDoCorpo(x) {
  const l = {
    tipo: x?.tipo,
    valor: x?.valor,
    data: x?.data,
    categoria: x?.categoria,
    descricao: typeof x?.descricao === 'string' ? x.descricao.trim() : '',
    fixo: x?.fixo === true,
  };
  const erros = validarLancamento(l);
  if (!erros.length && (l.valor > 100000000000 || Number.isNaN(Date.parse(l.data)))) erros.push('Valor ou data fora do permitido.');
  if (erros.length) throw new PedidoInvalido(erros.join(' '));
  return l;
}

function dividaDoCorpo(x) {
  const d = {
    nome: typeof x?.nome === 'string' ? x.nome.trim().slice(0, 60) : '',
    saldo: x?.saldo,
    jurosMes: typeof x?.jurosMes === 'number' ? Math.round(x.jurosMes * 100) / 100 : NaN,
    parcela: x?.parcela,
  };
  const erros = validarDivida(d);
  if (!erros.length && (d.saldo > 100000000000 || d.parcela > 100000000000)) erros.push('Valor fora do permitido.');
  if (erros.length) throw new PedidoInvalido(erros.join(' '));
  return d;
}

export function criarServidor({
  cliente,
  banco = null,
  codigoAcesso = '',
  trustProxy = false,
  cookieSeguro = false,
  limitador = criarLimitador(),
  limitadorLogin = criarLimitador({ maximo: 10, janelaMs: 15 * 60 * 1000 }),
  // { clientId, clientSecret, trocarCodigo? } — trocarCodigo é trocado nos testes
  google = null,
} = {}) {
  const ipDe = (req) => (trustProxy && String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()) || req.socket.remoteAddress || '?';

  async function usuarioDe(req) {
    if (!banco) return null;
    const token = lerCookie(req);
    if (!token || token.length > 100) return null;
    return banco.usuarioDaSessao(hashToken(token));
  }

  async function exigirUsuario(req) {
    const u = await usuarioDe(req);
    if (!u) throw new ErroHttp(401, 'Entre na sua conta para continuar.');
    return u;
  }

  async function abrirSessao(res, usuario, status = 200) {
    const token = novoToken();
    await banco.criarSessao(usuario.id, hashToken(token));
    enviarJSON(res, status, { usuario }, { 'Set-Cookie': cookieSessao(token, { seguro: cookieSeguro }) });
  }

  // ---------- Conta ----------

  async function cadastro(req, res) {
    if (!limitadorLogin(`login:${ipDe(req)}`)) throw new ErroHttp(429, 'Muitas tentativas. Espere alguns minutos.');
    const c = await lerJSON(req);
    if (codigoAcesso && !igualSeguro(c.codigo || '', codigoAcesso)) throw new ErroHttp(403, 'Código de convite incorreto.');
    const nome = String(c.nome || '').trim().slice(0, 80);
    const email = normalizarEmail(c.email);
    if (!nome) throw new PedidoInvalido('Informe seu nome.');
    if (!email) throw new PedidoInvalido('E-mail inválido.');
    const erroSenha = validarSenha(c.senha);
    if (erroSenha) throw new PedidoInvalido(erroSenha);
    const usuario = await banco.criarUsuario({ nome, email, senhaHash: await hashSenha(c.senha) });
    if (!usuario) throw new ErroHttp(409, 'Já existe uma conta com este e-mail. Use "Entrar".');
    await abrirSessao(res, usuario, 201);
  }

  async function entrar(req, res) {
    if (!limitadorLogin(`login:${ipDe(req)}`)) throw new ErroHttp(429, 'Muitas tentativas. Espere alguns minutos.');
    const c = await lerJSON(req);
    const email = normalizarEmail(c.email);
    const senha = typeof c.senha === 'string' ? c.senha : '';
    const registro = email ? await banco.buscarParaLogin(email) : null;
    if (registro?.bloqueado_ate && new Date(registro.bloqueado_ate) > new Date()) {
      throw new ErroHttp(423, 'Conta bloqueada por excesso de tentativas. Tente de novo em 15 minutos.');
    }
    // Sem conta, ou conta só do Google (sem senha): compara com um hash falso
    // para o tempo de resposta não revelar qual é o caso.
    const ok = (await verificarSenha(senha, registro?.senha_hash || (await hashParaComparacaoFalsa()))) && !!registro?.senha_hash;
    if (!registro || !ok) {
      if (registro) await banco.registrarFalha(registro.id);
      throw new ErroHttp(401, 'E-mail ou senha incorretos.');
    }
    await banco.zerarFalhas(registro.id);
    await abrirSessao(res, { id: registro.id, nome: registro.nome, email: registro.email });
  }

  async function sair(req, res) {
    const token = lerCookie(req);
    if (token) await banco.excluirSessao(hashToken(token));
    enviarJSON(res, 200, { ok: true }, { 'Set-Cookie': cookieApagado({ seguro: cookieSeguro }) });
  }

  async function excluirConta(req, res) {
    const u = await exigirUsuario(req);
    const c = await lerJSON(req);
    const hash = await banco.buscarSenhaHash(u.id);
    if (hash) {
      if (!(await verificarSenha(typeof c.senha === 'string' ? c.senha : '', hash))) throw new ErroHttp(403, 'Senha incorreta.');
    } else {
      // Conta criada só pelo Google (sem senha): confirma digitando o e-mail.
      if (String(c.confirmacao || '').trim().toLowerCase() !== (await banco.buscarEmail(u.id))) throw new ErroHttp(403, 'Para confirmar, digite o e-mail da conta.');
    }
    await banco.excluirUsuario(u.id); // apaga sessões, lançamentos e dívidas junto (CASCADE)
    enviarJSON(res, 200, { ok: true }, { 'Set-Cookie': cookieApagado({ seguro: cookieSeguro }) });
  }

  // ---------- Google ----------

  const enderecoRetorno = (req) => `${cookieSeguro ? 'https' : 'http'}://${req.headers.host}/api/conta/google/retorno`;
  const cookieOAuth = (valor, maxAge) =>
    `${COOKIE_OAUTH}=${valor}; Path=/api/conta/google; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${cookieSeguro ? '; Secure' : ''}`;

  async function googleIniciar(req, res) {
    if (!google) throw new ErroHttp(404, 'Login com Google não configurado neste servidor.');
    if (!limitadorLogin(`login:${ipDe(req)}`)) throw new ErroHttp(429, 'Muitas tentativas. Espere alguns minutos.');
    const c = await lerJSON(req);
    const intencao = c.intencao === 'cadastro' ? 'cadastro' : 'entrar';
    let convite = !codigoAcesso;
    if (intencao === 'cadastro' && codigoAcesso) {
      if (!igualSeguro(c.codigo || '', codigoAcesso)) throw new ErroHttp(403, 'Código de convite incorreto.');
      convite = true;
    }
    const { dados, cookie } = criarEstado({ convite, intencao }, google.clientSecret);
    const url = urlDeAutorizacao({ clientId: google.clientId, redirectUri: enderecoRetorno(req), state: dados.s, nonce: dados.n });
    enviarJSON(res, 200, { url }, { 'Set-Cookie': cookieOAuth(cookie, 600) });
  }

  async function googleRetorno(req, res) {
    const redirecionar = (local, cookies = []) => {
      res.writeHead(302, { ...CABECALHOS, Location: local, 'Cache-Control': 'no-store', 'Set-Cookie': [cookieOAuth('', 0), ...cookies] });
      res.end();
    };
    try {
      if (!google) throw new ErroGoogle('nao-configurado');
      const url = new URL(req.url, 'http://localhost');
      if (url.searchParams.get('error')) throw new ErroGoogle('cancelado'); // a pessoa fechou ou negou no Google
      const estado = lerEstado(lerCookie(req, COOKIE_OAUTH), google.clientSecret);
      if (url.searchParams.get('state') !== estado.s) throw new ErroGoogle('sessao-expirada');
      const code = url.searchParams.get('code');
      if (!code) throw new ErroGoogle('falha-google', 'sem code');
      const tokens = await (google.trocarCodigo || trocarCodigo)({ code, clientId: google.clientId, clientSecret: google.clientSecret, redirectUri: enderecoRetorno(req) });
      const g = validarIdToken(tokens.id_token, { clientId: google.clientId, nonce: estado.n });

      // 1) conta já ligada a este Google; 2) conta com o mesmo e-mail
      // (verificado pelo Google): liga as duas; 3) conta nova, só com convite.
      let usuario = await banco.buscarPorGoogle(g.sub);
      if (!usuario) {
        const porEmail = await banco.buscarParaLogin(g.email);
        if (porEmail) {
          await banco.vincularGoogle(porEmail.id, g.sub);
          usuario = porEmail;
        }
      }
      if (!usuario) {
        if (!estado.c) throw new ErroGoogle(estado.i === 'entrar' && codigoAcesso ? 'sem-conta' : 'convite');
        usuario = await banco.criarUsuarioGoogle(g);
        if (!usuario) throw new ErroGoogle('falha-google', 'conflito ao criar a conta');
      }
      const token = novoToken();
      await banco.criarSessao(usuario.id, hashToken(token));
      redirecionar('/', [cookieSessao(token, { seguro: cookieSeguro })]);
    } catch (e) {
      if (!(e instanceof ErroGoogle)) console.error('[google]', e);
      else if (e.codigo === 'falha-google') console.error('[google]', e.message);
      redirecionar(`/?erro_google=${encodeURIComponent(e instanceof ErroGoogle ? e.codigo : 'falha-google')}`);
    }
  }

  // ---------- Dados ----------

  async function rotaDados(req, res, partes) {
    const u = await exigirUsuario(req);
    const [recurso, id] = partes;
    if (id !== undefined && !ehUuid(id)) throw new ErroHttp(404, 'Registro não encontrado.');

    if (recurso === 'dados') {
      if (req.method === 'GET') return enviarJSON(res, 200, await banco.listarDados(u.id));
      if (req.method === 'PUT') {
        const c = await lerJSON(req, LIMITE_CORPO_BACKUP);
        if (!Array.isArray(c.lancamentos) || !Array.isArray(c.dividas)) throw new PedidoInvalido('Envie lancamentos e dividas.');
        if (c.lancamentos.length > MAX_LANCAMENTOS || c.dividas.length > MAX_DIVIDAS) throw new PedidoInvalido('Dados demais para uma conta.');
        const novos = { lancamentos: c.lancamentos.map(lancamentoDoCorpo), dividas: c.dividas.map(dividaDoCorpo) };
        return enviarJSON(res, 200, await banco.substituirTudo(u.id, novos));
      }
    }
    if (recurso === 'lancamentos') {
      if (req.method === 'POST' && id === undefined) {
        const c = await lerJSON(req, 1024 * 1024);
        const lista = Array.isArray(c.lancamentos) ? c.lancamentos : [c];
        if (!lista.length || lista.length > 500) throw new PedidoInvalido('Envie de 1 a 500 lançamentos.');
        return enviarJSON(res, 201, { lancamentos: await banco.criarLancamentos(u.id, lista.map(lancamentoDoCorpo)) });
      }
      if (req.method === 'PUT' && id) {
        const l = await banco.atualizarLancamento(u.id, id, lancamentoDoCorpo(await lerJSON(req)));
        if (!l) throw new ErroHttp(404, 'Lançamento não encontrado.');
        return enviarJSON(res, 200, { lancamento: l });
      }
      if (req.method === 'DELETE' && id) {
        if (!(await banco.excluirLancamento(u.id, id))) throw new ErroHttp(404, 'Lançamento não encontrado.');
        return enviarJSON(res, 200, { ok: true });
      }
    }
    if (recurso === 'dividas') {
      if (req.method === 'POST' && id === undefined) {
        return enviarJSON(res, 201, { divida: await banco.criarDivida(u.id, dividaDoCorpo(await lerJSON(req))) });
      }
      if (req.method === 'PUT' && id) {
        const d = await banco.atualizarDivida(u.id, id, dividaDoCorpo(await lerJSON(req)));
        if (!d) throw new ErroHttp(404, 'Dívida não encontrada.');
        return enviarJSON(res, 200, { divida: d });
      }
      if (req.method === 'DELETE' && id) {
        if (!(await banco.excluirDivida(u.id, id))) throw new ErroHttp(404, 'Dívida não encontrada.');
        return enviarJSON(res, 200, { ok: true });
      }
    }
    throw new ErroHttp(405, 'Operação não permitida.');
  }

  // ---------- Assistente ----------

  async function rotaAgente(req, res) {
    if (!cliente) throw new ErroHttp(503, 'O assistente não está configurado neste servidor (falta ANTHROPIC_API_KEY).');
    let chave;
    if (banco) {
      // Com banco, quem protege o assistente é o login (e o convite no cadastro).
      chave = `u:${(await exigirUsuario(req)).id}`;
    } else {
      if (codigoAcesso && !igualSeguro(req.headers['x-codigo-acesso'] || '', codigoAcesso)) throw new ErroHttp(401, 'Código de acesso incorreto.');
      chave = `ip:${ipDe(req)}`;
    }
    if (!limitador(chave)) throw new ErroHttp(429, 'Muitas perguntas em pouco tempo. Espere alguns minutos.');
    const pedido = validarPedido(await lerJSON(req));

    res.writeHead(200, { ...CABECALHOS, 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
    let fechou = false;
    res.on('close', () => (fechou = true));
    for await (const evento of responder(cliente, pedido)) {
      if (fechou) break;
      res.write(JSON.stringify(evento) + '\n');
    }
    res.end();
  }

  // ---------- Arquivos ----------

  async function arquivo(req, res) {
    const url = new URL(req.url, 'http://localhost');
    let caminho = decodeURIComponent(url.pathname);
    if (caminho.endsWith('/')) caminho += 'index.html';
    const completo = normalize(join(RAIZ, caminho));
    if (!completo.startsWith(RAIZ.endsWith(sep) ? RAIZ : RAIZ + sep)) {
      res.writeHead(403, CABECALHOS);
      return res.end();
    }
    try {
      const conteudo = await readFile(completo);
      const cache = caminho === '/sw.js' || caminho.endsWith('.html') ? 'no-cache' : 'public, max-age=300';
      res.writeHead(200, { ...CABECALHOS, 'Content-Type': TIPOS[extname(completo)] || 'application/octet-stream', 'Cache-Control': cache });
      res.end(req.method === 'HEAD' ? undefined : conteudo);
    } catch {
      res.writeHead(404, { ...CABECALHOS, 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Não encontrado');
    }
  }

  // Proteção contra CSRF: toda requisição que altera algo precisa do
  // cabeçalho X-Financas (um site de fora não consegue enviá-lo sem CORS,
  // que este servidor não libera) e, se vier Origin, ele tem de ser o nosso.
  function checarOrigem(req) {
    if (req.method === 'GET' || req.method === 'HEAD') return;
    if (req.headers['x-financas'] !== '1') throw new ErroHttp(403, 'Requisição recusada.');
    const origem = req.headers.origin;
    if (origem && origem !== 'null') {
      let host;
      try {
        host = new URL(origem).host;
      } catch {
        throw new ErroHttp(403, 'Requisição recusada.');
      }
      if (host !== req.headers.host) throw new ErroHttp(403, 'Requisição recusada.');
    }
  }

  return createServer(async (req, res) => {
    try {
      const { pathname } = new URL(req.url, 'http://localhost');
      if (!pathname.startsWith('/api/')) {
        if (req.method !== 'GET' && req.method !== 'HEAD') throw new ErroHttp(405, 'Método não permitido.');
        return await arquivo(req, res);
      }
      checarOrigem(req);
      const partes = pathname.slice(5).split('/').filter(Boolean);
      const rota = `${req.method} /${partes.join('/')}`;

      if (rota === 'GET /status') {
        return enviarJSON(res, 200, { assistente: !!cliente, banco: !!banco, exigeCodigo: !!codigoAcesso, google: !!(banco && google) });
      }
      if (rota === 'POST /agente') return await rotaAgente(req, res);
      if (partes[0] === 'agente') throw new ErroHttp(405, 'Use POST.');

      if (!banco) throw new ErroHttp(404, 'Este servidor não tem banco de dados configurado.');
      if (rota === 'GET /conta') return enviarJSON(res, 200, { usuario: await usuarioDe(req) });
      if (rota === 'POST /conta/cadastro') return await cadastro(req, res);
      if (rota === 'POST /conta/entrar') return await entrar(req, res);
      if (rota === 'POST /conta/sair') return await sair(req, res);
      if (rota === 'POST /conta/excluir') return await excluirConta(req, res);
      if (rota === 'POST /conta/google/iniciar') return await googleIniciar(req, res);
      if (rota === 'GET /conta/google/retorno') return await googleRetorno(req, res);
      if (['dados', 'lancamentos', 'dividas'].includes(partes[0]) && partes.length <= 2) return await rotaDados(req, res, partes);
      throw new ErroHttp(404, 'Rota não encontrada.');
    } catch (e) {
      if (res.headersSent) return res.end();
      if (e instanceof ErroHttp) return enviarJSON(res, e.status, { erro: e.message });
      if (e instanceof PedidoInvalido) return enviarJSON(res, 400, { erro: e.message });
      if (e?.code === '23514' || e?.code === '22008' || e?.code === '22P02') return enviarJSON(res, 400, { erro: 'Dados fora do formato permitido.' });
      console.error(e);
      enviarJSON(res, 500, { erro: 'Erro interno.' });
    }
  });
}

// Execução direta (npm start).
if (process.argv[1] && fileURLToPath(import.meta.url) === normalize(process.argv[1])) {
  const producao = process.env.NODE_ENV === 'production';
  const codigoAcesso = process.env.CODIGO_ACESSO || '';
  if (producao && codigoAcesso.length < 8) {
    console.error('Defina CODIGO_ACESSO (8+ caracteres) antes de publicar: sem ele qualquer pessoa criaria conta e usaria a sua chave da API.');
    process.exit(1);
  }
  let cliente = null;
  if (process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN) {
    cliente = new Anthropic();
  } else {
    console.warn('Aviso: ANTHROPIC_API_KEY não definida. O app funciona, mas o assistente de IA fica desligado.');
  }
  let banco = null;
  if (process.env.DATABASE_URL) {
    const pool = criarPool(process.env.DATABASE_URL, { ssl: process.env.DB_SSL === 'true' });
    try {
      await aplicarEsquema(pool);
    } catch (e) {
      console.error('Falha ao conectar no banco de dados:', e.message);
      process.exit(1);
    }
    banco = criarBanco(pool);
  } else {
    console.warn('Aviso: DATABASE_URL não definida. Os dados ficam só no navegador de cada aparelho.');
  }
  const porta = Number(process.env.PORT) || 3100;
  const google =
    process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET ? { clientId: process.env.GOOGLE_CLIENT_ID, clientSecret: process.env.GOOGLE_CLIENT_SECRET } : null;
  criarServidor({ cliente, banco, codigoAcesso, google, trustProxy: process.env.TRUST_PROXY === 'true', cookieSeguro: producao }).listen(porta, () => {
    console.log(`Finanças rodando em http://localhost:${porta}${banco ? ' (com banco de dados)' : ''}`);
  });
}
