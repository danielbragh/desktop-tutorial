# Finanças

App para controlar **entradas e saídas de dinheiro** com um **assistente de IA**
(Claude, da Anthropic) que lê os seus números e dá dicas concretas para **sair
do vermelho**.

É um PWA: abre no navegador do celular ou do computador e pode ser instalado na
tela inicial. É independente do Sistema de RH e da Inspeção de Cobertura deste
repositório.

## O que faz

- **Lançamentos**: entrada ou saída, valor, data, categoria, descrição e a
  marcação "fixo" (repete todo mês). O botão **Repetir fixos** copia os fixos do
  mês anterior para o mês aberto.
- **Resumo do mês**: saldo do mês (vermelho/azul), entradas, saídas, saldo
  acumulado, gastos por grupo e por categoria e um gráfico dos últimos 6 meses.
- **Diagnóstico automático** por regras fixas (abaixo), sem IA.
- **Dívidas**: saldo, juros ao mês e parcela. Mostra os juros gerados por mês,
  em quantos meses quita e ordena pelo **maior juro primeiro** (método avalanche).
- **Assistente**: chat com o Claude. O botão **Pedir dicas ao assistente** pede
  uma análise do mês aberto; depois é só conversar ("qual dívida pago
  primeiro?", "monte um plano de 3 meses").
- **Dados**: backup e restauração em JSON, exportação para planilha (CSV com `;`
  e vírgula decimal, abre direto no Excel) e um exemplo fictício para testar.

## Como os números são calculados

| Item | Regra |
|---|---|
| Valores | Guardados em centavos (inteiros), para não haver erro de arredondamento. |
| Saldo do mês | Entradas do mês − saídas do mês. |
| Saldo acumulado | Tudo o que entrou − tudo o que saiu, desde o primeiro lançamento até o fim do mês aberto. |
| "No vermelho" | Saldo do mês **ou** saldo acumulado negativo. |
| Grupos de saída | **Essenciais**: moradia, contas da casa, mercado, transporte, saúde, educação. **Variáveis**: restaurantes/delivery, lazer, compras, assinaturas, cuidados pessoais, outras. **Dívidas**: pagamento de dívidas/parcelas. |
| Juros gerados por mês | Saldo devedor × juros ao mês. |
| Meses para quitar | n = −ln(1 − i·saldo/parcela) / ln(1 + i), arredondado para cima (juros compostos mensais). Se a parcela ≤ juros do mês, "nunca". |

Alertas do diagnóstico:

| Alerta | Quando aparece |
|---|---|
| Gastou mais do que recebeu | Saldo do mês < 0 |
| Saldo acumulado negativo | Saldo acumulado < 0 |
| Sobrou pouco | Sobra entre 0% e 10% da renda do mês |
| Variáveis altos | Gastos variáveis > 30% da renda |
| Gasto acima do normal | Saídas > 115% da média dos até 3 meses anteriores com lançamentos |
| Parcelas pesadas | Soma das parcelas das dívidas > 30% da renda do mês |
| Dívida que só cresce | Parcela menor que os juros do mês |
| Juro de rotativo | Juros ≥ 8% ao mês |

Os limites de 10% e 30% são referências comuns de educação financeira, não
regras oficiais; ajuste em `site/js/financas.js` se quiser outros.

## O assistente de IA

- Modelo: `claude-opus-5-5`, esforço `medium`, resposta em streaming (o texto
  aparece enquanto é escrito).
- **O que é enviado**: só um resumo (totais dos últimos até 6 meses, gastos por
  categoria, as 15 maiores saídas do mês, as dívidas, os indicadores e os
  alertas). A tela do assistente mostra o JSON exato em "O que é enviado ao
  assistente". Lançamentos individuais além das 15 maiores saídas não são
  enviados.
- O resumo é "fotografado" no começo da conversa. Mudou algum lançamento? Toque
  em **Nova conversa** para o assistente ver os números novos.
- A chave da API fica **só no servidor**; o navegador nunca a vê.
- Se um filtro de segurança da API recusar uma pergunta por engano, a própria
  API refaz o pedido no modelo de reserva recomendado (`fallbacks: "default"`).
- O assistente dá orientação educativa e pode errar: confira os números antes
  de decidir.

Custo: cada pergunta envia o resumo (alguns milhares de tokens) mais a
conversa. O prompt de sistema e o resumo ficam no início da conversa e não
mudam, o que permite o cache de prompt da API baratear as perguntas seguintes.

## Onde ficam os dados

O app tem dois modos, escolhidos pelo servidor:

| Modo | Quando | Onde ficam os lançamentos e dívidas |
|---|---|---|
| **Com conta** | `DATABASE_URL` definida | Banco **PostgreSQL**, na conta (e-mail e senha) de cada pessoa. Aparecem em qualquer aparelho em que ela entrar. |
| **Sem conta** | sem `DATABASE_URL` | Só no navegador do aparelho (`localStorage`). Para levar a outro aparelho, use backup e restauração. |

A conversa com o assistente fica sempre no navegador. No modo com conta, ela é
apagada do aparelho ao sair da conta.

Se o navegador tinha dados do modo sem conta, eles são oferecidos para envio à
conta no primeiro login (só quando a conta ainda está vazia).

### O banco de dados

Projeto **`financas`** no Neon (PostgreSQL 17, região EUA Leste), banco
`financas`, criado vazio, já com as tabelas. O esquema está em
[`banco/esquema.js`](banco/esquema.js) e o servidor o aplica sozinho ao
iniciar (`CREATE … IF NOT EXISTS`: não apaga nada).

| Tabela | O que guarda |
|---|---|
| `usuarios` | nome, e-mail (minúsculo, único), hash da senha, tentativas de login erradas e bloqueio |
| `sessoes` | logins ativos: só o SHA-256 do token (o token em si fica apenas no cookie), validade de 30 dias |
| `lancamentos` | tipo, valor em centavos, data, categoria, descrição, fixo |
| `dividas` | nome, saldo em centavos, juros ao mês (%), parcela em centavos |

Toda linha de `lancamentos`, `dividas` e `sessoes` tem `usuario_id`. Excluir a
conta apaga tudo dela junto (`ON DELETE CASCADE`). O banco também recusa valores
fora das regras (valor ≤ 0, juros acima de 50%, descrição com mais de 120
caracteres, data inválida…), além da validação do servidor e da tela.

Limite do projeto no plano gratuito do Neon: 1 GB de banco. Um lançamento ocupa cerca
de 200 bytes, o que dá para milhões de lançamentos.

### Entrar com o Google (opcional)

Aparece "Entrar com o Google" e "Criar conta com o Google" quando o servidor
tem `GOOGLE_CLIENT_ID` e `GOOGLE_CLIENT_SECRET`.

- **Criar conta** pelo Google também exige o código de convite.
- **Entrar** pelo Google procura, nesta ordem: a conta já ligada àquela conta
  Google; uma conta com o mesmo e-mail (verificado pelo Google), que passa a
  aceitar os dois jeitos de entrar; se não houver nenhuma, pede para criar
  conta com o convite.
- Contas criadas só pelo Google não têm senha. Para excluí-las, confirma-se
  digitando o e-mail.
- Fluxo OpenID Connect com troca do código **no servidor**: o navegador nunca
  vê o segredo do cliente nem os tokens do Google. O servidor confere `state`
  (cookie assinado, válido por 10 min), `nonce`, emissor, público
  (`aud` = o seu Client ID), validade e e-mail verificado.

**Como criar o cliente no Google Cloud** (console.cloud.google.com):

1. Crie ou escolha um projeto. Em **APIs e serviços → Tela de permissão
   OAuth**, escolha **Externo**, preencha nome do app e e-mail de suporte e
   use os escopos `openid`, `email` e `profile` (não exigem verificação do
   Google).
2. Enquanto o app estiver em **Teste**, só os e-mails listados em "Usuários de
   teste" conseguem entrar. Para liberar a qualquer conta Google, clique em
   **Publicar app**.
3. Em **Credenciais → Criar credenciais → ID do cliente OAuth**, tipo
   **Aplicativo da Web**. Em "URIs de redirecionamento autorizados" adicione:
   - `https://financas-app-4q62.netlify.app/api/conta/google/retorno`
   - `http://localhost:3100/api/conta/google/retorno` (para testar no computador)
4. Copie o **ID do cliente** e a **Chave secreta do cliente** para as
   variáveis `GOOGLE_CLIENT_ID` e `GOOGLE_CLIENT_SECRET` do Netlify e publique
   de novo.

### Segurança das contas

| Item | Como funciona |
|---|---|
| Senha | Mínimo de 10 caracteres, com maiúscula, minúscula e número. Guardada com **scrypt** (N=2¹⁵, r=8, p=3, uma das configurações recomendadas pela OWASP), nunca em texto. |
| Força bruta | 10 tentativas de login/cadastro por IP a cada 15 min; 5 senhas erradas seguidas bloqueiam a conta por 15 min. |
| Sessão | Cookie `HttpOnly`, `SameSite=Lax`, `Secure` em produção, válido por 30 dias. "Sair" apaga a sessão no banco. |
| Isolamento | Toda consulta filtra pelo usuário da sessão. Os testes confirmam que uma conta não lê, edita nem apaga registros de outra. |
| CSRF | Toda requisição que altera dados exige o cabeçalho `X-Financas` e recusa `Origin` de outro site. |
| Cadastro | Com `CODIGO_ACESSO` definido, criar conta exige esse código de convite. Assim, estranhos não criam contas e não gastam a sua cota da API. |
| Assistente | No modo com conta, só quem está logado usa o assistente (20 perguntas a cada 10 min por conta). |
| SQL | 100% das consultas são parametrizadas. |

## Rodar no computador

Pré-requisito: Node.js 18+.

```bash
cd financas
npm install
```

Sem banco (dados só no navegador):

```bash
ANTHROPIC_API_KEY=sua-chave npm start
```

Com banco (contas), usando a string de conexão do Neon (veja abaixo) ou um
PostgreSQL local:

```bash
DATABASE_URL='postgresql://...' DB_SSL=true ANTHROPIC_API_KEY=sua-chave npm start
```

Abra http://localhost:3100. Sem `ANTHROPIC_API_KEY` o app funciona, só o
assistente fica desligado. A chave é criada em https://console.anthropic.com.

Testes (não chamam a API de verdade):

```bash
npm test
```

Os testes de banco (cadastro, login, isolamento entre contas, bloqueio,
CSRF, exclusão em cascata) só rodam com um PostgreSQL **descartável**, porque
apagam as tabelas:

```bash
TESTE_DATABASE_URL='postgres://usuario@localhost:5432/financas_teste' npm test
```

## Publicar

### Netlify (como está hoje)

Projeto **financas-app-4q62** no Netlify. Os arquivos de `site/` vão pela CDN e
`/api/*` vai para o servidor em `netlify/server/index.mjs` (Netlify Server, um
servidor Node de longa duração). Configuração em `netlify.toml`.

Variáveis do projeto (Project configuration → Environment variables):
`DATABASE_URL` e `CODIGO_ACESSO` (obrigatórias: sem elas o servidor não sobe e
a publicação não vai ao ar) e `ANTHROPIC_API_KEY` (sem ela, só o assistente
fica desligado). Depois de mudar uma variável, publique de novo.

Para publicar pela linha de comando (Node 24+ e Netlify CLI 27.17+):

```bash
cd financas
npx netlify-cli deploy --prod --site 539535ed-e18f-47a6-b305-ab8ad505385f
```

### Render (alternativa)

É um app Node com servidor próprio (a chave da API não pode ir para o
navegador), então precisa de um serviço que rode Node, como Render, Railway ou
Fly.io. No Render: **New + → Web Service**, escolha este repositório e use:

| Campo | Valor |
|---|---|
| Root Directory | `financas` |
| Build Command | `npm install` |
| Start Command | `npm start` |
| Variáveis | `NODE_ENV=production`, `DATABASE_URL`, `DB_SSL=true`, `ANTHROPIC_API_KEY`, `CODIGO_ACESSO`, `TRUST_PROXY=true` |

**`DATABASE_URL`**: no Neon, abra o projeto **financas**, clique em
**Connect**, escolha o banco `financas` e o papel `financas_app`, e copie a
string de conexão (começa com `postgresql://financas_app:...`). Ela contém a
senha do banco: coloque-a **só** na tela de variáveis do Render, nunca em
arquivo do repositório.

**`CODIGO_ACESSO`** (8+ caracteres): com banco, é o código de convite pedido
para criar conta; sem banco, é a senha pedida antes de usar o assistente. Em
produção o servidor **não sobe sem ele**.

## Arquivos

```
financas/
├── servidor.js          servidor HTTP: site, contas, dados e /api/agente
├── banco/esquema.js     tabelas do PostgreSQL
├── netlify/server/      entrada do servidor no Netlify Server
├── netlify.toml         configuração do Netlify
├── lib/banco.js         consultas ao banco (sempre filtradas por usuário)
├── lib/contas.js        senhas (scrypt), sessões e cookies
├── lib/agente.js        instruções do assistente e chamada ao Claude
├── site/
│   ├── index.html
│   ├── css/app.css
│   ├── js/financas.js   cálculos, diagnóstico e resumo enviado à IA
│   ├── js/app.js        telas e eventos
│   ├── js/markdown.js   formata as respostas do assistente (sem innerHTML)
│   ├── js/exemplo.js    dados fictícios
│   ├── sw.js            funcionamento sem internet
│   └── manifest.webmanifest
└── test/                testes (node --test)
```
