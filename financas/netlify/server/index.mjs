// Entrada do app no Netlify Server (servidor Node de longa duração).
// Reaproveita o mesmo servidor do `npm start`: o Netlify entrega os arquivos
// de site/ pela CDN e manda só /api/* para cá.
//
// Variáveis de ambiente (painel do Netlify, escopo Functions):
//   DATABASE_URL       PostgreSQL do Neon (obrigatória)
//   CODIGO_ACESSO      código de convite para criar conta (obrigatório, 8+)
//   ANTHROPIC_API_KEY  chave da Anthropic (sem ela o assistente fica desligado)
//   GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET  login com Google (opcional)
import Anthropic from '@anthropic-ai/sdk';
import { onShutdown } from '@netlify/server';
import { criarServidor } from '../../servidor.js';
import { aplicarEsquema, criarBanco, criarPool } from '../../lib/banco.js';

const codigoAcesso = process.env.CODIGO_ACESSO || '';
if (codigoAcesso.length < 8) throw new Error('Defina CODIGO_ACESSO (8+ caracteres) nas variáveis do Netlify.');
if (!process.env.DATABASE_URL) throw new Error('Defina DATABASE_URL nas variáveis do Netlify.');

// Pool criado uma vez por instância e reaproveitado entre pedidos.
const pool = criarPool(process.env.DATABASE_URL, { ssl: process.env.DB_SSL !== 'false' });
await aplicarEsquema(pool);
onShutdown(async ({ drained }) => {
  await drained;
  await pool.end();
});

const cliente = process.env.ANTHROPIC_API_KEY ? new Anthropic() : null;
if (!cliente) console.warn('ANTHROPIC_API_KEY não definida: o assistente de IA fica desligado.');

// http.Server sem listen(): o Netlify entrega os pedidos a ele.
// IP do visitante: no Netlify Server é o req.socket.remoteAddress (não confia
// em X-Forwarded-For, que o visitante poderia forjar).
// Login com Google: liga só com as duas variáveis definidas.
const google =
  process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET ? { clientId: process.env.GOOGLE_CLIENT_ID, clientSecret: process.env.GOOGLE_CLIENT_SECRET } : null;

export default criarServidor({ cliente, banco: criarBanco(pool), codigoAcesso, google, cookieSeguro: true, trustProxy: false });

export const config = { path: '/api/*' };
