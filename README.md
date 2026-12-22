# Assistente de triagem de issues

Backend distribuído para receber issues do GitHub, organizar o processamento e preparar uma triagem assistida por IA.

## Arquitetura escolhida

- API NestJS para receber webhooks do GitHub.
- Worker NestJS executado em outro processo.
- Amazon SQS para comunicação assíncrona.
- PostgreSQL para persistência.
- Prisma como ORM.
- Docker Compose para o PostgreSQL local.

## O que já foi feito

- [x] API e Worker separados.
- [x] Endpoint de webhook do GitHub.
- [x] Validação do payload com Zod.
- [x] Validação da assinatura `X-Hub-Signature-256`.
- [x] Aceite somente de eventos `issues.opened`.
- [x] Ignorar eventos e ações não suportados.
- [x] Normalização do evento para um contrato interno.
- [x] Registro de descrição ausente.
- [x] Publicação do evento no SQS.
- [x] Consumo do evento pelo Worker.
- [x] PostgreSQL executado por Docker Compose.
- [x] Prisma configurado na API e no Worker.
- [x] Migration da tabela `IssueTriage`.
- [x] Persistência da issue recebida.
- [x] Deduplicação por `eventId` e por repositório + número da issue.
- [x] Registro do `sqsMessageId` e do status `QUEUED`.
- [x] Tabela `ProjectCatalog` no PostgreSQL.
- [x] Seed com o repositório de exemplo.
- [x] Consulta do catálogo pelo Worker.
- [x] Persistência do estado `HUMAN_REVIEW` e dos motivos `UNKNOWN_REPOSITORY` e `MISSING_DESCRIPTION`.
- [x] Encaminhamento de repositórios desconhecidos e issues sem descrição para revisão humana.
- [x] Grafo LangGraph no Worker com `identifyIntent` como primeiro nó.
- [x] Classificação inicial em `BUG`, `IMPROVEMENT`, `QUESTION` ou `HUMAN_REVIEW`.
- [x] Especialistas de bugs e melhorias com saída validada.
- [x] Publicação idempotente de triagens analisadas no GitHub.
- [x] Persistência da confirmação ou falha da publicação.

## O que está parcialmente pronto

- [x] A deduplicação da entrada e a idempotência da publicação no GitHub estão implementadas.
- [ ] Ainda falta criar o endpoint de consulta do resultado e definir o retry agendado da publicação.

## O que falta para finalizar o desafio

### Revisão humana

- [x] Adicionar o estado `HUMAN_REVIEW` e o motivo da revisão.
- [x] Encaminhar repositórios desconhecidos para revisão humana.
- [x] Encaminhar issues sem informações suficientes para revisão humana.

### IA

- [x] Escolher e integrar o adaptador do provedor OpenRouter.
- [x] Criar a fundação do harness com instruções fixas e saída estruturada validada.
- [x] Expor o catálogo como ferramenta controlada da IA.
- [x] Criar especialista para bugs.
- [x] Criar especialista para melhorias.
- [x] Classificar como `BUG`, `IMPROVEMENT` ou `QUESTION`.
- [x] Gerar resumo e sugestão de próximo passo.
- [x] Impedir que a IA invente causas, arquivos ou diagnósticos.

### GitHub e consulta

- [x] Publicar comentário de triagem na issue.
- [x] Registrar confirmação ou falha da publicação.
- [x] Impedir comentários duplicados no GitHub.
- [ ] Criar endpoint de consulta por repositório e número da issue.
- [ ] Retornar categoria, resumo, proposta e estado da publicação.

### Confiabilidade e demonstração

- [ ] Definir retry e recuperação de trabalhos pendentes.
- [ ] Demonstrar a API recebendo eventos com o Worker parado.
- [ ] Demonstrar o Worker processando eventos após voltar.
- [ ] Demonstrar duas rotas reais de especialistas.
- [ ] Demonstrar um caso de revisão humana.
- [ ] Demonstrar reenvio sem duplicar comentário.
- [ ] Aplicar e documentar duas técnicas de arquitetura distribuída.
- [ ] Criar diagrama da arquitetura.
- [ ] Adicionar testes automatizados das integrações simuladas.
- [ ] Preparar vídeo ou aplicação demonstrável.
- [ ] Revisar README, variáveis de ambiente e links de entrega.

## Fluxo atual

```text
GitHub webhook
      ↓
API valida e normaliza
      ↓
PostgreSQL registra a triagem
      ↓
SQS recebe o evento
      ↓
Worker carrega a triagem
      ↓
Worker verifica descrição e catálogo
      ├─ descrição ausente ou repositório desconhecido → HUMAN_REVIEW
      └─ catálogo válido → grafo `identifyIntent`
                              ↓
                        ferramenta `get_project_catalog`
                              ↓
                        classificação estruturada
                              ├─ BUG → especialista → análise validada
                              ├─ IMPROVEMENT → especialista → análise validada
                              ├─ QUESTION → HUMAN_REVIEW
                              └─ HUMAN_REVIEW → revisão humana
                                      ↓
                             (somente análise validada)
                           ANALYZED + PENDING
                                      ↓
                                  PUBLISHING
                                      ↓
                           PUBLISHED ou FAILED
```

O Worker não publica propostas automáticas para triagens `HUMAN_REVIEW`. Para
uma análise válida, o comentário usa somente a categoria, o resumo e o próximo
passo persistidos. O marcador determinístico
`<!-- issue-triage-assistant:v1:triage:<triageId> -->` é procurado antes do
`POST`; por isso uma redelivery ou uma queda depois do `POST` recupera o
comentário existente sem criar outro. O campo `publicationStatus` registra
`PENDING`, `PUBLISHING`, `PUBLISHED` ou `FAILED`.

Ao iniciar, o Worker recupera publicações em segundo plano, em lotes de até
cinco triagens `ANALYZED`. A busca inclui registros `PENDING` do backfill e
registros `PUBLISHING` cuja última reivindicação ou renovação ocorreu há mais
de 60 segundos. O Worker repete a busca para recuperar tentativas interrompidas
mesmo sem uma nova mensagem do SQS. A recuperação ignora registros `FAILED`.
O retry agendado dessas falhas continua reservado para a atividade 4.

## Ferramenta controlada do catálogo

O nó `identifyIntent` não recebe o catálogo diretamente no prompt. O harness
disponibiliza a ferramenta de leitura `get_project_catalog`, que não recebe
argumentos: a aplicação captura o repositório persistido da issue e executa a
consulta somente para esse repositório.

A ferramenta consulta apenas registros ativos e retorna o contrato reduzido:

```json
{
  "found": true,
  "project": {
    "repository": "equipe/projeto-teste",
    "responsibles": ["time-plataforma"],
    "triageInstructions": ["coletar passos de reprodução"]
  }
}
```

Quando não encontra o repositório, retorna `found: false`. O modelo deve
consultar a ferramenta antes de classificar; tool calls não registrados,
ausência da consulta ou saída estruturada inválida falham de modo controlado,
sem marcar a issue como analisada. A ferramenta é somente leitura e não pode
publicar no GitHub nem alterar o banco.

## Executar localmente

```bash
pnpm install
docker compose up -d postgres
pnpm --filter api db:migrate
pnpm --filter api db:seed
```

Inicie API e Worker em terminais separados:

```bash
pnpm --filter api start:dev
pnpm --filter worker start:dev
```

Configure os arquivos `.env` usando os exemplos:

- `apps/api/.env.example`
- `apps/worker/.env.example`

O `DATABASE_URL` deve apontar para o PostgreSQL local do Docker Compose.
O Worker também precisa de `OPENROUTER_API_KEY`, `OPENROUTER_MODEL` e
`GITHUB_TOKEN` válidos. O token precisa poder ler e criar comentários no
repositório de teste; use `GITHUB_API_URL` para uma API compatível quando
necessário. Nunca coloque o token real no `.env.example` nem em arquivos
versionados.

## Próximo passo atual

Implementar o endpoint de consulta por repositório e número da issue e, depois,
definir retry e recuperação para publicações que falharem. A validação
end-to-end via SQS, OpenRouter e GitHub depende de `SQS_QUEUE_URL`,
`OPENROUTER_API_KEY` e `GITHUB_TOKEN` válidos.
