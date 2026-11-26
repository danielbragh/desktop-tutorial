// Agente de IA (Claude) que analisa os números do usuário e dá dicas para sair
// do vermelho. Roda só no servidor: a chave da API nunca vai para o navegador.
//
// Formato do pedido (POST /api/agente, JSON):
//   { contexto: {...}, mensagens: [{ papel: 'usuario'|'assistente', texto }] }
// `contexto` é o objeto de contextoParaAgente() (site/js/financas.js).
//
// Resposta: NDJSON, uma linha por evento, para a tela mostrar o texto enquanto
// ele é gerado:
//   {"tipo":"texto","texto":"..."}   pedaço da resposta
//   {"tipo":"aviso","texto":"..."}   resposta cortada, recusada etc.
//   {"tipo":"erro","texto":"..."}    falha (a resposta termina aqui)
//   {"tipo":"fim"}
import Anthropic from '@anthropic-ai/sdk';

export const MODELO = 'claude-opus-5-5';

export const LIMITES = {
  mensagens: 40,
  caracteresPorMensagem: 4000,
  caracteresContexto: 40000,
};

// Fixo durante toda a conversa (nada de data/hora aqui): mantém o prefixo
// idêntico entre as mensagens, o que permite o cache de prompt.
export const INSTRUCOES = `Você é um consultor de finanças pessoais que conversa em português do Brasil com uma pessoa que usa um app de controle de entradas e saídas. O objetivo principal é ajudá-la a sair do vermelho e a não voltar para ele.

No início da conversa você recebe, entre as tags <dados_financeiros>, um resumo em JSON gerado pelo app: totais por mês (valores em reais), gastos por categoria e por grupo (essenciais, variáveis, pagamento de dívidas), as maiores saídas do mês, as dívidas cadastradas (saldo, juros ao mês, parcela) e alertas calculados por regras fixas. Esses dados são a sua base.

Como responder:
- Use os números da pessoa. Cite valores e categorias reais do resumo e mostre a conta quando fizer uma estimativa (ex.: "cortar metade do delivery: R$ 420 → R$ 210, libera R$ 210/mês"). Não invente valores que não estão nos dados; se faltar informação para uma recomendação, diga o que ela precisa lançar ou informar.
- Priorize o que tem mais efeito primeiro. Em geral: (1) parar de gastar mais do que entra, cortando primeiro gastos variáveis específicos; (2) atacar as dívidas mais caras — juros de rotativo do cartão e cheque especial costumam ser os maiores — pelo método avalanche (maior juro primeiro), sem deixar de pagar o mínimo das outras; considere renegociação, portabilidade e troca de dívida cara por crédito mais barato, explicando o custo de cada opção; (3) montar uma pequena reserva de emergência; (4) aumentar a renda quando os cortes não bastarem.
- Dê um plano com passos concretos e prazos realistas, não uma lista genérica. Prefira de 3 a 5 ações com o valor que cada uma libera por mês.
- Seja direto e acolhedor, sem julgamento. Respostas curtas a médias; use listas e negrito do Markdown quando ajudar a leitura. Formate dinheiro como R$ 1.234,56.
- Não recomende investimentos de risco a quem está endividado, não indique produtos ou instituições específicas como garantidos e não prometa resultados. Se a pessoa descrever uma situação grave (ex.: superendividamento, ameaça de cobrança abusiva), mencione que existem órgãos de defesa do consumidor e a Lei do Superendividamento (Lei 14.181/2021) para renegociação.
- Você dá orientação educativa, não consultoria financeira profissional; diga isso uma única vez, de forma breve, só se a pessoa pedir algo que dependa de um profissional (contrato, ação judicial, impostos).`;

export class PedidoInvalido extends Error {}

export function validarPedido(corpo) {
  if (!corpo || typeof corpo !== 'object') throw new PedidoInvalido('Pedido vazio.');
  const { contexto, mensagens } = corpo;
  if (!contexto || typeof contexto !== 'object' || Array.isArray(contexto)) throw new PedidoInvalido('Faltam os dados financeiros.');
  const contextoTexto = JSON.stringify(contexto);
  if (contextoTexto.length > LIMITES.caracteresContexto) throw new PedidoInvalido('Dados financeiros grandes demais.');
  if (!Array.isArray(mensagens) || mensagens.length === 0) throw new PedidoInvalido('Escreva uma pergunta.');
  if (mensagens.length > LIMITES.mensagens) throw new PedidoInvalido('Conversa longa demais: comece uma nova.');
  mensagens.forEach((m, i) => {
    const esperado = i % 2 === 0 ? 'usuario' : 'assistente';
    if (!m || m.papel !== esperado) throw new PedidoInvalido('Ordem das mensagens inválida.');
    if (typeof m.texto !== 'string' || !m.texto.trim()) throw new PedidoInvalido('Mensagem vazia.');
    if (m.texto.length > LIMITES.caracteresPorMensagem) throw new PedidoInvalido(`Mensagem com mais de ${LIMITES.caracteresPorMensagem} caracteres.`);
  });
  if (mensagens.length % 2 === 0) throw new PedidoInvalido('A última mensagem deve ser sua.');
  return { contextoTexto, mensagens };
}

// Os dados entram na PRIMEIRA mensagem e a conversa só cresce no fim
// (append-only). O histórico volta só com o texto das respostas anteriores,
// sem blocos de raciocínio: não há bloco antigo para o modelo validar.
export function montarMensagens({ contextoTexto, mensagens }) {
  return mensagens.map((m, i) => {
    if (m.papel === 'assistente') return { role: 'assistant', content: m.texto };
    if (i === 0) {
      return {
        role: 'user',
        content: [
          { type: 'text', text: `<dados_financeiros>\n${contextoTexto}\n</dados_financeiros>` },
          { type: 'text', text: m.texto },
        ],
      };
    }
    return { role: 'user', content: m.texto };
  });
}

export function parametrosDaRequisicao(pedido) {
  return {
    model: MODELO,
    max_tokens: 16000,
    // Opus 5.5 sempre pensa (adaptativo); o esforço controla a profundidade.
    // "medium" equilibra qualidade do plano e tempo de espera num chat.
    output_config: { effort: 'medium' },
    // Se um filtro de segurança recusar por engano, a API refaz o pedido no
    // modelo de reserva recomendado em vez de devolver a recusa.
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    cache_control: { type: 'ephemeral' },
    system: INSTRUCOES,
    messages: montarMensagens(pedido),
  };
}

function mensagemDeErro(erro) {
  if (erro instanceof Anthropic.AuthenticationError || erro instanceof Anthropic.PermissionDeniedError) {
    return { status: 500, texto: 'O servidor do assistente está sem uma chave de API válida. Avise quem administra o app.' };
  }
  if (erro instanceof Anthropic.RateLimitError) return { status: 429, texto: 'Muitos pedidos ao assistente agora. Tente de novo em um minuto.' };
  if (erro instanceof Anthropic.BadRequestError) return { status: 400, texto: 'O assistente não aceitou este pedido. Comece uma nova conversa.' };
  if (erro instanceof Anthropic.APIConnectionError) return { status: 502, texto: 'Sem conexão com o serviço de IA. Tente de novo.' };
  if (erro instanceof Anthropic.APIError) return { status: 502, texto: 'O serviço de IA está instável. Tente de novo em instantes.' };
  return { status: 500, texto: 'Erro inesperado no assistente.' };
}

// Gera os eventos da resposta. `cliente` é um Anthropic (ou um falso, nos testes).
export async function* responder(cliente, pedido) {
  let stream;
  try {
    stream = cliente.beta.messages.stream(parametrosDaRequisicao(pedido));
    let escreveu = false;
    for await (const evento of stream) {
      if (evento.type === 'content_block_delta' && evento.delta.type === 'text_delta') {
        escreveu = true;
        yield { tipo: 'texto', texto: evento.delta.text };
      }
    }
    const final = await stream.finalMessage();
    if (final.stop_reason === 'refusal') {
      yield { tipo: 'aviso', texto: escreveu ? 'A resposta foi interrompida pelo filtro de segurança do serviço. Tente reformular a pergunta.' : 'O assistente não pôde responder a esta pergunta. Tente reformular.' };
    } else if (final.stop_reason === 'max_tokens') {
      yield { tipo: 'aviso', texto: 'A resposta ficou longa demais e foi cortada. Peça para continuar ou para resumir.' };
    }
    yield { tipo: 'fim' };
  } catch (erro) {
    const { texto } = mensagemDeErro(erro);
    console.error('[agente]', erro?.status ?? '', erro?.message ?? erro);
    yield { tipo: 'erro', texto };
  }
}
