// Esquema do banco do app Finanças (PostgreSQL 13+), em módulo JS para ir
// junto no pacote do servidor (no Netlify, arquivos lidos do disco não vão).
// Para ver/rodar à mão: node -e "import('./banco/esquema.js').then(m => console.log(m.ESQUEMA))"
export const ESQUEMA = `
-- Esquema do banco do app Finanças (PostgreSQL 13+).
-- Aplicado automaticamente pelo servidor na inicialização: todos os comandos
-- são idempotentes (IF NOT EXISTS), então rodar de novo não apaga nada.
--
-- Cada linha de dados pertence a um usuário (usuario_id). O servidor filtra
-- TODAS as consultas por usuario_id da sessão: uma pessoa nunca lê nem altera
-- os dados de outra. Excluir o usuário apaga os dados dele (ON DELETE CASCADE).
--
-- Dinheiro em centavos (bigint), como no app: sem erro de arredondamento.

CREATE TABLE IF NOT EXISTS usuarios (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email             text NOT NULL UNIQUE CHECK (email = lower(email) AND char_length(email) BETWEEN 3 AND 254),
  nome              text NOT NULL CHECK (char_length(nome) BETWEEN 1 AND 80),
  senha_hash        text NOT NULL,
  tentativas_falhas integer NOT NULL DEFAULT 0,
  bloqueado_ate     timestamptz,
  criado_em         timestamptz NOT NULL DEFAULT now()
);

-- Login com Google (opcional): google_sub é o identificador fixo da conta
-- Google. Quem entrou só pelo Google não tem senha (senha_hash vazio).
ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS google_sub text UNIQUE;
ALTER TABLE usuarios ALTER COLUMN senha_hash DROP NOT NULL;

-- Sessões de login. Guarda só o SHA-256 do token; o token em si fica apenas
-- no cookie do navegador. Quem ler o banco não consegue entrar na conta.
CREATE TABLE IF NOT EXISTS sessoes (
  token_hash  bytea PRIMARY KEY,
  usuario_id  uuid NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  criado_em   timestamptz NOT NULL DEFAULT now(),
  expira_em   timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS sessoes_usuario ON sessoes (usuario_id);
CREATE INDEX IF NOT EXISTS sessoes_expira ON sessoes (expira_em);

CREATE TABLE IF NOT EXISTS lancamentos (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  usuario_id      uuid NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  tipo            text NOT NULL CHECK (tipo IN ('entrada', 'saida')),
  valor_centavos  bigint NOT NULL CHECK (valor_centavos > 0 AND valor_centavos <= 100000000000),
  data            date NOT NULL,
  categoria       text NOT NULL CHECK (char_length(categoria) BETWEEN 1 AND 40),
  descricao       text NOT NULL DEFAULT '' CHECK (char_length(descricao) <= 120),
  fixo            boolean NOT NULL DEFAULT false,
  criado_em       timestamptz NOT NULL DEFAULT now(),
  atualizado_em   timestamptz NOT NULL DEFAULT now()
);
-- O app consulta sempre "lançamentos do usuário X", ordenados por data.
CREATE INDEX IF NOT EXISTS lancamentos_usuario_data ON lancamentos (usuario_id, data);

CREATE TABLE IF NOT EXISTS dividas (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  usuario_id        uuid NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  nome              text NOT NULL CHECK (char_length(nome) BETWEEN 1 AND 60),
  saldo_centavos    bigint NOT NULL CHECK (saldo_centavos > 0 AND saldo_centavos <= 100000000000),
  juros_mes         numeric(5, 2) NOT NULL CHECK (juros_mes >= 0 AND juros_mes <= 50),
  parcela_centavos  bigint NOT NULL CHECK (parcela_centavos >= 0 AND parcela_centavos <= 100000000000),
  criado_em         timestamptz NOT NULL DEFAULT now(),
  atualizado_em     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS dividas_usuario ON dividas (usuario_id);
`;
