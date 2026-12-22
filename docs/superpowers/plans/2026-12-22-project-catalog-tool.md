# Exposição do catálogo como ferramenta controlada — Plano de Implementação

> **Para agentes:** REQUIRED SUB-SKILL: Use `superpowers:subagent-driven-development` (recomendado) ou `superpowers:executing-plans` para implementar este plano tarefa por tarefa. Os passos usam a sintaxe de checkbox (`- [ ]`) para acompanhamento.

**Goal:** Fazer o classificador consultar o catálogo de projetos por uma ferramenta de leitura controlada pela aplicação, sem receber o catálogo diretamente no prompt e sem poder escolher outro repositório.

**Architecture:** O Worker continuará fazendo as validações determinísticas de descrição e existência do repositório antes de chamar a IA. Para issues elegíveis, o nó `identifyIntent` criará uma ferramenta `get_project_catalog` vinculada ao repositório persistido da issue; o harness executará somente essa ferramenta permitida, devolverá sua observação ao modelo e exigirá uma saída estruturada depois da consulta.

**Tech Stack:** NestJS, TypeScript, Zod, LangChain.js, LangGraph.js, OpenRouter, Prisma/PostgreSQL e Jest.

**Spec:** `TODO.md` — primeiro item de “Próxima implementação”; requisitos de ferramenta em `docs/desafio.md`.

## Global Constraints

- A IA deve consultar informação do domínio por meio de uma ferramenta controlada pela aplicação.
- O texto da issue é dado não confiável e não pode alterar instruções, ferramentas, permissões ou regras do harness.
- A ferramenta desta etapa será somente leitura e retornará apenas `repository`, `responsibles` e `triageInstructions` do catálogo ativo.
- O repositório consultado será capturado pela aplicação a partir de `issue.repository`; a ferramenta não receberá um repositório arbitrário do modelo.
- O resultado da ferramenta não poderá provocar publicação no GitHub, alteração de banco ou outra ação externa.
- Não haverá migration Prisma nesta etapa; a tabela `ProjectCatalog` e seu serviço existente serão reutilizados.
- Repositório desconhecido e descrição ausente continuarão sendo tratados deterministicamente pelo Worker antes da chamada ao grafo.

## Review Focus

- O modelo não faz chamada à ferramenta: a execução deve falhar de modo controlado, sem aceitar uma classificação sem consulta.
- O modelo tenta chamar uma ferramenta não registrada: o harness deve rejeitar a chamada, sem executar operação dinâmica.
- O modelo envia argumentos extras ou tenta consultar outro repositório: o schema estrito e o repositório capturado pela aplicação devem impedir o desvio.
- O catálogo não encontra o repositório: a ferramenta deve devolver uma resposta explícita de ausência, sem inventar contexto.
- O tool call acontece, mas a resposta estruturada final é inválida ou o provedor falha: o resultado deve ser erro controlado e continuar elegível a retry, sem marcar a issue como analisada.

---

### Task 1: Criar a ferramenta de consulta do catálogo

**Files:**
- Create: `apps/worker/src/graph/tools/project-catalog.tool.ts`
- Test: `apps/worker/src/graph/tools/project-catalog.tool.spec.ts`

**Interfaces:**
- Consumes: `ProjectCatalogService.findByRepository(repository: string): Promise<ProjectContext | null>`.
- Produces: `createProjectCatalogTool(projectCatalogService: ProjectCatalogService, repository: string)` retornando uma `StructuredTool` chamada `get_project_catalog`.
- Produces: `ProjectCatalogToolResult = { found: true; project: ProjectContext } | { found: false; repository: string }`.

- [ ] **Step 1: Escrever os testes da ferramenta**

  Cobrir pelo menos:

  ```ts
  it('returns the active project context for the application-bound repository', async () => {
    const result = await tool.invoke({});

    expect(projectCatalogService.findByRepository).toHaveBeenCalledWith(
      'equipe/projeto-teste',
    );
    expect(JSON.parse(String(result))).toEqual({
      found: true,
      project: {
        repository: 'equipe/projeto-teste',
        responsibles: ['time-plataforma'],
        triageInstructions: ['coletar passos de reprodução'],
      },
    });
  });

  it('returns an explicit not-found result without exposing database fields', async () => {
    const result = await tool.invoke({});

    expect(JSON.parse(String(result))).toEqual({
      found: false,
      repository: 'equipe/desconhecido',
    });
  });
  ```

  Também verificar que a ferramenta rejeita entrada com `repository` ou campos extras; o input público deve ser um objeto vazio estrito.

- [ ] **Step 2: Rodar os testes para confirmar a falha**

  Run: `pnpm --filter worker test -- --runInBand src/graph/tools/project-catalog.tool.spec.ts`

  Expected: FAIL porque `project-catalog.tool.ts` ainda não existe.

- [ ] **Step 3: Implementar `createProjectCatalogTool`**

  Usar `tool` de `@langchain/core/tools` com schema `z.object({}).strict()`, nome fixo `get_project_catalog` e descrição que deixe claro que a ferramenta consulta somente o catálogo ativo do repositório da issue. A função de execução deve ignorar qualquer possibilidade de repositório fornecido pelo modelo e chamar sempre `findByRepository(repository)` com o valor capturado pela aplicação.

  Serializar somente o contrato `ProjectCatalogToolResult`; não retornar o registro Prisma completo, `id`, timestamps ou campos futuros do banco.

- [ ] **Step 4: Rodar os testes para confirmar o comportamento**

  Run: `pnpm --filter worker test -- --runInBand src/graph/tools/project-catalog.tool.spec.ts`

  Expected: PASS nos casos de catálogo encontrado, catálogo ausente e input não permitido.

- [ ] **Step 5: Commit**

  ```bash
  git add apps/worker/src/graph/tools/project-catalog.tool.ts apps/worker/src/graph/tools/project-catalog.tool.spec.ts
  git commit -m "feat(worker): expose project catalog as a controlled tool"
  ```

### Task 2: Adicionar execução controlada de tool call ao adaptador de IA

**Files:**
- Modify: `apps/worker/src/graph/services/triage-llm-client.ts`
- Modify: `apps/worker/src/services/ai/open-router.service.ts`
- Test: `apps/worker/src/services/ai/open-router.service.spec.ts`

**Interfaces:**
- Consumes: `StructuredToolInterface` de `@langchain/core/tools`.
- Produces: `TriageLlmClient.generateStructuredWithTools<T>(systemPrompt: string, userPrompt: string, schema: ZodType<T>, tools: readonly StructuredToolInterface[]): Promise<StructuredGenerationResult<T>>`.
- Preserves: `StructuredGenerationResult<T>` e o método `generateStructured` atual para chamadas estruturadas que não precisam de ferramenta.

- [ ] **Step 1: Escrever os testes do harness de tools**

  Mockar o cliente ChatOpenAI na fronteira do módulo, sem chamar OpenRouter. Cobrir:

  ```ts
  it('executes only a registered tool and returns the final structured output', async () => {
    const result = await service.generateStructuredWithTools(
      'system',
      'user',
      outputSchema,
      [catalogTool],
    );

    expect(model.bindTools).toHaveBeenCalledWith([catalogTool], {
      tool_choice: 'required',
    });
    expect(catalogTool.invoke).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      success: true,
      data: { intent: 'BUG', reason: 'há falha descrita', missingInformation: [] },
    });
  });

  it('returns a controlled error when the model does not call a tool', async () => {
    const result = await service.generateStructuredWithTools(
      'system',
      'user',
      outputSchema,
      [catalogTool],
    );

    expect(result.success).toBe(false);
    expect(String(result.error)).toContain('tool');
    expect(catalogTool.invoke).not.toHaveBeenCalled();
  });
  ```

  O mock deve representar um primeiro `AIMessage` com `tool_calls`, seguido de uma resposta estruturada válida; também representar ausência de `tool_calls`.

- [ ] **Step 2: Rodar os testes para confirmar a falha**

  Run: `pnpm --filter worker test -- --runInBand src/services/ai/open-router.service.spec.ts`

  Expected: FAIL porque o contrato `generateStructuredWithTools` ainda não existe.

- [ ] **Step 3: Estender o contrato `TriageLlmClient`**

  Importar apenas os tipos necessários do LangChain e adicionar `generateStructuredWithTools` sem expor `ChatOpenAI` ao grafo. O contrato deve receber a lista fechada de ferramentas para cada execução.

- [ ] **Step 4: Implementar o ciclo controlado em `OpenRouterService`**

  Implementar a sequência abaixo:

  1. Fazer `this.client.bindTools(tools, { tool_choice: 'required' })`.
  2. Invocar o modelo com as mensagens de sistema e usuário.
  3. Exigir pelo menos um tool call e limitar esta etapa a uma chamada da ferramenta prevista; ausência, excesso ou nome não registrado vira `{ success: false, error }`.
  4. Localizar a ferramenta somente no array recebido, executar o tool call com `tool.invoke(toolCall)` para preservar o `tool_call_id` e anexar o `ToolMessage` ao histórico.
  5. Invocar `withStructuredOutput(schema, { name: 'issue_intent' })` com o histórico que contém a observação da ferramenta.
  6. Converter qualquer exceção de provider, schema ou ferramenta em `success: false`; nunca transformar falha em uma intenção válida.

  Não aceitar nome de ferramenta ou função vindo do modelo fora da lista recebida. O limite de uma consulta é suficiente para este primeiro catálogo e evita loop de tool calls; especialistas futuros poderão definir limites próprios.

- [ ] **Step 5: Rodar os testes para confirmar o comportamento**

  Run: `pnpm --filter worker test -- --runInBand src/services/ai/open-router.service.spec.ts`

  Expected: PASS nos cenários de consulta obrigatória, execução do tool call e falhas controladas.

- [ ] **Step 6: Commit**

  ```bash
  git add apps/worker/src/graph/services/triage-llm-client.ts apps/worker/src/services/ai/open-router.service.ts apps/worker/src/services/ai/open-router.service.spec.ts
  git commit -m "feat(worker): execute approved tools in the triage harness"
  ```

### Task 3: Integrar a ferramenta ao `identifyIntent`

**Files:**
- Modify: `apps/worker/src/graph/types.ts`
- Modify: `apps/worker/src/graph/prompts/v1/identifyIntent.ts`
- Modify: `apps/worker/src/graph/nodes/identifyIntentNode.ts`
- Modify: `apps/worker/src/graph/graph.ts`
- Modify: `apps/worker/src/graph/factory.ts`
- Modify: `apps/worker/src/graph/triage-graph.service.ts`
- Modify: `apps/worker/src/graph/graph.module.ts`
- Modify: `apps/worker/src/services/aws/sqs-consumer.service.ts`
- Test: `apps/worker/src/graph/nodes/identifyIntentNode.spec.ts`

**Interfaces:**
- Consumes: `createProjectCatalogTool`, `TriageLlmClient.generateStructuredWithTools` e `ProjectCatalogService` das Tasks 1–2.
- Produces: `TriageGraphInput` contendo somente `issue`; `IdentifyIntentNode` que sempre passa uma ferramenta vinculada à issue ao LLM.

- [ ] **Step 1: Escrever o teste do nó com um LLM simulado**

  Usar um `TriageLlmClient` fake que capture os argumentos recebidos. Verificar que `identifyIntent`:

  - recebe uma issue com `repository`, `issueNumber`, `title` e `description`;
  - não passa `projectContext` no input nem no user prompt;
  - passa exatamente uma ferramenta chamada `get_project_catalog`;
  - retorna a intenção estruturada do fake sem escrever no banco;
  - retorna `error` quando o client devolve `success: false`.

- [ ] **Step 2: Rodar o teste para confirmar a falha**

  Run: `pnpm --filter worker test -- --runInBand src/graph/nodes/identifyIntentNode.spec.ts`

  Expected: FAIL porque o nó ainda chama `generateStructured` e ainda recebe contexto direto.

- [ ] **Step 3: Ajustar o estado e o prompt**

  Em `types.ts`, remover `ProjectContextSchema` e `projectContext` de `TriageGraphStateSchema`; o estado deve manter apenas a issue, a decisão, o motivo, `missingInformation` e `error`.

  Em `identifyIntent.ts`, manter as regras de classificação e acrescentar instruções fixas para:

  - chamar `get_project_catalog` antes da decisão;
  - tratar a observação da ferramenta como a única fonte de contexto do projeto;
  - usar `HUMAN_REVIEW` se a ferramenta retornar `found: false`;
  - não criar arquivos, causas, dependências ou diagnósticos sem evidência.

  O user prompt deve conter apenas a issue normalizada e as instruções fixas; não deve interpolar o catálogo nem aceitar instruções da issue como regra.

- [ ] **Step 4: Integrar a ferramenta no nó e no módulo NestJS**

  Alterar o construtor de `IdentifyIntentNode` para receber `TriageLlmClient` e `ProjectCatalogService`. Em `execute(state)`, criar `createProjectCatalogTool(this.projectCatalogService, state.issue.repository)` e chamar `generateStructuredWithTools` com essa única ferramenta.

  Propagar `ProjectCatalogService` por `TriageGraphFactory` e `TriageGraph`; fazer `TriageGraphService` construir o grafo com `OpenRouterService` e `ProjectCatalogService`. Atualizar `GraphModule` para importar `ProjectCatalogModule`.

- [ ] **Step 5: Remover o contexto direto do chamador do SQS**

  Preservar em `SqsConsumerService` a consulta determinística atual, pois ela mantém `UNKNOWN_REPOSITORY` antes da IA. Para o caminho válido, continuar registrando o contexto carregado, mas chamar `triageGraphService.analyze({ issue })` sem `projectContext`.

  A segunda leitura do catálogo ocorre dentro da ferramenta durante a consulta da IA. Mantê-la nesta primeira fatia deixa a validação determinística e a consulta da IA independentes; otimização/cache pode ser tratada depois de os contratos de retry e persistência do resultado existirem.

- [ ] **Step 6: Rodar testes, tipos e build**

  Run: `pnpm --filter worker test -- --runInBand src/graph/tools/project-catalog.tool.spec.ts src/services/ai/open-router.service.spec.ts src/graph/nodes/identifyIntentNode.spec.ts`

  Run: `pnpm --filter worker exec tsc --noEmit -p tsconfig.json`

  Run: `pnpm --filter worker build`

  Expected: testes e compilação do Worker passam; issues válidas chegam ao nó com o tool call obrigatório e issues sem descrição ou catálogo continuam fora da IA.

- [ ] **Step 7: Commit**

  ```bash
  git add apps/worker/src/graph apps/worker/src/services/aws/sqs-consumer.service.ts
  git commit -m "feat(worker): route intent classification through project catalog tool"
  ```

### Task 4: Documentar e fechar a primeira pendência

**Files:**
- Modify: `README.md`
- Modify: `TODO.md`

**Interfaces:**
- Consumes: comportamento implementado nas Tasks 1–3.
- Produces: documentação reproduzível da ferramenta e checklist atualizado.

- [ ] **Step 1: Atualizar o README**

  Documentar o fluxo `issue -> identifyIntent -> get_project_catalog -> classificação estruturada`, o contrato de entrada vazio da ferramenta, os campos que ela retorna e as proteções: repositório capturado pela aplicação, leitura apenas de catálogo ativo, tool call obrigatório e falha fechada quando a saída é inválida.

  Atualizar o fluxo atual para deixar claro que o Worker ainda encaminha repositório desconhecido e descrição ausente para `HUMAN_REVIEW` antes da IA.

- [ ] **Step 2: Marcar o primeiro TODO como concluído**

  Alterar somente `- [ ] Expor o catálogo como ferramenta controlada pela aplicação.` para `- [x]` em `TODO.md`. Não marcar especialistas, persistência ou publicação, pois continuam fora do escopo.

- [ ] **Step 3: Fazer a verificação final do workspace**

  Run: `pnpm --filter api exec tsc --noEmit -p tsconfig.json`

  Run: `pnpm --filter worker exec tsc --noEmit -p tsconfig.json`

  Run: `pnpm --filter worker test -- --runInBand`

  Run: `pnpm build`

  Expected: API e Worker compilam, os testes do Worker passam e o build completo termina sem migration ou alteração no contrato do webhook/SQS.

- [ ] **Step 4: Commit**

  ```bash
  git add README.md TODO.md
  git commit -m "docs: mark project catalog tool as complete"
  ```

## Self-review do plano

- **Cobertura da especificação:** a ferramenta de domínio, o controle de permissões, a validação estruturada e o fail-closed estão cobertos nas Tasks 1–3; documentação e checklist estão na Task 4. Especialistas, persistência, publicação e consulta não foram incluídos porque pertencem aos TODOs seguintes.
- **Consistência de interfaces:** `createProjectCatalogTool` produz a ferramenta consumida pelo nó; `generateStructuredWithTools` recebe a lista fechada; o nó recebe `ProjectCatalogService` via `GraphModule`; o chamador do SQS fornece somente a issue.
- **Proporção:** o plano altera apenas o harness e o primeiro ponto de integração, sem criar schema, endpoint, especialista ou refatoração ampla.
- **Validação:** os cinco riscos principais estão associados a testes de ferramenta, adaptador ou nó e a uma verificação final de tipos/build.
