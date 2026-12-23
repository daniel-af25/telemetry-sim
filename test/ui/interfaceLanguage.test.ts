/**
 * The interface is in English. This fails when Portuguese text appears again in the files of the
 * interface: in any string of `src/`, in `index.html` or in a `content:` of a stylesheet. It
 * looks for accented letters and for common Portuguese words. Comments are not strings, so they do
 * not count, and the names of places come from the map data, not from these files.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseAst } from 'vite';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

const ACCENTED = /[ÀÁÂÃÇÉÊÍÓÔÕÚÜàáâãçéêíóôõúü]/;

/** Words that are not also English words, CSS values or names used in the code. */
const PORTUGUESE_WORDS = [
  'abrir', 'acel', 'aceder', 'acelerar', 'adicionar', 'antes', 'ao', 'aos', 'apagar', 'aqui', 'arrastar',
  'atrasado', 'aviso', 'avisos', 'baixo', 'calcular', 'campo', 'cancelar', 'carga', 'carregar',
  'carro', 'chuva', 'com', 'comparar', 'condutor', 'curva', 'curvas', 'dados', 'das', 'de',
  'declive', 'depois', 'desconhecido', 'desligar', 'destacar', 'detalhes', 'direita', 'distancia',
  'dos', 'entre', 'erro', 'escala', 'escolher', 'escolhe', 'esq', 'esta', 'estado', 'estrada', 'falha',
  'faltam', 'fantasma', 'fechar', 'ficheiro', 'fim', 'foi', 'gelo', 'gravar', 'guardada',
  'guardadas', 'guardar', 'incidente', 'incidentes', 'iniciar', 'leituras', 'ler', 'ligar', 'limite',
  'limites', 'linha', 'linhas', 'livre', 'lugar', 'maior', 'mais', 'mapa', 'margem', 'massa',
  'medida', 'menos', 'mesmo', 'modo', 'mostrar', 'muito', 'nas', 'nenhum', 'nenhuma', 'nos', 'nota',
  'notas', 'ocultar', 'onde', 'ou', 'outra', 'outro', 'parado', 'paragem', 'parar', 'para', 'parte',
  'partilhar', 'passageiros', 'pausar', 'pela', 'pelo', 'percurso', 'perto', 'pesquisar', 'piso',
  'pneus', 'pode', 'por', 'porque', 'primeiro', 'quando', 'recarrega', 'recolher', 'rede',
  'remover', 'renomear', 'reta', 'retas', 'roda', 'saltar', 'seco', 'seguir', 'sem', 'sempre',
  'sinal', 'sobre', 'sua', 'tamanho', 'tempo', 'tenta', 'todas', 'todos', 'trav', 'travagem', 'travar',
  'uma', 'umas', 'uns', 'usar', 'valor', 'valores', 'vel', 'velocidade', 'ver', 'vetores', 'vez', 'viagem',
  'viagens', 'voltar', 'ficheiros', 'guardado', 'inicio', 'lado', 'nova', 'novo', 'relatorio', 'relevo',
  'apresentar', 'branco', 'cinzento', 'diagrama', 'escuro', 'isometrico', 'laranja', 'preto', 'verde', 'vermelho',
];

const PORTUGUESE = new RegExp(`(?<![\\p{L}\\p{N}_])(?:${PORTUGUESE_WORDS.join('|')})(?![\\p{L}\\p{N}_])`, 'iu');

/** A string that may look Portuguese, named one by one with its file. */
const EXCEPTIONS: ReadonlyArray<{ file: string; text: string; why: string }> = [
  {
    file: 'src/core/scoreUncertainty.ts',
    text: 'Coupé',
    why: 'a body style as the vehicle catalog writes it, matched and never shown',
  },
  {
    file: 'src/ui/savedTripLabels.ts',
    text: 'Carro do CSV',
    why: 'stored by earlier versions in saved trips, shown in English',
  },
];

interface Found {
  file: string;
  text: string;
}

/** Addresses end in `.com`, which is also a Portuguese word. */
const withoutAddresses = (text: string): string => text.replace(/https?:\/\/\S+/g, '');

const isPortuguese = (text: string): boolean => {
  const plain = withoutAddresses(text);
  return ACCENTED.test(plain) || PORTUGUESE.test(plain);
};

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return entry.name.endsWith('.ts') ? [path] : [];
  });
}

/** Every string and every fixed piece of a template string. Comments are not in the tree. */
function stringsOf(code: string): string[] {
  const strings: string[] = [];
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (typeof value !== 'object' || value === null) return;
    const node = value as { type?: unknown; value?: unknown };
    if (node.type === 'Literal' && typeof node.value === 'string') strings.push(node.value);
    if (node.type === 'TemplateElement') {
      const { cooked, raw } = node.value as { cooked?: string | null; raw: string };
      strings.push(cooked ?? raw);
    }
    Object.values(value).forEach(visit);
  };
  visit(parseAst(code, { lang: 'ts' }));
  return strings;
}

function interfaceStrings(): Found[] {
  const read = (path: string): string => readFileSync(path, 'utf8');
  const named = (path: string, texts: string[]): Found[] => {
    const file = relative(ROOT, path).replaceAll('\\', '/');
    return texts.map((text) => ({ file, text }));
  };
  const page = join(ROOT, 'index.html');
  const styles = ['src/style.css', 'src/ui/comparisonPanel.css'].map((file) => join(ROOT, file));
  return [
    ...sourceFiles(join(ROOT, 'src')).flatMap((path) => named(path, stringsOf(read(path)))),
    ...named(page, [read(page).replace(/<!--[\s\S]*?-->/g, '')]),
    ...styles.flatMap((path) => named(path, read(path).match(/content:\s*(['"]).*?\1/g) ?? [])),
  ];
}

const isException = ({ file, text }: Found): boolean =>
  EXCEPTIONS.some((exception) => exception.file === file && exception.text === text);

describe('the language of the interface', () => {
  const found = interfaceStrings();

  it('tells Portuguese from English', () => {
    for (const text of ['Abrir viagem', 'Sem nota', 'Aderência', 'Fechar', '12 linhas rejeitadas', 'Escuro 3D', 'DIAGRAMA G-G']) {
      expect(isPortuguese(text), text).toBe(true);
    }
    for (const text of ['Open trip', 'No score', 'Road grip', 'https://a.basemaps.cartocdn.com/x']) {
      expect(isPortuguese(text), text).toBe(false);
    }
  });

  it('has no Portuguese text', () => {
    expect(found.length).toBeGreaterThan(1000);
    const portuguese = found.filter((entry) => isPortuguese(entry.text) && !isException(entry));
    expect(portuguese.map(({ file, text }) => `${file}: ${JSON.stringify(text)}`)).toEqual([]);
  });

  it('names no exception that is gone', () => {
    const unused = EXCEPTIONS.filter(
      (exception) => !found.some((entry) => entry.file === exception.file && entry.text === exception.text),
    );
    expect(unused).toEqual([]);
  });
});
