import { Lexer, type MarkedToken, type Token, type Tokens } from 'marked';
import { Fragment, useMemo, type ReactNode } from 'react';
import './AssistantText.css';

function cells(row: Tokens.TableCell[]) {
  return row.map((cell, index) => {
    const style = { textAlign: cell.align ?? 'start' } as const;
    return cell.header
      ? <th key={index} scope="col" style={style}>{renderTokens(cell.tokens)}</th>
      : <td key={index} style={style}>{renderTokens(cell.tokens)}</td>;
  });
}

function renderToken(token: MarkedToken): ReactNode {
  switch (token.type) {
    case 'space':
    case 'def': return null;
    case 'hr': return <hr />;
    case 'br': return <br />;
    case 'heading': return <h2>{renderTokens(token.tokens)}</h2>;
    case 'paragraph': return <p>{renderTokens(token.tokens)}</p>;
    case 'strong': return <strong>{renderTokens(token.tokens)}</strong>;
    case 'blockquote': return <blockquote>{renderTokens(token.tokens)}</blockquote>;
    case 'list': {
      const items = token.items.map((item, i) => <li key={i}>{renderTokens(item.tokens)}</li>);
      return token.ordered ? <ol start={token.start === '' ? 1 : token.start}>{items}</ol> : <ul>{items}</ul>;
    }
    case 'table': return (
      <div className="assistant-table" role="region" aria-label="回复表格" tabIndex={0}>
        <table>
          <thead><tr>{cells(token.header)}</tr></thead>
          <tbody>{token.rows.map((row, i) => <tr key={i}>{cells(row)}</tr>)}</tbody>
        </table>
      </div>
    );
    case 'image':
    case 'link': return renderTokens(token.tokens);
    case 'text': return token.tokens ? renderTokens(token.tokens) : token.text;
    case 'escape':
    case 'code':
    case 'codespan': return token.text;
    default: return token.raw;
  }
}

function renderTokens(tokens: Token[]): ReactNode {
  // The stock lexer has no extension tokens. Never render its HTML or spread token attributes.
  return tokens.map((token, index) => <Fragment key={index}>{renderToken(token as MarkedToken)}</Fragment>);
}

export function AssistantText({ text }: { text: string }) {
  const content = useMemo(() => {
    try {
      return renderTokens(Lexer.lex(text));
    } catch {
      return text;
    }
  }, [text]);
  return <div className="assistant-text">{content}</div>;
}
