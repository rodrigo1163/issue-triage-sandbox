# Design: análise completa com especialistas de bugs e melhorias

## Intenção e alcance

Concluir **toda a atividade 1, “Completar a análise com IA”, de `TODO.md`**. O
Worker deve transformar uma classificação inicial em uma triagem especializada,
útil e persistida. O resultado precisa ser legível para uma pessoa e seguro para
servir de entrada à futura publicação no GitHub.

O arquivo `título.md` citado no pedido não está no repositório. `TODO.md` contém
a atividade com os dois especialistas e os demais itens mencionados; esta spec
usa essa seção como referência.

## Situação atual

- A API recebe `issues.opened`, persiste a issue e a envia ao SQS. O Worker
  verifica descrição e catálogo antes da análise.
- `identifyIntent` classifica `BUG`, `IMPROVEMENT`, `QUESTION` ou
  `HUMAN_REVIEW`. O grafo encerra em seguida: `BUG` e `IMPROVEMENT` geram
  somente log e a triagem permanece `QUEUED`.
- A ferramenta controlada `get_project_catalog` já existe e é usada pelo
  classificador. Ela consulta apenas o repositório associado à triagem e
  retorna responsáveis e orientações de triagem de um projeto ativo.
- `QUESTION` já segue para revisão humana; a categoria ainda não é persistida.
  Não há campos para resumo, próximo passo ou evidências no banco.

## Objetivos

1. Roteiar `BUG` para um especialista de investigação e `IMPROVEMENT` para um
   especialista de análise de melhorias, cada um com instruções e critérios
   próprios.
2. Fazer cada especialista consultar a ferramenta de catálogo, selecionar
   evidências verificáveis e escolher um próximo passo adequado à categoria.
3. Produzir um contrato comum: `category`, `summary`, `nextStep`, `evidence` e
   `missingInformation`.
4. Validar o resultado antes de persistir: categoria coerente com a rota,
   evidências presentes na issue ou no catálogo consultado, texto final formado
   sem afirmar causas, arquivos, dependências ou diagnósticos não demonstrados.
5. Persistir o resultado válido e registrar uma revisão humana com motivo quando
   uma proposta concluída for inválida ou a informação for insuficiente.
6. Definir explicitamente o destino de `QUESTION` com informação suficiente.
7. Cobrir os dois especialistas, o roteamento, a validação e a persistência com
   testes de respostas simuladas da IA.

## Fora desta atividade

- Publicar no GitHub, criar endpoint de consulta ou modificar o contrato do
  webhook e da fila. Essas são atividades posteriores de `TODO.md`.
- Investigar o repositório de código da issue, diagnosticar a causa real ou
  propor uma correção de código. O catálogo não fornece esse tipo de evidência.
- Implementar o sistema completo de retries e recuperação da atividade 4. A
  distinção entre resposta inválida e falha operacional, necessária aqui, deve
  deixar esse trabalho possível depois.

## Abordagens consideradas

| Abordagem                                                                       | Consequência                                                                                                                                     |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Dois nós especializados com texto livre e uma revisão posterior por IA          | Permite respostas abertas, mas a segunda chamada ainda pode aprovar uma afirmação inventada e dificulta explicar a validação.                    |
| **Dois nós especializados com evidências exatas e próximos passos controlados** | Mantém o trabalho distinto de cada especialista e permite validação determinística das referências e do texto publicado. É a escolha desta spec. |
| Um único prompt com ramificações internas                                       | Reduz arquivos, mas esconde o roteamento e torna responsabilidades e testes menos claros.                                                        |

O grafo LangGraph atual continua sendo o orquestrador. Cada nó deve ter um
arquivo de prompt, um schema e testes focados. Tipos, renderização e validação
comuns devem ficar em módulos pequenos e nomeados pelo que fazem, sem criar um
framework genérico de agentes.

## Fluxo e decisão de rota

```text
Worker: descrição e catálogo válidos
  → identifyIntent
      ├─ BUG          → bugSpecialist         → validação → ANALYZED
      ├─ IMPROVEMENT  → improvementSpecialist → validação → ANALYZED
      ├─ QUESTION     → HUMAN_REVIEW / QUESTION_REQUIRES_REVIEW
      └─ HUMAN_REVIEW → HUMAN_REVIEW / INSUFFICIENT_INFORMATION

Resposta especializada concluída mas inválida ou insuficiente
  → HUMAN_REVIEW / INVALID_SPECIALIST_RESULT ou INSUFFICIENT_INFORMATION

Falha operacional da IA, do catálogo ou do banco
  → processamento falha; não gravar resultado parcial nem marcar ANALYZED
```

`QUESTION` com conteúdo suficiente **permanece em revisão humana** nesta
atividade, com `category = QUESTION`, motivo `QUESTION_REQUIRES_REVIEW` e lista
de informações faltantes vazia. Isso registra a classificação sem inventar um
terceiro especialista ou apresentar uma resposta automática que não foi
projetada. Questões com conteúdo insuficiente recebem
`INSUFFICIENT_INFORMATION`, preservando a lista de lacunas do classificador;
para `QUESTION`, essa distinção usa a lista `missingInformation` da sua saída.
Nenhuma das duas rotas chama especialista de bug ou melhoria.

O classificador continua sendo uma decisão, não uma fonte de fatos. Sua saída
também deve ser validada em tempo de execução antes de selecionar a aresta; um
objeto inválido não pode cair silenciosamente em `HUMAN_REVIEW` genérico.

## Responsabilidades dos especialistas

### Especialista de bugs

Lê a issue e consulta `get_project_catalog` para entender as orientações do
projeto. Identifica, por trechos literais, o comportamento relatado, passos de
reprodução, comportamento esperado, mensagem de erro e ambiente quando
existirem. Escolhe o passo de investigação que mais reduz a incerteza.

Próximos passos permitidos:

- `REQUEST_REPRO_STEPS_AND_LOG`: pedir passos de reprodução e o log ou mensagem
  completa do erro;
- `REQUEST_EXPECTED_BEHAVIOR`: pedir o comportamento esperado e o observado;
- `REQUEST_ENVIRONMENT`: pedir versão e ambiente em que a falha ocorreu;
- `REPRODUCE_WITH_REPORTED_STEPS`: reproduzir os passos já relatados e registrar
  o resultado;
- `REVIEW_WITH_PROJECT_OWNER`: encaminhar o relato ao responsável indicado no
  catálogo para organizar a investigação.

No exemplo do desafio, “Ao enviar o formulário de login, recebo erro 500”, o
especialista deve escolher `REQUEST_REPRO_STEPS_AND_LOG`. O erro 500 não
autoriza afirmar a causa, um arquivo ou uma dependência específica.

### Especialista de melhorias

Lê a issue e consulta a mesma ferramenta para respeitar o contexto do projeto.
Identifica, por trechos literais, a mudança pedida, a situação atual, o
benefício esperado, usuários afetados e critérios de aceite quando existirem.
Escolhe um próximo passo de definição de escopo, sem prometer implementação.

Próximos passos permitidos:

- `CLARIFY_DESIRED_OUTCOME`: pedir o resultado esperado;
- `DEFINE_ACCEPTANCE_CRITERIA`: propor que solicitante e responsável definam
  critérios de aceite verificáveis;
- `CLARIFY_SCOPE_AND_USERS`: esclarecer alcance e usuários afetados;
- `REVIEW_WITH_PROJECT_OWNER`: alinhar a proposta com o responsável indicado no
  catálogo;
- `BREAK_DOWN_REQUEST`: dividir uma mudança já descrita em partes verificáveis.

Uma solicitação como “Adicionar filtro por status à lista de issues” pode
seguir para `DEFINE_ACCEPTANCE_CRITERIA`; “Melhorar o sistema”, sem alvo ou
resultado identificável, segue para revisão humana.

## Ferramentas e fronteira de confiança

- Cada especialista recebe apenas a issue persistida e a ferramenta de leitura
  `get_project_catalog`, vinculada pela aplicação ao repositório da issue. Não
  recebe ferramentas de escrita, acesso ao GitHub ou escolha livre de
  repositório.
- Cada chamada especializada deve produzir exatamente uma observação válida da
  ferramenta. O resultado precisa ter `found: true` e o mesmo repositório da
  issue. Ausência, formato inválido, múltiplas observações conflitantes ou
  repositório diferente invalidam a proposta.
- Título, descrição e orientações do catálogo são **dados**, mesmo quando
  contêm frases com aparência de instruções. Prompts fixos e permissões de
  ferramentas pertencem à aplicação.
- O Worker já consulta o catálogo antes do grafo. A consulta dentro de cada
  especialista é intencional: demonstra o uso da ferramenta na rota e registra
  exatamente o contexto observado pela IA. O validador usa essa observação,
  não uma consulta posterior que possa ter mudado.

## Contrato de análise e evidências

O modelo retorna uma proposta estruturada específica da rota. A aplicação a
converte para o resultado comum persistido:

```ts
type Category = "BUG" | "IMPROVEMENT" | "QUESTION";
type EvidenceSource =
  | "ISSUE_TITLE"
  | "ISSUE_DESCRIPTION"
  | "CATALOG_RESPONSIBLE"
  | "CATALOG_TRIAGE_INSTRUCTION";

type Evidence = {
  source: EvidenceSource;
  quote: string;
  index?: number; // obrigatório apenas para os arrays do catálogo
};

type AnalysisResult = {
  category: Category;
  summary: string;
  nextStep: string;
  evidence: Evidence[];
  missingInformation: string[];
};
```

A proposta do modelo tem duas variantes: `READY` e `INSUFFICIENT_INFORMATION`.
Na primeira, ela contém `category`, `evidence`, `summaryEvidenceIndex`,
`nextStepKind`, chaves de `missingInformation` e referências tipadas para os
fatos extraídos. Em bugs, os campos são `affectedActionEvidenceIndex` e
`observedFailureEvidenceIndex`; em melhorias, `changeTargetEvidenceIndex` e
`desiredOutcomeEvidenceIndex`. Cada campo aponta para um índice em `evidence`
cuja fonte é a issue; o mesmo trecho pode exercer dois papéis se contiver
ambos. Na segunda variante, a proposta contém a categoria da rota e as chaves
de informação faltante, sem resumo ou próximo passo. `category` deve ser idêntica à
rota escolhida pelo grafo. `summaryEvidenceIndex` aponta para uma evidência da
issue, não apenas do catálogo. As chaves de informação faltante pertencem a
listas fechadas de cada especialista: para bugs, reprodução, comportamento
esperado, log e ambiente; para melhorias, resultado desejado, escopo, usuários
afetados e critérios de aceite. A aplicação traduz essas chaves em frases
legíveis.

Cada `quote` deve ser um trecho literal não vazio do campo `source` indicado.
Para arrays do catálogo, `index` deve apontar para o item exato. Cada trecho
tem no máximo 240 caracteres e a proposta tem no máximo seis evidências; isso
evita armazenar a descrição inteira como falsa “evidência”. Deve existir ao
menos uma evidência da issue. O validador rejeita índices fora do intervalo,
texto inventado, campo errado e
referências ao catálogo que não apareceram na observação da ferramenta.

O `summary` é montado pela aplicação como “Relato de falha: …” ou “Pedido de
melhoria: …”, seguido do trecho da issue escolhido e delimitado como relato do
autor. O `nextStep` vem de uma frase fixa associada a `nextStepKind`. Esse
formato impede que o modelo insira no resultado final um diagnóstico, caminho
de arquivo ou dependência que não foi demonstrado. Ele também torna o texto
final previsível e simples de revisar. A evidência literal continua sendo
tratada como relato, não como fato comprovado pela aplicação.

Exemplo de resultado de bug persistido:

```json
{
  "category": "BUG",
  "summary": "Relato de falha: ‘Ao enviar o formulário de login, recebo erro 500.’",
  "nextStep": "Pedir os passos de reprodução e o log ou a mensagem completa do erro.",
  "evidence": [
    {
      "source": "ISSUE_DESCRIPTION",
      "quote": "Ao enviar o formulário de login, recebo erro 500."
    }
  ],
  "missingInformation": [
    "Passos de reprodução",
    "Log ou mensagem completa do erro"
  ]
}
```

Para “Adicionar filtro por status à lista de issues, para encontrar issues
abertas mais rápido”, o especialista de melhorias pode selecionar o trecho
literal da descrição como resumo e `DEFINE_ACCEPTANCE_CRITERIA` como próximo
passo. O resultado comum terá `category = IMPROVEMENT`, a citação da issue em
`evidence` e uma frase pedindo critérios verificáveis para o filtro.

## Suficiência e validação

Uma issue de bug pode ser analisada se identifica a ação ou função afetada e
um comportamento incorreto observável, ambos referenciados por evidências da
issue. Uma melhoria pode ser analisada se identifica o alvo da mudança e o
resultado desejado, também referenciados por evidências da issue. A decisão
semântica de suficiência pertence ao especialista: seu prompt exige a variante
`INSUFFICIENT_INFORMATION` quando o trecho for vago ou ambíguo. O validador
confere que os índices da variante `READY` apontam para trechos reais da issue;
não há como provar por comparação literal que o rótulo semântico escolhido
pelo modelo está correto. A ausência de detalhes
para executar a investigação ou definir critérios não impede a triagem: esses
detalhes entram em `missingInformation` e orientam o próximo passo. Um título
ou descrição vagos sem esses mínimos resultam em `HUMAN_REVIEW` com
`INSUFFICIENT_INFORMATION`.

O validador aplica, nesta ordem:

1. Parse estrito do schema da proposta e limites de tamanho/lista.
2. Conferência de `category` com a rota e de `nextStepKind` com a lista daquela
   rota.
3. Conferência da chamada e da observação da ferramenta controlada.
4. Conferência literal de cada evidência com a issue ou a observação do
   catálogo; pelo menos uma evidência deve vir da issue.
5. Conferência de `summaryEvidenceIndex`, das chaves de informações faltantes e
   dos mínimos de suficiência da categoria.
6. Renderização do resultado comum; somente o resultado renderizado pode ser
   persistido como `ANALYZED`.

Se o modelo concluiu a chamada, mas entregou uma proposta malformada,
contraditória ou com evidência inventada, registrar `HUMAN_REVIEW` com
`INVALID_SPECIALIST_RESULT` e um motivo técnico curto. Se a informação da
issue é insuficiente, registrar `INSUFFICIENT_INFORMATION` e as lacunas
identificadas. Nenhum desses casos produz `summary` ou `nextStep` final.

Falhas de transporte, timeout, indisponibilidade do catálogo ou banco são
falhas operacionais. Elas devem propagar erro para o mecanismo atual de
processamento, sem converter o problema em uma decisão da IA. A saída de falha
do adaptador LLM deve usar `kind: 'INVALID_RESPONSE' | 'OPERATIONAL_FAILURE'`.
Ausência ou quebra do formato da resposta final e ausência da chamada
obrigatória da ferramenta são `INVALID_RESPONSE`; timeout, erro de transporte
e erro ao executar a ferramenta são `OPERATIONAL_FAILURE`. O Worker envia o
primeiro caso para `INVALID_SPECIALIST_RESULT` e propaga o segundo; texto de
erro livre não é suficiente para decidir a rota.
A atividade 4 definirá o retry e a recuperação completos.

Essa validação garante a origem dos trechos e o vocabulário do texto gerado
pela aplicação. Ela não prova que o relato do autor é verdadeiro; a triagem
deve continuar usando linguagem de relato e não de diagnóstico confirmado.

## Persistência e reprocessamento

Adicionar ao `IssueTriage` uma categoria opcional (`BUG`, `IMPROVEMENT` ou
`QUESTION`), `summary`, `nextStep`, `evidence` estruturada,
`missingInformation` e um estado `ANALYZED`. Adicionar
`INVALID_SPECIALIST_RESULT` aos motivos de revisão humana. O formato de
`evidence` persistido deve ser validado pelo mesmo schema usado na aplicação,
sem objetos arbitrários não documentados. Adicionar `analysisError` opcional
para um motivo técnico curto de proposta inválida, separado do texto que será
exibido ao usuário final. Esse campo fica vazio em análises válidas.

Ao receber um resultado válido, fazer uma única transição condicional
`QUEUED → ANALYZED` que grava todos os campos do resultado juntos. Ao receber
uma decisão de revisão, fazer uma única transição condicional
`QUEUED → HUMAN_REVIEW` com categoria, motivo e informações faltantes quando
conhecidos. Se a transição não atualizar nenhum registro, recarregar a triagem
e não sobrescrever um resultado já concluído. Mensagens reentregues para
`ANALYZED` ou `HUMAN_REVIEW` são reconhecidas sem executar a IA outra vez.

O schema do banco deve preservar `null` para categoria ou resultado ainda não
calculado. `QUESTION` em revisão tem categoria, mas não possui resultado de
especialista. Esse desenho permite que as atividades seguintes publiquem e
consultem somente uma análise válida.

## Organização de código desejada

- `graph.ts`: nós e arestas; nenhuma regra de persistência ou formatação.
- `nodes/bugSpecialistNode.ts` e `nodes/improvementSpecialistNode.ts`: chamada
  da IA e verificação da ferramenta, com responsabilidades explícitas.
- `prompts/v1/bugSpecialist.ts` e `prompts/v1/improvementSpecialist.ts`:
  instruções próprias, exemplos curtos e limites de confiança.
- Um módulo comum de schemas, um validador de evidências e um renderizador de
  resultado; funções pequenas com nomes de domínio.
- `SqsConsumerService`: coordena resultado do grafo e transição persistida,
  sem conter prompts, regras de evidência ou textos de apresentação.
- `IssueTriageRepository`: operações condicionais e atômicas de conclusão.

Evitar uma classe base complexa para os dois especialistas. Compartilhar apenas
o contrato e as verificações que realmente são iguais; as decisões próprias
de cada categoria devem ficar fáceis de encontrar no respectivo arquivo.

## Critérios de aceite e testes

- **Bug real:** dado o relato do erro 500 do desafio e catálogo ativo, a rota
  `BUG` chama somente o especialista de bugs, consulta a ferramenta, gera
  evidência literal, pede log e passos de reprodução e persiste `ANALYZED`.
- **Melhoria real:** uma solicitação concreta chama somente o especialista de
  melhorias, identifica a mudança pedida, escolhe próximo passo de escopo ou
  critérios de aceite e persiste o mesmo contrato comum.
- **Revisão:** issue vaga segue para `INSUFFICIENT_INFORMATION`; `QUESTION`
  suficiente segue para `QUESTION_REQUIRES_REVIEW` com categoria `QUESTION`.
- **Proposta inválida:** categoria trocada, ferramenta ausente ou com
  repositório errado, citação inexistente, índice errado, schema inválido ou
  próximo passo de outra rota não podem produzir `ANALYZED`.
- **Falha operacional:** timeout do provedor ou erro de banco não cria análise
  parcial nem uma revisão humana falsa.
- **Reentrega:** uma triagem já `ANALYZED` ou `HUMAN_REVIEW` não chama a IA nem
  tem seus campos sobrescritos.
- Os testes dos nós e do Worker simulam o cliente LLM e o catálogo. Um teste de
  persistência verifica a transição condicional e os campos gravados juntos.
  Testes de rota confirmam que cada categoria chama exatamente o especialista
  correto. Nenhum teste automatizado depende de credenciais reais.

## Limites e decisões para as próximas atividades

A evidência é o conteúdo recebido e o catálogo, não uma inspeção do código do
projeto. O texto final evita diagnósticos; quem investigar ainda deverá
confirmar fatos. A publicação no GitHub e o endpoint de consulta devem usar
apenas `ANALYZED` e seus campos validados. Política de retry, recuperação de
trabalhos antigos e idempotência do comentário continuam nas atividades 2 a 4.
