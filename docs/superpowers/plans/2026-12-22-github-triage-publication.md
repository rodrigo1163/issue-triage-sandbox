# Publicação idempotente da triagem no GitHub — Plano de Implementação

> **Para agentes:** REQUIRED SUB-SKILL: Use `superpowers:subagent-driven-development` (recomendado) ou `superpowers:executing-plans` para implementar este plano tarefa por tarefa. Os passos usam a sintaxe de checkbox (`- [ ]`) para acompanhamento.

**Goal:** Publicar no GitHub um comentário seguro e idempotente para cada triagem `ANALYZED`, persistindo o estado, a confirmação ou a falha sem criar comentários duplicados em redeliveries ou reprocessamentos.

**Architecture:** O Worker continuará sendo o único componente responsável por publicar no GitHub, depois de persistir uma análise validada. A publicação terá um estado próprio, independente do estado da análise, com uma reivindicação atômica no PostgreSQL e um marcador determinístico no comentário para recuperar o caso em que o GitHub aceitou o comentário, mas o Worker caiu antes de persistir a confirmação.

**Tech Stack:** NestJS, TypeScript, Prisma/PostgreSQL, Zod, SQS, `fetch` nativo do Node.js 24+ e GitHub REST API de comentários de issues.

**Spec:** `TODO.md` — atividade 2; `docs/desafio.md` — publicação do comentário e registro da confirmação externa.

## Global Constraints

- Somente triagens com `status = ANALYZED` e `category`, `summary` e `nextStep` não nulos podem gerar comentário.
- Triagens `HUMAN_REVIEW` não publicam comentário automático nesta atividade; permanecem consultáveis como revisão humana e não recebem uma proposta incompleta da IA.
- O token `GITHUB_TOKEN` existe somente no ambiente do Worker e nunca deve ser impresso em logs, persistido no banco ou incluído em arquivos versionados.
- O Worker não pode fechar a issue, abrir pull request, alterar labels, atribuir responsáveis ou modificar o corpo da issue; a única ação externa permitida é criar um comentário de issue.
- O comentário usa somente os valores persistidos após a validação da análise; o serviço de publicação não chama a IA nem consulta o catálogo.
- O comentário deve conter o marcador `<!-- issue-triage-assistant:v1:triage:<triageId> -->` exatamente uma vez.
- As chamadas ao GitHub usam `Accept: application/vnd.github+json`, `Authorization: Bearer <token>` e `X-GitHub-Api-Version: 2026-03-10`.
- Uma falha do GitHub deve ser persistida como `FAILED`; o mecanismo completo de retry agendado pertence à atividade 4 de `TODO.md`.
- A publicação deve ser idempotente mesmo quando o processo cai depois de o GitHub criar o comentário e antes de o banco registrar o `commentId`.

## Review Focus

- **Comentário criado antes da queda do Worker:** uma nova tentativa encontra o marcador existente via `GET` e não faz um segundo `POST`. Teste: `reuses an existing marked comment after a previous attempt crashed` em `triage-publication.service.spec.ts`.
- **Duas tentativas concorrentes:** somente uma consegue a reivindicação `PUBLISHING`; a outra não cria comentário. Teste: `does not publish when another active claim owns the triage`.
- **Resposta não bem-sucedida do GitHub:** nenhum comentário é considerado publicado, o erro é truncado e `publicationStatus` fica `FAILED`. Teste: `marks a GitHub API failure without persisting publication confirmation`.
- **Triagem sem campos validados:** não deve haver chamada HTTP nem comentário parcial; a falha deve ser registrada. Teste: `fails closed when analyzed triage lacks summary or next step`.
- **Redelivery de mensagem já analisada:** o Worker não chama a IA novamente; ele consulta o estado da publicação e retorna sem duplicar quando já está `PUBLISHED`. Teste: `publishes an ANALYZED redelivery without invoking the graph` em `sqs-consumer.service.spec.ts`.

---

## Decisões de domínio

### Escopo da publicação

O comentário automático será produzido somente para o caminho:

```text
QUEUED
  → análise especializada válida
  → ANALYZED + publicationStatus=PENDING
  → PUBLISHING
  → PUBLISHED
```

Os caminhos abaixo não publicam nesta atividade:

```text
HUMAN_REVIEW → publicationStatus=NOT_REQUIRED
ANALYZED + falha no GitHub → publicationStatus=FAILED
```

Isso evita publicar uma “triagem” sem resumo ou próximo passo quando a aplicação decidiu que a issue precisa de revisão humana. A atividade 3 pode retornar esse estado pelo endpoint; a atividade 4 poderá criar uma política explícita para repetir falhas.

### Estado persistido

Adicionar o enum Prisma:

```text
PublicationStatus = NOT_REQUIRED | PENDING | PUBLISHING | PUBLISHED | FAILED
```

`PUBLISHING` é um estado interno de lease para impedir duas chamadas simultâneas. Os estados exigidos pelo TODO continuam representados por `PENDING`, `PUBLISHED` e `FAILED`; `NOT_REQUIRED` representa revisão humana e `PUBLISHING` representa uma tentativa em andamento.

Adicionar ao modelo `IssueTriage`:

| Campo                    | Tipo                | Uso                                                                                                     |
| ------------------------ | ------------------- | ------------------------------------------------------------------------------------------------------- |
| `publicationStatus`      | `PublicationStatus` | Estado da publicação; default `NOT_REQUIRED`.                                                           |
| `githubCommentId`        | `String?`           | Identificador retornado pelo GitHub, convertido para string para evitar problemas de precisão numérica. |
| `githubCommentUrl`       | `String?`           | `html_url` retornada pelo GitHub, para confirmação e demonstração.                                      |
| `publicationError`       | `String?`           | Motivo normalizado da última falha; máximo lógico de 500 caracteres.                                    |
| `publicationAttempts`    | `Int`               | Quantidade de reivindicações de publicação; default `0`.                                                |
| `publicationClaimId`     | `String?`           | Token aleatório da tentativa atual, usado para proteger as transições.                                  |
| `publicationClaimedAt`   | `DateTime?`         | Momento da reivindicação atual, usado para reconhecer leases abandonados.                               |
| `publicationPublishedAt` | `DateTime?`         | Momento em que a confirmação foi persistida.                                                            |

Ao criar a migration, fazer backfill de registros existentes:

- `ANALYZED` com `category`, `summary` e `nextStep` preenchidos devem receber `publicationStatus = PENDING`, para não perder análises já concluídas.
- `HUMAN_REVIEW`, `RECEIVED` e `QUEUED` devem permanecer `NOT_REQUIRED` até que o fluxo correspondente os altere.

### Idempotência

A chave lógica da publicação é o `triageId`, não o `eventId` recebido pelo GitHub. O corpo deve conter o marcador:

```html
<!-- issue-triage-assistant:v1:triage:<triageId> -->
```

O algoritmo deve:

1. Reivindicar a triagem de forma condicional no PostgreSQL.
2. Listar os comentários existentes da issue, paginando até o fim.
3. Procurar o marcador exato.
4. Se encontrar, persistir o identificador e a URL desse comentário sem fazer `POST`.
5. Se não encontrar, criar exatamente um comentário.
6. Persistir a confirmação usando o `publicationClaimId` da tentativa.

Se houver mais de um comentário com o mesmo marcador por causa de dados antigos, escolher o primeiro retornado pelo GitHub, persistir sua confirmação e não criar outro. A implementação não deve apagar comentários existentes.

O lease `PUBLISHING` deve ser recuperável quando `publicationClaimedAt` for mais antigo que `PUBLICATION_CLAIM_TTL_MS = 60_000`. O timeout HTTP deve ser `PUBLICATION_REQUEST_TIMEOUT_MS = 10_000`, menor que o TTL, para reduzir a possibilidade de duas tentativas ativas.

### Formato do comentário

Criar o comentário com este formato estável, sem incluir evidências JSON ou texto novo da IA:

```markdown
## Triagem automática

- **Categoria:** `BUG`

**Resumo**

> Relato de falha: ‘Ao enviar o formulário, recebo erro 500.’

**Próximo passo**

> Pedir os passos de reprodução e o log ou a mensagem completa do erro.

<!-- issue-triage-assistant:v1:triage:clx123 -->
```

O valor da categoria vem do enum persistido. `summary` e `nextStep` devem ser validados como strings não vazias antes da renderização. Quebras de linha nesses campos devem ser convertidas em linhas adicionais de blockquote; não devem poder alterar a estrutura do cabeçalho ou do marcador.

## Mapa de arquivos

### Criar

- `apps/worker/src/services/github/github-issue-comments.client.ts` — cliente HTTP autenticado para listar e criar comentários de issue.
- `apps/worker/src/services/github/github.module.ts` — módulo que registra e exporta o cliente do GitHub.
- `apps/worker/src/services/triage/triage-comment-renderer.ts` — renderização determinística do comentário e do marcador.
- `apps/worker/src/services/triage/triage-comment-renderer.spec.ts` — testes do formato e da validação do comentário.
- `apps/worker/src/services/triage/triage-publication.service.ts` — orquestração da reivindicação, busca do marcador, criação e persistência.
- `apps/worker/src/services/triage/triage-publication.service.spec.ts` — testes de sucesso, falha, redelivery, lease e duplicidade.
- `apps/worker/src/services/github/github-issue-comments.client.spec.ts` — testes HTTP simulados do cliente.
- `apps/api/prisma/migrations/20261222130000_add_github_publication/migration.sql` — migration do estado e da confirmação da publicação.

### Modificar

- `apps/api/prisma/schema.prisma` — enum `PublicationStatus` e campos de publicação em `IssueTriage`.
- `apps/worker/src/env/env.ts` — `GITHUB_TOKEN` obrigatório e `GITHUB_API_URL` opcional com default `https://api.github.com`.
- `apps/worker/src/env/env.service.ts` — acesso tipado às novas variáveis, se necessário após a alteração do schema.
- `apps/worker/.env.example` — placeholder sem segredo real.
- `apps/worker/src/services/triage/issue-triage.repository.ts` — transições condicionais de análise e publicação.
- `apps/worker/src/services/triage/issue-triage.repository.spec.ts` — asserções das transições atômicas e do `PENDING` após `markAnalyzed`.
- `apps/worker/src/services/triage/issue-triage.module.ts` — registro do serviço de publicação e import do módulo do GitHub.
- `apps/worker/src/services/aws/sqs-consumer.service.ts` — publicação após análise e processamento de redeliveries `ANALYZED`.
- `apps/worker/src/services/aws/sqs-consumer.service.spec.ts` — mocks e testes da integração com o publicador.
- `README.md` — configuração do token, fluxo atualizado e marcação da atividade 2 como concluída após a implementação.
- `TODO.md` — marcar somente os itens da seção “Publicar a triagem no GitHub” que forem comprovados pelos testes.

## Interfaces entre componentes

### Cliente de comentários do GitHub

Em `apps/worker/src/services/github/github-issue-comments.client.ts`, expor:

```ts
export type GithubIssueComment = {
  id: string;
  htmlUrl: string;
  body: string;
  createdAt: string;
};

export abstract class GithubIssueCommentsClient {
  abstract list(
    repository: string,
    issueNumber: number,
  ): Promise<readonly GithubIssueComment[]>;

  abstract create(
    repository: string,
    issueNumber: number,
    body: string,
  ): Promise<GithubIssueComment>;
}

export class GithubIssueCommentsHttpClient extends GithubIssueCommentsClient {
  // implement list/create using EnvService and fetch
}
```

O módulo deve registrar `{ provide: GithubIssueCommentsClient, useClass: GithubIssueCommentsHttpClient }` e exportar `GithubIssueCommentsClient`. O uso de uma classe abstrata como token permite que o serviço de publicação seja testado com um mock sem chamar a internet. A implementação concreta deve validar a resposta JSON com Zod antes de retornar.

### Renderizador

Em `triage-comment-renderer.ts`, expor uma função pura:

```ts
export type TriageCommentInput = {
  triageId: string;
  category: "BUG" | "IMPROVEMENT" | "QUESTION";
  summary: string | null;
  nextStep: string | null;
};

export type RenderedTriageComment = {
  marker: string;
  body: string;
};

export function renderTriageComment(
  input: TriageCommentInput,
): RenderedTriageComment;
```

A função deve lançar erro de domínio quando `triageId`, `summary` ou `nextStep` forem vazios. Ela deve devolver o marcador usado tanto no corpo quanto na busca dos comentários.

### Serviço de publicação

Em `triage-publication.service.ts`, expor:

```ts
export type PublicationResult =
  | {
      status: "PUBLISHED";
      commentId: string;
      commentUrl: string;
      duplicate: boolean;
    }
  | {
      status: "SKIPPED";
      reason:
        "NOT_REQUIRED" | "ALREADY_PUBLISHED" | "ALREADY_FAILED" | "IN_PROGRESS";
    }
  | {
      status: "FAILED";
      reason: string;
    };

@Injectable()
export class TriagePublicationService {
  publishIfPending(triageId: string): Promise<PublicationResult>;
}
```

`FAILED` é retornado quando a falha foi persistida. Falhas ao persistir o próprio estado devem ser lançadas, para que a mensagem do SQS possa ser redeliverada sem esconder uma inconsistência.

### Repositório

Adicionar ao `IssueTriageRepository` métodos com transições condicionais:

```ts
findById(id: string): Promise<IssueTriageRecord | null>;

claimPublication(
  id: string,
  claimId: string,
  now: Date,
  staleBefore: Date,
): Promise<{ count: number }>;

markPublicationPublished(
  id: string,
  claimId: string,
  confirmation: { commentId: string; commentUrl: string },
  publishedAt: Date,
): Promise<{ count: number }>;

markPublicationFailed(
  id: string,
  claimId: string,
  reason: string,
): Promise<{ count: number }>;
```

`IssueTriageRecord` deve ser o tipo não nulo inferido de `PrismaService.issueTriage.findUnique`.

As operações de conclusão devem exigir `status = ANALYZED`, `publicationStatus = PUBLISHING` e o `publicationClaimId` recebido. Assim, uma tentativa antiga não pode sobrescrever a confirmação de outra tentativa.

## Tarefas de implementação

### Task 1: Adicionar o estado persistido da publicação

**Files:**

- Modify: `apps/api/prisma/schema.prisma:10-56`
- Create: `apps/api/prisma/migrations/20261222130000_add_github_publication/migration.sql`
- Modify: `apps/worker/src/services/triage/issue-triage.repository.ts:20-78`
- Test: `apps/worker/src/services/triage/issue-triage.repository.spec.ts`

**Interfaces:**

- Consumes: `TriageStatus.ANALYZED`, `AnalysisResult` e `HumanReviewReason` já existentes.
- Produces: `PublicationStatus`, `publicationStatus = PENDING` após `markAnalyzed` e os quatro métodos de publicação definidos acima.

- [ ] **Step 1: Escrever os testes de persistência que falham.**

  Adicionar testes com estes nomes e verificações:

  - `writes ANALYZED and PENDING publication in one conditional transition`: `markAnalyzed` deve chamar `updateMany` com `status: QUEUED` no filtro e com `status: ANALYZED`, `publicationStatus: PENDING`, análise completa, `publicationAttempts: 0`, `publicationError: null`, `publicationClaimId: null` e `publicationClaimedAt: null` nos dados.
  - `claims a pending publication atomically`: o filtro deve exigir `id`, `status: ANALYZED` e `publicationStatus: PENDING` ou um `PUBLISHING` vencido; os dados devem escrever o claim e incrementar `publicationAttempts`.
  - `persists a GitHub confirmation only for the active claim`: o filtro deve exigir o `publicationClaimId` correto e os dados devem escrever `PUBLISHED`, `githubCommentId`, `githubCommentUrl`, `publicationPublishedAt` e limpar erro/claim.
  - `persists a bounded failure only for the active claim`: o erro deve ser normalizado para uma única linha e no máximo 500 caracteres; a transição deve escrever `FAILED` e limpar o claim.

- [ ] **Step 2: Rodar os testes para confirmar a falha.**

  Run: `pnpm --filter worker exec jest src/services/triage/issue-triage.repository.spec.ts --runInBand`

  Expected: FAIL porque o enum, os campos e os métodos ainda não existem.

- [ ] **Step 3: Alterar o schema e criar a migration.**

  Adicionar `PublicationStatus` e os campos definidos na seção “Estado persistido”. A migration deve criar o enum, adicionar as colunas e executar o backfill dos registros `ANALYZED` com resultado completo para `PENDING`.

- [ ] **Step 4: Implementar as transições condicionais do repositório.**

  `markAnalyzed` deve iniciar a publicação como `PENDING`. `markHumanReview` deve definir `NOT_REQUIRED`. `claimPublication` deve aceitar `PENDING` ou `PUBLISHING` cujo `publicationClaimedAt` seja anterior a `staleBefore`. As operações de sucesso e falha devem usar `updateMany` com o claim ativo.

- [ ] **Step 5: Regenerar o Prisma Client e rodar os testes.**

  Run: `pnpm --filter api db:generate && pnpm --filter worker exec jest src/services/triage/issue-triage.repository.spec.ts --runInBand`

  Expected: todos os testes de persistência PASS.

- [ ] **Step 6: Verificar o schema e a migration.**

  Run: `pnpm --filter api db:validate`

  Expected: `The schema ... is valid`.

- [ ] **Step 7: Commitar a persistência isoladamente.**

  ```bash
  git add apps/api/prisma/schema.prisma apps/api/prisma/migrations apps/worker/src/services/triage/issue-triage.repository.ts apps/worker/src/services/triage/issue-triage.repository.spec.ts
  git commit -m "feat: persist GitHub publication state"
  ```

### Task 2: Criar a renderização determinística do comentário

**Files:**

- Create: `apps/worker/src/services/triage/triage-comment-renderer.ts`
- Test: `apps/worker/src/services/triage/triage-comment-renderer.spec.ts`

**Interfaces:**

- Consumes: `TriageCommentInput` definido acima.
- Produces: `renderTriageComment(input): RenderedTriageComment`.

- [ ] **Step 1: Escrever os testes de formato que falham.**

  Adicionar testes com estes nomes:

  - `renders category, summary, next step, and deterministic marker`: comparar o corpo inteiro com o formato definido e verificar que o marcador contém o `triageId` uma única vez.
  - `renders IMPROVEMENT using the same safe structure`: verificar a categoria `IMPROVEMENT` e o resumo correspondente.
  - `converts multiline values into blockquote lines`: garantir que uma quebra de linha em `summary` ou `nextStep` não cria novo cabeçalho nem modifica o marcador.
  - `rejects an empty triage id, summary, or next step`: esperar erro e não produzir corpo.

- [ ] **Step 2: Rodar os testes para confirmar a falha.**

  Run: `pnpm --filter worker exec jest src/services/triage/triage-comment-renderer.spec.ts --runInBand`

  Expected: FAIL porque o renderizador ainda não existe.

- [ ] **Step 3: Implementar a função pura.**

  Validar os campos, construir `marker` com o prefixo fixo e renderizar `summary` e `nextStep` como blockquotes. Não interpolar `evidence`, `analysisError`, `missingInformation` ou qualquer outro texto não solicitado pelo contrato do comentário.

- [ ] **Step 4: Rodar os testes.**

  Run: `pnpm --filter worker exec jest src/services/triage/triage-comment-renderer.spec.ts --runInBand`

  Expected: todos os testes PASS.

- [ ] **Step 5: Commitar o formato do comentário.**

  ```bash
  git add apps/worker/src/services/triage/triage-comment-renderer.ts apps/worker/src/services/triage/triage-comment-renderer.spec.ts
  git commit -m "feat: render validated triage comments"
  ```

### Task 3: Criar o cliente autenticado de comentários do GitHub

**Files:**

- Create: `apps/worker/src/services/github/github-issue-comments.client.ts`
- Create: `apps/worker/src/services/github/github-issue-comments.client.spec.ts`
- Create: `apps/worker/src/services/github/github.module.ts`
- Modify: `apps/worker/src/env/env.ts:3-10`
- Modify: `apps/worker/.env.example`

**Interfaces:**

- Consumes: `EnvService`, `GithubIssueCommentsClient`, `GithubIssueComment`.
- Produces: `list(repository, issueNumber)` e `create(repository, issueNumber, body)` sem expor token ou resposta bruta do GitHub.

- [ ] **Step 1: Escrever testes HTTP simulados que falham.**

  Mockar `global.fetch` e adicionar:

  - `lists all issue comments with pagination`: duas páginas de 100 e uma página vazia devem virar uma lista única; a URL deve conter `per_page=100` e `page` crescente.
  - `creates a comment with the expected endpoint and body`: verificar `POST /repos/{owner}/{repo}/issues/{issue_number}/comments` e JSON `{ body }`.
  - `sends bearer authentication and pinned GitHub headers`: verificar `Authorization: Bearer test-token`, `Accept: application/vnd.github+json`, `X-GitHub-Api-Version: 2026-03-10` e `Content-Type` no `POST`.
  - `normalizes a successful GitHub comment`: converter `id` para string e retornar `html_url`, `body` e `created_at`.
  - `throws a bounded error for non-2xx responses`: não retornar uma confirmação para 401, 403, 404 ou 500; a mensagem não pode conter o token.
  - `rejects a repository that is not owner/name`: não chamar `fetch` para repositório sem exatamente duas partes não vazias.

- [ ] **Step 2: Rodar os testes para confirmar a falha.**

  Run: `pnpm --filter worker exec jest src/services/github/github-issue-comments.client.spec.ts --runInBand`

  Expected: FAIL porque o cliente e o módulo ainda não existem.

- [ ] **Step 3: Configurar o ambiente do Worker.**

  Adicionar ao `envSchema`:

  ```ts
  GITHUB_TOKEN: z.string().min(1),
  GITHUB_API_URL: z.url().default('https://api.github.com'),
  ```

  Adicionar placeholders sem segredo ao `.env.example`. Não adicionar essas variáveis ao ambiente obrigatório da API.

- [ ] **Step 4: Implementar o cliente HTTP.**

  Usar `fetch` nativo com `AbortSignal.timeout(10_000)`. Separar `owner` e `repo`, codificar os segmentos na URL e consultar `/repos/{owner}/{repo}/issues/{issueNumber}/comments`. Listar com `per_page=100` até uma página menor que 100. Validar as respostas com schemas Zod estritos para os campos usados. Em erro, ler o corpo como texto, compactar espaços, truncar em 500 caracteres e lançar um erro de domínio sem incluir headers de autenticação.

- [ ] **Step 5: Registrar o módulo.**

  O `GithubModule` deve importar `EnvModule`, prover a implementação concreta do cliente e exportar o token/classe consumido pelo serviço de publicação. Não importar `IssueTriageModule` neste módulo, evitando dependência circular.

- [ ] **Step 6: Rodar os testes e o build do Worker.**

  Run: `pnpm --filter worker exec jest src/services/github/github-issue-comments.client.spec.ts --runInBand && pnpm --filter worker build`

  Expected: testes PASS e build PASS.

- [ ] **Step 7: Commitar o cliente do GitHub.**

  ```bash
  git add apps/worker/src/services/github apps/worker/src/env/env.ts apps/worker/.env.example
  git commit -m "feat: add GitHub issue comments client"
  ```

### Task 4: Implementar o serviço de publicação idempotente

**Files:**

- Create: `apps/worker/src/services/triage/triage-publication.service.ts`
- Create: `apps/worker/src/services/triage/triage-publication.service.spec.ts`
- Modify: `apps/worker/src/services/triage/issue-triage.module.ts:1-10`

**Interfaces:**

- Consumes: `IssueTriageRepository`, `GithubIssueCommentsClient`, `renderTriageComment`.
- Produces: `TriagePublicationService.publishIfPending(triageId)` com `PublicationResult`.

- [ ] **Step 1: Escrever os testes de publicação que falham.**

  Mockar o repositório, o cliente GitHub e o relógio quando necessário. Adicionar:

  - `creates and persists a comment for a pending analyzed triage`: reivindicar, renderizar, listar sem marcador, criar, persistir id/URL e retornar `PUBLISHED` com `duplicate: false`.
  - `reuses an existing marked comment after a previous attempt crashed`: listar um comentário com o marcador, não chamar `create`, persistir o comentário encontrado e retornar `PUBLISHED` com `duplicate: true`.
  - `does not create another comment when multiple marked comments already exist`: escolher o primeiro, não chamar `create` e registrar apenas uma confirmação.
  - `returns ALREADY_PUBLISHED without calling GitHub`: não reivindicar nem listar quando a publicação já está publicada.
  - `returns ALREADY_FAILED without retrying automatically`: não chamar o cliente quando o estado está `FAILED`.
  - `returns IN_PROGRESS for an active claim`: não chamar `create` nem sobrescrever o claim de outra tentativa.
  - `reclaims a stale publishing lease`: aceitar um claim vencido, listar os comentários e recuperar o marcador existente.
  - `fails closed when analyzed triage lacks summary or next step`: não chamar o GitHub e persistir `FAILED` com motivo normalizado.
  - `marks a GitHub API failure without persisting publication confirmation`: persistir `FAILED`, `publicationError` e nenhum `githubCommentId`/URL.
  - `does not hide a failure to persist the publication state`: lançar erro quando `markPublicationFailed` falhar, em vez de retornar sucesso falso.

- [ ] **Step 2: Rodar os testes para confirmar a falha.**

  Run: `pnpm --filter worker exec jest src/services/triage/triage-publication.service.spec.ts --runInBand`

  Expected: FAIL porque o serviço ainda não existe.

- [ ] **Step 3: Implementar a leitura e a decisão inicial de estado.**

  Carregar a triagem por id. Retornar `SKIPPED` para `NOT_REQUIRED`, `PUBLISHED`, `FAILED` ou claim `PUBLISHING` ativo. Para `PENDING` ou claim vencido, gerar `crypto.randomUUID()`, calcular `now` e `staleBefore`, e chamar `claimPublication`.

- [ ] **Step 4: Implementar a recuperação pelo marcador.**

  Depois de obter o claim, validar os campos da triagem com `renderTriageComment`, chamar `list`, localizar `comment.body.includes(marker)` e usar o primeiro resultado. Só chamar `create` quando nenhum comentário corresponder.

- [ ] **Step 5: Implementar as transições de sucesso e falha.**

  Para comentário encontrado ou criado, chamar `markPublicationPublished` com id e URL. Se a transição retornar `count = 0`, reler a triagem: aceitar o resultado se ela já estiver `PUBLISHED`; caso contrário, lançar erro. Em erro de renderização, listagem ou criação, chamar `markPublicationFailed` com a mensagem reduzida. A falha do GitHub deve retornar `FAILED`; a falha de persistência deve ser lançada.

- [ ] **Step 6: Registrar o serviço no módulo de triagem.**

  Fazer `IssueTriageModule` importar `GithubModule`, prover `TriagePublicationService` e exportá-lo para `AwsModule`. Confirmar que o módulo do GitHub não importa o módulo de triagem.

- [ ] **Step 7: Rodar os testes.**

  Run: `pnpm --filter worker exec jest src/services/triage/triage-publication.service.spec.ts --runInBand`

  Expected: todos os cenários de publicação PASS.

- [ ] **Step 8: Commitar o publicador idempotente.**

  ```bash
  git add apps/worker/src/services/triage/triage-publication.service.ts apps/worker/src/services/triage/triage-publication.service.spec.ts apps/worker/src/services/triage/issue-triage.module.ts
  git commit -m "feat: publish triage comments idempotently"
  ```

### Task 5: Integrar a publicação ao consumidor SQS

**Files:**

- Modify: `apps/worker/src/services/aws/sqs-consumer.service.ts:31-245`
- Modify: `apps/worker/src/services/aws/sqs-consumer.service.spec.ts`
- Modify: `apps/worker/src/services/aws/aws.module.ts:12-39`, se necessário para refletir a exportação do módulo de triagem/GitHub.

**Interfaces:**

- Consumes: `TriagePublicationService.publishIfPending(triageId)`.
- Produces: uma mensagem `ANALYZED` válida sempre passa pela publicação e uma redelivery publicada não chama novamente o grafo ou o GitHub.

- [ ] **Step 1: Escrever os testes de integração do consumidor que falham.**

  Alterar `buildService` para injetar um mock de `TriagePublicationService` e adicionar:

  - `publishes after persisting a valid analysis`: verificar a ordem lógica `markAnalyzed` e `publishIfPending(triage.id)`.
  - `publishes an ANALYZED redelivery without invoking the graph`: com triagem `ANALYZED`, chamar o publicador, não chamar `triageGraphService.analyze` e não chamar `markAnalyzed`.
  - `does not publish a HUMAN_REVIEW triage`: não chamar o publicador em revisão humana.
  - `does not rerun analysis when publication returns FAILED`: o grafo deve ter sido chamado no máximo uma vez e a mensagem deve não criar nova decisão de IA.
  - `publishes after another consumer won the analysis transition`: quando `markAnalyzed` retorna `count = 0` mas a triagem atual está `ANALYZED`, ainda chamar `publishIfPending`.

- [ ] **Step 2: Rodar os testes para confirmar a falha.**

  Run: `pnpm --filter worker exec jest src/services/aws/sqs-consumer.service.spec.ts --runInBand`

  Expected: FAIL porque o consumidor ainda encerra toda triagem `ANALYZED` antes de consultar o publicador.

- [ ] **Step 3: Injetar o serviço e ajustar as guardas de estado.**

  Adicionar `TriagePublicationService` ao construtor. Manter `HUMAN_REVIEW` como retorno imediato. Para `ANALYZED`, chamar `publishIfPending` e retornar; nunca chamar novamente o grafo. Depois de persistir uma análise válida, chamar `publishIfPending` com o id da triagem.

- [ ] **Step 4: Registrar os resultados no log sem vazar segredo.**

  Logar sucesso com repository, issue number, `publicationStatus` e `githubCommentId` quando disponível. Em `FAILED`, logar o motivo normalizado. Nunca logar `GITHUB_TOKEN` nem o corpo completo da resposta de erro do GitHub.

- [ ] **Step 5: Rodar os testes e o build.**

  Run: `pnpm --filter worker exec jest src/services/aws/sqs-consumer.service.spec.ts --runInBand && pnpm --filter worker build`

  Expected: testes PASS e build PASS.

- [ ] **Step 6: Commitar a integração do consumidor.**

  ```bash
  git add apps/worker/src/services/aws/sqs-consumer.service.ts apps/worker/src/services/aws/sqs-consumer.service.spec.ts apps/worker/src/services/aws/aws.module.ts
  git commit -m "feat: publish analyzed triages from the worker"
  ```

### Task 6: Atualizar documentação e os checkboxes da atividade 2

**Files:**

- Modify: `README.md`
- Modify: `TODO.md:52-61`
- Modify: `apps/worker/.env.example`

**Interfaces:**

- Consumes: o comportamento implementado nas Tasks 1–5.
- Produces: instruções reproduzíveis para configurar o token e evidências de que os oito itens do ponto 2 foram cobertos.

- [ ] **Step 1: Documentar as novas variáveis.**

  Incluir `GITHUB_TOKEN=your-github-token-here` e, se mantido no schema, `GITHUB_API_URL=https://api.github.com` no exemplo do Worker. Explicar que o token precisa permitir ler e criar comentários no repositório de teste e que o valor real não deve ser commitado.

- [ ] **Step 2: Atualizar o fluxo do README.**

  Mostrar `ANALYZED + PENDING → PUBLISHING → PUBLISHED/FAILED`, explicar o marcador de idempotência e deixar explícito que `HUMAN_REVIEW` não publica proposta automática nesta etapa. Corrigir a seção que ainda afirma que os especialistas de bugs e melhorias não existem.

- [ ] **Step 3: Marcar o ponto 2 como concluído somente após os testes.**

  Marcar os itens de serviço, autenticação, formato, estado, confirmação, falha, duplicidade e testes em `TODO.md`. Não marcar ainda endpoint, retry geral, demonstração ou documentação final das atividades posteriores.

- [ ] **Step 4: Verificar documentação e diff.**

  Run: `git diff --check && rg -n "GITHUB_TOKEN|PUBLISHING|PUBLISHED|publicationStatus|issue-triage-assistant" README.md TODO.md apps/worker/.env.example`

  Expected: nenhum erro de whitespace e todos os termos aparecem nos arquivos esperados.

- [ ] **Step 5: Commitar a documentação da publicação.**

  ```bash
  git add README.md TODO.md apps/worker/.env.example
  git commit -m "docs: document GitHub triage publication"
  ```

### Task 7: Verificação final da entrega da atividade 2

**Files:**

- Test: todos os testes do Worker e os arquivos alterados nas Tasks 1–6.

- [ ] **Step 1: Regenerar o Prisma Client.**

  Run: `pnpm --filter api db:generate`

  Expected: geração concluída sem erro.

- [ ] **Step 2: Validar schema e compilar o monorepo.**

  Run: `pnpm --filter api db:validate && pnpm build`

  Expected: schema válido e `api`/`worker` compilados com sucesso.

- [ ] **Step 3: Rodar toda a suíte do Worker.**

  Run: `pnpm --filter worker exec jest --runInBand`

  Expected: todos os testes existentes e novos PASS, incluindo os testes de cliente, renderizador, repositório, publicador e consumidor.

- [ ] **Step 4: Rodar o lint sem autofix.**

  Run: `pnpm --filter worker exec eslint "src/**/*.ts"`

  Expected: nenhum erro. Não usar o script `lint` do pacote como verificação final se ele executar `--fix` sem uma revisão posterior do diff.

- [ ] **Step 5: Fazer a checagem manual simulada.**

  Confirmar estes resultados usando mocks, logs ou uma issue de teste autorizada:

  1. Uma issue `BUG` termina com `ANALYZED`, `PUBLISHED`, `githubCommentId` e `githubCommentUrl`.
  2. Uma issue `IMPROVEMENT` recebe o mesmo formato com categoria `IMPROVEMENT`.
  3. Uma falha 4xx/5xx termina com `FAILED` e `publicationError` preenchido.
  4. O reenvio da mesma mensagem não cria novo comentário.
  5. Um comentário criado antes de uma queda é reconhecido pelo marcador na próxima tentativa.
  6. Uma issue em `HUMAN_REVIEW` não recebe comentário automático.

- [ ] **Step 6: Conferir os checkboxes de `TODO.md`.**

  Só concluir a atividade quando todos os itens de `TODO.md:54-61` forem verificáveis por código ou teste. Registrar na seção de observações que retry agendado, endpoint, demonstração real e documentação final continuam pendentes.

- [ ] **Step 7: Commitar somente depois da verificação final.**

  Adicionar explicitamente os arquivos alterados nas Tasks 1–6 e criar um commit final:

  ```bash
  git add <arquivos-alterados-das-tasks-1-a-6>
  git commit -m "test: verify GitHub triage publication"
  ```

## Critérios de aceite

- O Worker inicia com `GITHUB_TOKEN` ausente apenas se a validação de ambiente falhar explicitamente; nenhum segredo é usado como fallback.
- Uma análise válida cria no máximo um comentário com o marcador da triagem.
- Uma redelivery de SQS para uma triagem `PUBLISHED` não chama a IA, não chama o `POST` do GitHub e não altera o comentário.
- Uma triagem `PENDING` pode ser reivindicada por somente um consumidor ativo.
- Uma lease `PUBLISHING` abandonada pode ser recuperada; se o comentário já existir, a recuperação apenas persiste sua confirmação.
- O identificador e a URL retornados pelo GitHub são persistidos somente depois de a resposta passar pelo schema do cliente.
- Falhas de autenticação, permissão, repositório inexistente, timeout ou resposta inválida deixam `publicationStatus = FAILED` e um motivo legível, sem fingir que houve publicação.
- O comentário contém apenas categoria, resumo, próximo passo e marcador; não afirma causa, arquivo, dependência ou diagnóstico além do que já foi validado na análise.
- `pnpm build`, `pnpm --filter api db:validate`, a suíte do Worker e o lint sem autofix passam.
- Os itens 2.1 a 2.8 de `TODO.md` ficam marcados como concluídos, enquanto as atividades 3 a 6 permanecem inalteradas.

## Referências externas usadas na implementação

- [GitHub REST API — issue comments](https://docs.github.com/en/rest/issues/comments): endpoints de listar e criar comentários.
- [GitHub REST API — autenticação](https://docs.github.com/en/rest/authentication/authenticating-to-the-rest-api): header `Authorization: Bearer`.
- [GitHub REST API — versões](https://docs.github.com/en/rest/about-the-rest-api/api-versions): header `X-GitHub-Api-Version`.
