import {
  renderTriageComment,
  type TriageCommentInput,
} from './triage-comment-renderer';

describe('renderTriageComment', () => {
  it('renders category, summary, next step, and deterministic marker', () => {
    const rendered = renderTriageComment({
      triageId: 'clx123',
      category: 'BUG',
      summary: 'Relato de falha: ‘Ao enviar o formulário, recebo erro 500.’',
      nextStep:
        'Pedir os passos de reprodução e o log ou a mensagem completa do erro.',
    });

    expect(rendered.marker).toBe(
      '<!-- issue-triage-assistant:v1:triage:clx123 -->',
    );
    expect(rendered.body).toBe(`## Triagem automática

- **Categoria:** \`BUG\`

**Resumo**

> Relato de falha: ‘Ao enviar o formulário, recebo erro 500.’

**Próximo passo**

> Pedir os passos de reprodução e o log ou a mensagem completa do erro.

<!-- issue-triage-assistant:v1:triage:clx123 -->`);
    expect(rendered.body.split(rendered.marker)).toHaveLength(2);
  });

  it('renders IMPROVEMENT using the same safe structure', () => {
    const rendered = renderTriageComment({
      triageId: 'triage-improvement',
      category: 'IMPROVEMENT',
      summary: 'A busca poderia oferecer filtros por responsável.',
      nextStep:
        'Pedir um exemplo do filtro esperado e a prioridade da mudança.',
    });

    expect(rendered.body).toContain('- **Categoria:** `IMPROVEMENT`');
    expect(rendered.body).toContain(
      '> A busca poderia oferecer filtros por responsável.',
    );
    expect(rendered.body).toContain(
      '> Pedir um exemplo do filtro esperado e a prioridade da mudança.',
    );
    expect(rendered.body).toContain(rendered.marker);
  });

  it('converts multiline values into blockquote lines', () => {
    const input: TriageCommentInput = {
      triageId: 'triage-multiline',
      category: 'BUG',
      summary: 'Primeira linha\nSegunda linha',
      nextStep: 'Coletar o log\r\nE confirmar os passos',
    };

    const rendered = renderTriageComment(input);

    expect(rendered.body).toContain('> Primeira linha\n> Segunda linha');
    expect(rendered.body).toContain('> Coletar o log\n> E confirmar os passos');
    expect(rendered.body).not.toContain('\nSegunda linha\n\n**');
    expect(rendered.body.split(rendered.marker)).toHaveLength(2);
  });

  it('escapes Markdown and HTML syntax inside persisted values', () => {
    const rendered = renderTriageComment({
      triageId: 'triage-safe-text',
      category: 'BUG',
      summary:
        '<script>alert(1)</script>\n# título [link](https://example.com)',
      nextStep: '* não executar **comandos**',
    });

    expect(rendered.body).toContain(
      '> &lt;script&gt;alert\\(1\\)&lt;/script&gt;\n> \\# título \\[link\\]\\(https://example.com\\)',
    );
    expect(rendered.body).toContain('> \\* não executar \\*\\*comandos\\*\\*');
    expect(rendered.body).not.toContain('<script>');
  });

  it('escapes setext headings and ordered lists after normalizing line endings', () => {
    const { body } = renderTriageComment({
      triageId: 'triage-lines',
      category: 'BUG',
      summary: 'Título\r\n===\rSubtítulo\n---',
      nextStep: 'Passos\r1. Primeiro\r\n  2) Segundo\n3.\r4.5',
    });

    expect(body).toContain('> Título\n> \\=\\=\\=\n> Subtítulo\n> \\-\\-\\-');
    expect(body).toContain(
      '> Passos\n> 1\\. Primeiro\n>   2\\) Segundo\n> 3\\.\n> 4.5',
    );
    expect(body).not.toContain('\r');
  });

  it('rejects an empty triage id, summary, or next step', () => {
    const validInput: TriageCommentInput = {
      triageId: 'triage-id',
      category: 'BUG',
      summary: 'Resumo válido',
      nextStep: 'Próximo passo válido',
    };

    const invalidInputs: TriageCommentInput[] = [
      { ...validInput, triageId: '  ' },
      { ...validInput, summary: null },
      { ...validInput, summary: '\n' },
      { ...validInput, nextStep: null },
      { ...validInput, nextStep: '  ' },
    ];

    for (const input of invalidInputs) {
      expect(() => renderTriageComment(input)).toThrow();
    }
  });
});
