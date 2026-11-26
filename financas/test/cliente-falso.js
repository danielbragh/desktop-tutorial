// Cliente falso da Anthropic para os testes: grava os parâmetros e devolve
// os eventos de stream combinados, sem chamar a API de verdade.
export function clienteFalso({ eventos = [], final = { stop_reason: 'end_turn' }, erro } = {}) {
  const chamadas = [];
  return {
    chamadas,
    beta: {
      messages: {
        stream(params) {
          chamadas.push(params);
          if (erro) throw erro;
          return {
            async *[Symbol.asyncIterator]() {
              for (const e of eventos) yield e;
            },
            finalMessage: async () => final,
          };
        },
      },
    },
  };
}
