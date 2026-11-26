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

Lançamentos, dívidas e a conversa ficam no **armazenamento do navegador**
(`localStorage`) do aparelho. Não há conta nem banco de dados nesta versão:

- outro aparelho não vê os dados (use **Backup** e **Restaurar backup**);
- limpar os dados do navegador apaga tudo, então faça backup de vez em quando.

## Rodar no computador

Pré-requisito: Node.js 18+.

```bash
cd financas
npm install
ANTHROPIC_API_KEY=sua-chave npm start
```

Abra http://localhost:3100. Sem `ANTHROPIC_API_KEY` o app funciona, só o
assistente fica desligado. A chave é criada em https://console.anthropic.com.

Testes (não chamam a API de verdade):

```bash
npm test
```

## Publicar

É um app Node com servidor próprio (a chave da API não pode ir para o
navegador), então precisa de um serviço que rode Node, como Render, Railway ou
Fly.io. No Render: **New + → Web Service**, escolha este repositório e use:

| Campo | Valor |
|---|---|
| Root Directory | `financas` |
| Build Command | `npm install` |
| Start Command | `npm start` |
| Variáveis | `NODE_ENV=production`, `ANTHROPIC_API_KEY`, `CODIGO_ACESSO`, `TRUST_PROXY=true` |

`CODIGO_ACESSO` é uma senha (8+ caracteres) que o app pede antes de usar o
assistente. Em produção o servidor **não sobe sem ela**, para que ninguém que
descubra o endereço gaste a sua cota da API. Além disso, cada endereço IP pode
fazer no máximo 20 perguntas a cada 10 minutos.

## Arquivos

```
financas/
├── servidor.js          servidor HTTP: arquivos do site + /api/agente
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
