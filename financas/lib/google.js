// Entrar / criar conta com o Google (OpenID Connect, fluxo "authorization
// code" com troca do código no servidor). O navegador nunca vê o segredo do
// cliente nem os tokens do Google: só recebe o cookie de sessão do app.
//
// Passo a passo:
//  1. POST /api/conta/google/iniciar: confere o código de convite (se for
//     cadastro), grava num cookie assinado o "state", o "nonce" e se o convite
//     foi aceito, e devolve o endereço do Google.
//  2. O Google devolve para GET /api/conta/google/retorno?code=…&state=…
//  3. O servidor confere o state, troca o code pelo id_token direto com o
//     Google (com o segredo do cliente) e valida emissor, público, validade,
//     nonce e e-mail verificado.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const COOKIE_OAUTH = 'financas_oauth';
const AUTORIZACAO = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN = 'https://oauth2.googleapis.com/token';
const EMISSORES = ['https://accounts.google.com', 'accounts.google.com'];
const VALIDADE_ESTADO_MS = 10 * 60 * 1000;

export class ErroGoogle extends Error {
  // codigo: vai na URL de volta (/?erro_google=codigo) e a tela traduz.
  constructor(codigo, detalhe = '') {
    super(detalhe || codigo);
    this.codigo = codigo;
  }
}

const b64 = (buf) => Buffer.from(buf).toString('base64url');

function assinar(texto, chave) {
  return createHmac('sha256', chave).update(texto).digest('base64url');
}

// Estado guardado no navegador entre a ida e a volta do Google. É assinado
// (HMAC com o segredo do cliente): a pessoa não consegue, por exemplo, marcar
// "convite aceito" editando o cookie.
export function criarEstado({ convite, intencao }, chave, agora = Date.now()) {
  const dados = { s: b64(randomBytes(16)), n: b64(randomBytes(16)), c: !!convite, i: intencao, t: agora };
  const corpo = b64(JSON.stringify(dados));
  return { dados, cookie: `${corpo}.${assinar(corpo, chave)}` };
}

export function lerEstado(cookie, chave, agora = Date.now()) {
  const [corpo, assinatura] = String(cookie || '').split('.');
  if (!corpo || !assinatura) throw new ErroGoogle('sessao-expirada');
  const esperado = Buffer.from(assinar(corpo, chave));
  const recebido = Buffer.from(assinatura);
  if (esperado.length !== recebido.length || !timingSafeEqual(esperado, recebido)) throw new ErroGoogle('sessao-expirada');
  const dados = JSON.parse(Buffer.from(corpo, 'base64url').toString('utf8'));
  if (!(agora - dados.t < VALIDADE_ESTADO_MS)) throw new ErroGoogle('sessao-expirada');
  return dados;
}

export function urlDeAutorizacao({ clientId, redirectUri, state, nonce }) {
  const p = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'openid email profile',
    state,
    nonce,
    prompt: 'select_account',
  });
  return `${AUTORIZACAO}?${p}`;
}

// Troca o código pelos tokens, direto com o Google (servidor → Google).
export async function trocarCodigo({ code, clientId, clientSecret, redirectUri }) {
  let r;
  try {
    r = await fetch(TOKEN, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ code, client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri, grant_type: 'authorization_code' }),
    });
  } catch {
    throw new ErroGoogle('falha-google', 'sem conexão com o Google');
  }
  const dados = await r.json().catch(() => ({}));
  if (!r.ok || !dados.id_token) throw new ErroGoogle('falha-google', `token: ${r.status} ${dados.error || ''}`);
  return dados;
}

// O id_token veio direto do Google, pela conexão TLS do servidor com o
// endpoint de token autenticada com o segredo do cliente. Nesse caso a
// especificação OpenID Connect (Core 1.0, seção 3.1.3.7, item 6) permite
// confiar na conexão TLS em vez de verificar a assinatura do token. Os demais
// campos são conferidos aqui.
export function validarIdToken(idToken, { clientId, nonce }, agora = Date.now()) {
  let p;
  try {
    p = JSON.parse(Buffer.from(String(idToken).split('.')[1], 'base64url').toString('utf8'));
  } catch {
    throw new ErroGoogle('falha-google', 'id_token ilegível');
  }
  if (!EMISSORES.includes(p.iss)) throw new ErroGoogle('falha-google', 'emissor inválido');
  const publico = Array.isArray(p.aud) ? p.aud : [p.aud];
  if (!publico.includes(clientId)) throw new ErroGoogle('falha-google', 'token de outro aplicativo');
  if (!(Number(p.exp) * 1000 > agora)) throw new ErroGoogle('falha-google', 'token vencido');
  if (!p.nonce || p.nonce !== nonce) throw new ErroGoogle('falha-google', 'nonce não confere');
  if (!p.sub) throw new ErroGoogle('falha-google', 'sem identificador');
  if (p.email_verified !== true || !p.email) throw new ErroGoogle('email-nao-verificado');
  return { sub: String(p.sub), email: String(p.email).toLowerCase(), nome: String(p.name || p.given_name || p.email.split('@')[0]).slice(0, 80) };
}
