import { Lexer, type MarkedToken, type Token } from 'marked';

function readToken(token: MarkedToken): string {
  switch (token.type) {
    case 'space':
    case 'def':
    case 'hr': return '';
    case 'br': return '\n';
    case 'list': return token.items.map((item, index) => {
      const number = token.ordered ? `${Number(token.start) + index}. ` : '';
      return number + readTokens(item.tokens, '\n');
    }).join('\n');
    case 'blockquote': return readTokens(token.tokens, '\n');
    case 'table': return [token.header, ...token.rows]
      .map(row => row.map(cell => readTokens(cell.tokens)).join('，'))
      .join('\n');
    case 'heading':
    case 'paragraph':
    case 'strong':
    case 'image':
    case 'link': return readTokens(token.tokens);
    case 'text': return token.tokens ? readTokens(token.tokens) : token.text;
    case 'escape':
    case 'code':
    case 'codespan': return token.text;
    default: return token.raw;
  }
}

function readTokens(tokens: Token[], separator = ''): string {
  return tokens.map(token => readToken(token as MarkedToken)).filter(Boolean).join(separator);
}

export function spokenText(text: string): string {
  try {
    return readTokens(Lexer.lex(text), '\n');
  } catch {
    return text;
  }
}
