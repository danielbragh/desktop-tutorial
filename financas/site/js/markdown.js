// Markdown mínimo para as respostas do assistente: parágrafos, listas,
// títulos, **negrito**, *itálico* e `código`. Monta nós do DOM direto (sem
// innerHTML), então nenhum texto vindo da IA vira HTML executável.

function inline(texto) {
  const frag = document.createDocumentFragment();
  const re = /(\*\*[^*]+\*\*|__[^_]+__|`[^`]+`|\*[^*\s][^*]*\*)/g;
  let ultimo = 0;
  for (const m of texto.matchAll(re)) {
    if (m.index > ultimo) frag.append(texto.slice(ultimo, m.index));
    const t = m[0];
    let no;
    if (t.startsWith('**') || t.startsWith('__')) {
      no = document.createElement('strong');
      no.append(inline(t.slice(2, -2)));
    } else if (t.startsWith('`')) {
      no = document.createElement('code');
      no.textContent = t.slice(1, -1);
    } else {
      no = document.createElement('em');
      no.textContent = t.slice(1, -1);
    }
    frag.append(no);
    ultimo = m.index + t.length;
  }
  if (ultimo < texto.length) frag.append(texto.slice(ultimo));
  return frag;
}

export function renderizarMarkdown(texto) {
  const raiz = document.createDocumentFragment();
  let lista = null;
  let paragrafo = null;
  const fechar = () => {
    lista = null;
    paragrafo = null;
  };
  for (const bruta of String(texto).split('\n')) {
    const linha = bruta.trimEnd();
    if (!linha.trim()) {
      fechar();
      continue;
    }
    const titulo = linha.match(/^\s*#{1,6}\s+(.*)$/);
    const marcador = linha.match(/^\s*[-*•]\s+(.*)$/);
    const numero = linha.match(/^\s*(\d+)[.)]\s+(.*)$/);
    if (/^\s*(-{3,}|\*{3,})\s*$/.test(linha)) {
      fechar();
      raiz.append(document.createElement('hr'));
    } else if (titulo) {
      fechar();
      const h = document.createElement('h4');
      h.append(inline(titulo[1]));
      raiz.append(h);
    } else if (marcador || numero) {
      const tag = marcador ? 'UL' : 'OL';
      if (!lista || lista.tagName !== tag) {
        paragrafo = null;
        lista = document.createElement(tag);
        if (numero && numero[1] !== '1') lista.start = Number(numero[1]);
        raiz.append(lista);
      }
      const li = document.createElement('li');
      li.append(inline(marcador ? marcador[1] : numero[2]));
      lista.append(li);
    } else if (lista && /^\s{2,}/.test(bruta)) {
      // continuação de um item de lista
      lista.lastElementChild.append(' ', inline(linha.trim()));
    } else {
      lista = null;
      if (!paragrafo) {
        paragrafo = document.createElement('p');
        raiz.append(paragrafo);
      } else paragrafo.append(document.createElement('br'));
      paragrafo.append(inline(linha));
    }
  }
  return raiz;
}
