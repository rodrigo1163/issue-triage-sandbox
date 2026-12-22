export type TriageCommentInput = {
  triageId: string;
  category: 'BUG' | 'IMPROVEMENT' | 'QUESTION';
  summary: string | null;
  nextStep: string | null;
};

export type RenderedTriageComment = {
  marker: string;
  body: string;
};

const MARKER_PREFIX = '<!-- issue-triage-assistant:v1:triage:';
const MARKER_SUFFIX = ' -->';

function requireNonEmpty(value: string | null, fieldName: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`${fieldName} must be a non-empty string`);
  }

  return value;
}

function renderBlockquote(value: string, marker: string): string {
  const markerSafeValue = value.replaceAll(
    marker,
    marker.replace('<', '&lt;').replace('>', '&gt;'),
  );

  return markerSafeValue
    .replace(/\r\n?|\n/g, '\n')
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n');
}

export function renderTriageComment(
  input: TriageCommentInput,
): RenderedTriageComment {
  const triageId = requireNonEmpty(input.triageId, 'triageId');
  const summary = requireNonEmpty(input.summary, 'summary');
  const nextStep = requireNonEmpty(input.nextStep, 'nextStep');
  const marker = `${MARKER_PREFIX}${triageId}${MARKER_SUFFIX}`;

  const body = [
    '## Triagem automática',
    '',
    `- **Categoria:** \`${input.category}\``,
    '',
    '**Resumo**',
    '',
    renderBlockquote(summary, marker),
    '',
    '**Próximo passo**',
    '',
    renderBlockquote(nextStep, marker),
    '',
    marker,
  ].join('\n');

  return { marker, body };
}
