// Servidor do app Finanças: entrega os arquivos de site/ e atende
// POST /api/agente, que conversa com o Claude usando a chave do servidor.
//
//   ANTHROPIC_API_KEY=... npm start        (http://localhost:3100)
//
// Variáveis de ambiente:
//   ANTHROPIC_API_KEY  chave da API da Anthropic (obrigatória para o assistente)
//   CODIGO_ACESSO      senha que o app pede antes de usar o assistente;
//                      obrigatória com NODE_ENV=production (evita que qualquer
//                      pessoa com o endereço gaste a sua cota da API)
//   PORT               porta HTTP (padrão 3100)
//   TRUST_PROXY=true   quando roda atrás de proxy (Render, Railway…), para o
//                      limite de pedidos usar o IP real do visitante
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { timingSafeEqual, createHash } from 'node:crypto';
import Anthropic from '@anthropic-ai/sdk';
import { PedidoInvalido, responder, validarPedido } from './lib/agente.js';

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

function igualSeguro(a, b) {
  const ha = createHash('sha256').update(String(a)).digest();
  const hb = createHash('sha256').update(String(b)).digest();
  return timingSafeEqual(ha, hb);
}

// Limite simples em memória: N pedidos ao assistente por IP a cada janela.
export function criarLimitador({ maximo = 20, janelaMs = 10 * 60 * 1000 } = {}) {
  const acessos = new Map();
  return (ip, agora = Date.now()) => {
    const lista = (acessos.get(ip) || []).filter((t) => agora - t < janelaMs);
    if (lista.length >= maximo) {
      acessos.set(ip, lista);
      return false;
    }
    lista.push(agora);
    acessos.set(ip, lista);
    if (acessos.size > 5000) acessos.clear();
    return true;
  };
}

async function lerJSON(req) {
  const partes = [];
  let tamanho = 0;
  for await (const p of req) {
    tamanho += p.length;
    if (tamanho > LIMITE_CORPO) throw new PedidoInvalido('Pedido grande demais.');
    partes.push(p);
  }
  try {
    return JSON.parse(Buffer.concat(partes).toString('utf8'));
  } catch {
    throw new PedidoInvalido('JSON inválido.');
  }
}

function enviarJSON(res, status, objeto) {
  res.writeHead(status, { ...CABECALHOS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(objeto));
}

export function criarServidor({ cliente, codigoAcesso = '', trustProxy = false, limitador = criarLimitador() } = {}) {
  async function rotaAgente(req, res) {
    if (!cliente) return enviarJSON(res, 503, { erro: 'O assistente não está configurado neste servidor (falta ANTHROPIC_API_KEY).' });
    if (codigoAcesso && !igualSeguro(req.headers['x-codigo-acesso'] || '', codigoAcesso)) {
      return enviarJSON(res, 401, { erro: 'Código de acesso incorreto.' });
    }
    const ip = (trustProxy && String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()) || req.socket.remoteAddress || '?';
    if (!limitador(ip)) return enviarJSON(res, 429, { erro: 'Muitas perguntas em pouco tempo. Espere alguns minutos.' });

    let pedido;
    try {
      pedido = validarPedido(await lerJSON(req));
    } catch (e) {
      if (e instanceof PedidoInvalido) return enviarJSON(res, 400, { erro: e.message });
      throw e;
    }

    res.writeHead(200, { ...CABECALHOS, 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
    let fechou = false;
    res.on('close', () => (fechou = true));
    for await (const evento of responder(cliente, pedido)) {
      if (fechou) break;
      res.write(JSON.stringify(evento) + '\n');
    }
    res.end();
  }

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

  return createServer(async (req, res) => {
    try {
      const { pathname } = new URL(req.url, 'http://localhost');
      if (pathname === '/api/status' && req.method === 'GET') {
        return enviarJSON(res, 200, { assistente: !!cliente, exigeCodigo: !!codigoAcesso });
      }
      if (pathname === '/api/agente') {
        if (req.method !== 'POST') return enviarJSON(res, 405, { erro: 'Use POST.' });
        return await rotaAgente(req, res);
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') return enviarJSON(res, 405, { erro: 'Método não permitido.' });
      return await arquivo(req, res);
    } catch (e) {
      console.error(e);
      if (!res.headersSent) enviarJSON(res, 500, { erro: 'Erro interno.' });
      else res.end();
    }
  });
}

// Execução direta (npm start).
if (process.argv[1] && fileURLToPath(import.meta.url) === normalize(process.argv[1])) {
  const producao = process.env.NODE_ENV === 'production';
  const codigoAcesso = process.env.CODIGO_ACESSO || '';
  if (producao && codigoAcesso.length < 8) {
    console.error('Defina CODIGO_ACESSO (8+ caracteres) antes de publicar: sem ele qualquer pessoa usaria a sua chave da API.');
    process.exit(1);
  }
  let cliente = null;
  if (process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN) {
    cliente = new Anthropic();
  } else {
    console.warn('Aviso: ANTHROPIC_API_KEY não definida. O app funciona, mas o assistente de IA fica desligado.');
  }
  const porta = Number(process.env.PORT) || 3100;
  criarServidor({ cliente, codigoAcesso, trustProxy: process.env.TRUST_PROXY === 'true' }).listen(porta, () => {
    console.log(`Finanças rodando em http://localhost:${porta}`);
  });
}
