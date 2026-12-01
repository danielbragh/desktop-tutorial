// Acesso ao PostgreSQL. Toda função de dados recebe o usuarioId e filtra por
// ele: é isso que impede uma conta de ver ou mexer nos dados de outra.
// Todas as consultas são parametrizadas ($1, $2…), nunca texto concatenado.
import pg from 'pg';
import { BLOQUEIO_MINUTOS, MAX_TENTATIVAS, SESSAO_DIAS } from './contas.js';
import { ESQUEMA } from '../banco/esquema.js';

// date -> "AAAA-MM-DD" (sem fuso), bigint -> número, numeric -> número.
pg.types.setTypeParser(1082, (v) => v);
pg.types.setTypeParser(20, (v) => Number(v));
pg.types.setTypeParser(1700, (v) => Number(v));

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const ehUuid = (id) => UUID.test(String(id));

const paraLancamento = (r) => ({
  id: r.id,
  tipo: r.tipo,
  valor: r.valor_centavos,
  data: r.data,
  categoria: r.categoria,
  descricao: r.descricao,
  fixo: r.fixo,
  criadoEm: new Date(r.criado_em).getTime(),
});
const paraDivida = (r) => ({ id: r.id, nome: r.nome, saldo: r.saldo_centavos, jurosMes: r.juros_mes, parcela: r.parcela_centavos });
const paraUsuario = (r) => r && { id: r.id, nome: r.nome, email: r.email };

export function criarPool(url, { ssl } = {}) {
  const pool = new pg.Pool({ connectionString: url, ssl: ssl ? { rejectUnauthorized: true } : undefined, max: 5 });
  // O banco pode encerrar uma conexão parada (o Neon faz isso quando o banco
  // "dorme" por falta de uso, ou em manutenção). Sem este tratamento o erro
  // derruba o servidor inteiro; com ele, a conexão é descartada e o pool abre
  // outra no próximo pedido.
  pool.on('error', (e) => console.error('[banco] conexão ociosa encerrada:', e.message));
  return pool;
}

export async function aplicarEsquema(pool) {
  await pool.query(ESQUEMA);
}

export function criarBanco(pool) {
  async function transacao(fn) {
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      const r = await fn(c);
      await c.query('COMMIT');
      return r;
    } catch (e) {
      await c.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      c.release();
    }
  }

  async function inserirLancamentos(c, usuarioId, lista) {
    if (!lista.length) return [];
    const { rows } = await c.query(
      `INSERT INTO lancamentos (usuario_id, tipo, valor_centavos, data, categoria, descricao, fixo)
       SELECT $1::uuid, * FROM unnest($2::text[], $3::bigint[], $4::date[], $5::text[], $6::text[], $7::boolean[])
       RETURNING *`,
      [usuarioId, lista.map((l) => l.tipo), lista.map((l) => l.valor), lista.map((l) => l.data), lista.map((l) => l.categoria), lista.map((l) => l.descricao || ''), lista.map((l) => !!l.fixo)]
    );
    return rows.map(paraLancamento);
  }

  async function inserirDividas(c, usuarioId, lista) {
    if (!lista.length) return [];
    const { rows } = await c.query(
      `INSERT INTO dividas (usuario_id, nome, saldo_centavos, juros_mes, parcela_centavos)
       SELECT $1::uuid, * FROM unnest($2::text[], $3::bigint[], $4::numeric[], $5::bigint[])
       RETURNING *`,
      [usuarioId, lista.map((d) => d.nome), lista.map((d) => d.saldo), lista.map((d) => d.jurosMes), lista.map((d) => d.parcela)]
    );
    return rows.map(paraDivida);
  }

  return {
    pool,

    // ---------- Usuários ----------
    async criarUsuario({ nome, email, senhaHash }) {
      const { rows } = await pool.query(
        'INSERT INTO usuarios (nome, email, senha_hash) VALUES ($1, $2, $3) ON CONFLICT (email) DO NOTHING RETURNING *',
        [nome, email, senhaHash]
      );
      return paraUsuario(rows[0]) || null; // null = e-mail já cadastrado
    },
    async buscarParaLogin(email) {
      const { rows } = await pool.query('SELECT * FROM usuarios WHERE email = $1', [email]);
      return rows[0] || null;
    },
    async buscarPorGoogle(sub) {
      const { rows } = await pool.query('SELECT * FROM usuarios WHERE google_sub = $1', [sub]);
      return rows[0] || null;
    },
    async vincularGoogle(usuarioId, sub) {
      await pool.query('UPDATE usuarios SET google_sub = $2 WHERE id = $1 AND google_sub IS NULL', [usuarioId, sub]);
    },
    async criarUsuarioGoogle({ nome, email, sub }) {
      const { rows } = await pool.query(
        'INSERT INTO usuarios (nome, email, google_sub) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING *',
        [nome, email, sub]
      );
      return paraUsuario(rows[0]) || null;
    },
    async buscarEmail(usuarioId) {
      const { rows } = await pool.query('SELECT email FROM usuarios WHERE id = $1', [usuarioId]);
      return rows[0]?.email || null;
    },
    async buscarSenhaHash(usuarioId) {
      const { rows } = await pool.query('SELECT senha_hash FROM usuarios WHERE id = $1', [usuarioId]);
      return rows[0]?.senha_hash || null;
    },
    async registrarFalha(usuarioId) {
      await pool.query(
        `UPDATE usuarios SET tentativas_falhas = tentativas_falhas + 1,
           bloqueado_ate = CASE WHEN tentativas_falhas + 1 >= $2 THEN now() + make_interval(mins => $3) ELSE bloqueado_ate END
         WHERE id = $1`,
        [usuarioId, MAX_TENTATIVAS, BLOQUEIO_MINUTOS]
      );
    },
    async zerarFalhas(usuarioId) {
      await pool.query('UPDATE usuarios SET tentativas_falhas = 0, bloqueado_ate = NULL WHERE id = $1', [usuarioId]);
    },
    async excluirUsuario(usuarioId) {
      await pool.query('DELETE FROM usuarios WHERE id = $1', [usuarioId]);
    },

    // ---------- Sessões ----------
    async criarSessao(usuarioId, tokenHash) {
      await pool.query(`INSERT INTO sessoes (token_hash, usuario_id, expira_em) VALUES ($1, $2, now() + make_interval(days => $3))`, [tokenHash, usuarioId, SESSAO_DIAS]);
      // limpeza oportunista das sessões vencidas
      await pool.query('DELETE FROM sessoes WHERE expira_em < now()');
    },
    async usuarioDaSessao(tokenHash) {
      const { rows } = await pool.query(
        'SELECT u.id, u.nome, u.email FROM sessoes s JOIN usuarios u ON u.id = s.usuario_id WHERE s.token_hash = $1 AND s.expira_em > now()',
        [tokenHash]
      );
      return paraUsuario(rows[0]) || null;
    },
    async excluirSessao(tokenHash) {
      await pool.query('DELETE FROM sessoes WHERE token_hash = $1', [tokenHash]);
    },

    // ---------- Dados ----------
    async listarDados(usuarioId) {
      const [l, d] = await Promise.all([
        pool.query('SELECT * FROM lancamentos WHERE usuario_id = $1 ORDER BY data, criado_em', [usuarioId]),
        pool.query('SELECT * FROM dividas WHERE usuario_id = $1 ORDER BY criado_em', [usuarioId]),
      ]);
      return { lancamentos: l.rows.map(paraLancamento), dividas: d.rows.map(paraDivida) };
    },
    criarLancamentos: (usuarioId, lista) => inserirLancamentos(pool, usuarioId, lista),
    async atualizarLancamento(usuarioId, id, l) {
      const { rows } = await pool.query(
        `UPDATE lancamentos SET tipo = $3, valor_centavos = $4, data = $5, categoria = $6, descricao = $7, fixo = $8, atualizado_em = now()
         WHERE id = $1 AND usuario_id = $2 RETURNING *`,
        [id, usuarioId, l.tipo, l.valor, l.data, l.categoria, l.descricao || '', !!l.fixo]
      );
      return rows[0] ? paraLancamento(rows[0]) : null;
    },
    async excluirLancamento(usuarioId, id) {
      const { rowCount } = await pool.query('DELETE FROM lancamentos WHERE id = $1 AND usuario_id = $2', [id, usuarioId]);
      return rowCount > 0;
    },
    async criarDivida(usuarioId, d) {
      return (await inserirDividas(pool, usuarioId, [d]))[0];
    },
    async atualizarDivida(usuarioId, id, d) {
      const { rows } = await pool.query(
        `UPDATE dividas SET nome = $3, saldo_centavos = $4, juros_mes = $5, parcela_centavos = $6, atualizado_em = now()
         WHERE id = $1 AND usuario_id = $2 RETURNING *`,
        [id, usuarioId, d.nome, d.saldo, d.jurosMes, d.parcela]
      );
      return rows[0] ? paraDivida(rows[0]) : null;
    },
    async excluirDivida(usuarioId, id) {
      const { rowCount } = await pool.query('DELETE FROM dividas WHERE id = $1 AND usuario_id = $2', [id, usuarioId]);
      return rowCount > 0;
    },
    // Restaurar backup / carregar exemplo / apagar tudo: troca tudo numa
    // transação só (ou fica tudo como estava, se algo falhar).
    substituirTudo(usuarioId, { lancamentos, dividas }) {
      return transacao(async (c) => {
        await c.query('DELETE FROM lancamentos WHERE usuario_id = $1', [usuarioId]);
        await c.query('DELETE FROM dividas WHERE usuario_id = $1', [usuarioId]);
        return { lancamentos: await inserirLancamentos(c, usuarioId, lancamentos), dividas: await inserirDividas(c, usuarioId, dividas) };
      });
    },
  };
}
