# TODO — finalização do Assistente de Triagem

Objetivo: completar o fluxo do desafio `docs/desafio.md`:

```text
webhook → fila → análise com IA → especialista → validação →
comentário no GitHub → consulta do resultado
```

## Já feito

- [x] Separar API e Worker em processos diferentes.
- [x] Receber webhook do GitHub.
- [x] Validar payload e assinatura `X-Hub-Signature-256`.
- [x] Aceitar somente eventos `issues.opened`.
- [x] Normalizar o evento para um contrato interno.
- [x] Registrar descrição ausente.
- [x] Persistir a issue no PostgreSQL.
- [x] Publicar o evento no SQS.
- [x] Consumir o evento no Worker.
- [x] Deduplicar por `eventId` e por repositório + número da issue.
- [x] Registrar `sqsMessageId` e status `QUEUED`.
- [x] Criar e popular o catálogo de projetos.
- [x] Consultar o catálogo no Worker.
- [x] Encaminhar repositório desconhecido para revisão humana.
- [x] Encaminhar issue sem descrição para revisão humana.
- [x] Persistir o estado e o motivo da revisão humana.
- [x] Integrar o provedor OpenRouter.
- [x] Criar o harness inicial com instruções fixas.
- [x] Validar a saída estruturada da IA.
- [x] Classificar inicialmente como `BUG`, `IMPROVEMENT`, `QUESTION` ou `HUMAN_REVIEW`.
- [x] Compilar API e Worker com sucesso.

## Próxima implementação

### 1. Completar a análise com IA

- [x] Expor o catálogo como ferramenta controlada pela aplicação.
- [x] Criar o especialista de bugs.
- [x] Criar o especialista de melhorias.
- [x] Definir a saída comum dos especialistas:
  - [x] categoria;
  - [x] resumo;
  - [x] próximo passo;
  - [x] evidências usadas;
  - [x] informações faltantes.
- [x] Persistir categoria, resumo, próximo passo e evidências no banco.
- [x] Validar que a IA não inventa arquivos, causas, dependências ou diagnósticos.
- [x] Decidir e implementar o tratamento de `QUESTION` com informação suficiente.
- [x] Criar testes dos especialistas com respostas simuladas da IA.

### 2. Publicar a triagem no GitHub

- [x] Criar o serviço de publicação de comentário no GitHub.
- [x] Configurar autenticação por variável de ambiente, sem segredo no repositório.
- [x] Montar o comentário usando categoria, resumo e próximo passo validados.
- [x] Persistir o estado da publicação: pendente, publicada ou falha.
- [x] Persistir a confirmação retornada pelo GitHub, incluindo o identificador do comentário.
- [x] Persistir o motivo quando a publicação falhar.
- [x] Impedir comentário duplicado em reprocessamentos ou reenvios.
- [x] Criar testes da publicação simulando sucesso, falha e duplicidade.

### 3. Criar a consulta do resultado

- [ ] Criar endpoint para consultar por repositório e número da issue.
- [ ] Retornar categoria.
- [ ] Retornar resumo.
- [ ] Retornar próximo passo/proposta.
- [ ] Retornar estado da triagem.
- [ ] Retornar estado e confirmação da publicação.
- [ ] Retornar revisão humana e seu motivo quando aplicável.
- [ ] Criar testes do endpoint para sucesso, revisão humana e issue inexistente.

### 4. Fechar confiabilidade e recuperação

- [ ] Definir estados finais e estados de falha da triagem.
- [ ] Definir retry para falhas temporárias de IA, SQS e GitHub.
- [ ] Registrar tentativa, erro e quantidade de retries.
- [ ] Recuperar registros que ficaram em `RECEIVED` ou `QUEUED` sem processamento.
- [ ] Garantir que o reenvio do mesmo evento não gere nova análise ou novo comentário indevido.
- [ ] Testar o cenário em que o Worker está parado e volta depois.
- [ ] Testar redelivery da mesma mensagem do SQS.

### 5. Preparar a demonstração

- [ ] Demonstrar um evento real recebido pelo webhook.
- [ ] Demonstrar uma chamada real ao provedor de IA.
- [ ] Demonstrar uma rota real de bug.
- [ ] Demonstrar uma rota real de melhoria.
- [ ] Demonstrar um caso que termina em revisão humana.
- [ ] Parar o Worker, enviar um evento e confirmar que a API continua aceitando.
- [ ] Iniciar o Worker e confirmar o processamento do evento pendente.
- [ ] Reenviar o mesmo evento e comprovar que não houve comentário duplicado.
- [ ] Consultar o resultado pelo endpoint criado.

### 6. Finalizar documentação e entrega

- [ ] Documentar as duas técnicas de arquitetura distribuída usadas, com aula, problema, código e demonstração.
- [ ] Criar o diagrama da arquitetura.
- [ ] Documentar o catálogo e os exemplos de eventos.
- [ ] Documentar variáveis de ambiente sem segredos.
- [ ] Atualizar o README para usar os comandos atuais (`dev`, não `start:dev`).
- [ ] Adicionar testes automatizados das integrações simuladas.
- [ ] Preparar vídeo ou aplicação demonstrável.
- [ ] Revisar links e permissões de acesso da entrega.
- [ ] Rotacionar credenciais que foram usadas localmente antes da entrega.

## Ordem de execução sugerida

1. Especialista de bugs + persistência do resultado.
2. Especialista de melhorias.
3. Publicação idempotente no GitHub.
4. Endpoint de consulta.
5. Retry e recuperação.
6. Testes e demonstração.
7. Documentação e entrega.

## Observações atuais

- O build da API e do Worker passa.
- Já existem testes automatizados do catálogo, do harness de tools e do nó `identifyIntent`.
- Issues `BUG` e `IMPROVEMENT` passam pelos especialistas, são validadas e
  terminam como `ANALYZED` ou `HUMAN_REVIEW`.
- A publicação idempotente no GitHub foi implementada com o marcador
  `issue-triage-assistant:v1:triage:<triageId>` e testes de sucesso, falha,
  redelivery, concorrência e recuperação após queda.
- Retry agendado, endpoint de consulta, demonstração real e documentação final
  das atividades posteriores continuam pendentes.
