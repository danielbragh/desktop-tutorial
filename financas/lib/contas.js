// Senhas e sessões. Usa só o módulo crypto do Node (sem dependência nativa).
//
// Senha: scrypt com N=2^15, r=8, p=3 — uma das combinações recomendadas pela
// OWASP (Password Storage Cheat Sheet). Os parâmetros ficam gravados junto do
// hash, então dá para aumentá-los no futuro sem invalidar senhas antigas.
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(scrypt);
const PARAMS = { N: 2 ** 15, r: 8, p: 3 };
const TAMANHO = 64;

export const SESSAO_DIAS = 30;
export const MAX_TENTATIVAS = 5;
export const BLOQUEIO_MINUTOS = 15;

export async function hashSenha(senha) {
  const sal = randomBytes(16);
  const hash = await scryptAsync(senha.normalize('NFKC'), sal, TAMANHO, { ...PARAMS, maxmem: 256 * 1024 * 1024 });
  return `scrypt$${PARAMS.N}$${PARAMS.r}$${PARAMS.p}$${sal.toString('base64')}$${hash.toString('base64')}`;
}

export async function verificarSenha(senha, guardado) {
  const partes = String(guardado).split('$');
  if (partes.length !== 6 || partes[0] !== 'scrypt') return false;
  const [, N, r, p, sal, hash] = partes;
  const esperado = Buffer.from(hash, 'base64');
  const calculado = await scryptAsync(senha.normalize('NFKC'), Buffer.from(sal, 'base64'), esperado.length, {
    N: Number(N),
    r: Number(r),
    p: Number(p),
    maxmem: 256 * 1024 * 1024,
  });
  return timingSafeEqual(calculado, esperado);
}

// Hash usado quando o e-mail não existe, para o tempo de resposta não revelar
// quais e-mails têm conta.
let hashFicticio;
export async function hashParaComparacaoFalsa() {
  hashFicticio ||= await hashSenha('senha-que-nao-existe-' + randomBytes(8).toString('hex'));
  return hashFicticio;
}

export function validarSenha(senha) {
  if (typeof senha !== 'string' || senha.length < 10) return 'A senha precisa ter pelo menos 10 caracteres.';
  if (senha.length > 200) return 'Senha longa demais.';
  if (!/[a-zà-ÿ]/.test(senha) || !/[A-ZÀ-Ý]/.test(senha) || !/\d/.test(senha)) return 'Use letras maiúsculas, minúsculas e números na senha.';
  return null;
}

export function normalizarEmail(email) {
  const e = String(email || '').trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) && e.length <= 254 ? e : null;
}

export function novoToken() {
  return randomBytes(32).toString('base64url');
}

export function hashToken(token) {
  return createHash('sha256').update(String(token)).digest();
}

export const COOKIE = 'financas_sessao';

export function cookieSessao(token, { seguro }) {
  return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSAO_DIAS * 86400}${seguro ? '; Secure' : ''}`;
}

export function cookieApagado({ seguro }) {
  return `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${seguro ? '; Secure' : ''}`;
}

export function lerCookie(req, nome = COOKIE) {
  for (const parte of String(req.headers.cookie || '').split(';')) {
    const [k, ...v] = parte.trim().split('=');
    if (k === nome) return v.join('=');
  }
  return null;
}
