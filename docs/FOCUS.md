# NF-e e NFC-e via Focus NFe

## Preparar a empresa

1. Use uma instância e um banco por empresa. Em Empresa e Pix confira CNPJ numérico, regime, inscrição, endereço e UF. Após importar ou transmitir, a troca de CNPJ fica bloqueada. Não use os dados de exemplo para homologação.
2. Cadastre o emitente, o certificado A1 e os dados fiscais na [Focus](https://doc.focusnfe.com.br/docs/como-cadastrar-uma-empresa). Confira o credenciamento estadual e o CSC de NFC-e quando aplicável. No DF consulte [NF-e](https://www.receita.fazenda.df.gov.br/aplicacoes/CartaServicos/servico.cfm?codCategoriaServico=96&codServico=766&codSubCategoria=216&codTipoPessoa=7), [NFC-e](https://www.receita.fazenda.df.gov.br/aplicacoes/CartaServicos/servico.cfm?codServico=773&codSubCategoria=218&codTipoPessoa=7) e [CSC](https://mobile.receita.fazenda.df.gov.br/aplicacoes/CartaServicos/servico.cfm?codServico=791&codSubCategoria=218&codTipoPessoa=7).
3. No Docker local, configure somente `FOCUS_TEST_TOKEN` no `.env` ignorado da raiz e execute `docker compose up -d --build --wait`. A credencial vai só ao backend. O indicador mostra presença do token, sem testar sua validade. O Compose local é de desenvolvimento.
4. Em Vendas selecione o pedido e use **Emitir nota fiscal** ou abra **Notas fiscais**. Escolha Homologação e o modelo. Confira os itens com o contador. Confirme, consulte o retorno e baixe o XML e o documento auxiliar. Teste também rejeição e cancelamento. Repita para cada modelo. A chave, protocolo e ambiente são conferidos no XML retornado pela Focus, sem validação local de assinatura ou XSD.
5. Para produção, use o backend em `NODE_ENV=production` com origens HTTPS, tokens distintos e exclusivos injetados pelo gerenciador de segredos (`FOCUS_TEST_TOKEN`, `FOCUS_PRODUCTION_TOKEN`). Ative explicitamente com `FOCUS_PRODUCTION_CNPJ` igual ao CNPJ do estabelecimento, somente dígitos. Exige histórico de autorização em homologação no mesmo banco por modelo e CNPJ. A tela sempre abre em homologação. Selecione Produção e confira a confirmação de emissão real. O ambiente de desenvolvimento não recebe o token real.

## Operação

- [NF-e 55](https://doc.focusnfe.com.br/reference/emitir_nfe) para venda nacional de mercadorias com destinatário identificado. Confira CPF/CNPJ e razão social do cadastro, preencha endereço, indicador de inscrição, IE, consumo ou revenda, presença e modalidade de frete. CFOP de saída começa em 5 para a UF do emitente e 6 para outra UF. Para transporte, informe campos complementares como nome_transportador e cnpj_transportador quando aplicável. Não há acréscimo de frete ao valor da venda.
- [NFC-e 65](https://doc.focusnfe.com.br/reference/emitir_nfce) para balcão presencial interno sem identificação, sem entrega e com venda quitada. Venda não quitada não gera NFC-e. NF-e permite indicar o meio de pagamento do saldo a prazo. O ERP preserva os valores recebidos e exige distinguir crédito/débito, tipo de Pix e integração. Nunca confirme pagamento apenas por ter gerado QR.
- Produtos usam NCM, unidade e CFOP do cadastro quando disponíveis. Os códigos fiscais de notas de produção autorizadas recentes podem ser sugeridos pelo SKU e modelo. Revise sempre, especialmente em mudanças de regime ou UF. O desconto é distribuído sequencialmente pelos itens até esgotar. Data em UTC−03, unidade tributável igual à comercial.
- Campos complementares aceitam nomes da [tabela Focus](https://campos.focusnfe.com.br/nfe/NotaFiscalXML.html) e valores simples, por exemplo icms_base_calculo e icms_aliquota no item. Use ponto decimal. O backend restringe campos e monta os totais da venda. Não há cálculo tributário automático, escrituração, suporte geral a regimes especiais, estruturas tributárias aninhadas ou impostos que alterem o total do pedido. Valide cada cenário com a contabilidade.
- Em processamento ou retorno incerto, use **Consultar**. O sistema não tenta novo envio automaticamente. Uma operação interrompida pode levar até 40 segundos para liberar a consulta. Em rejeição ou referência explicitamente não localizada, corrija e reenvie o mesmo pedido, modelo e ambiente. O histórico retém a última tentativa por referência. Denegação e cancelamento encerram a referência. Cancelar documento fiscal não altera pagamento, pedido ou estoque. Não há contingência offline, carta de correção, inutilização, devolução fiscal nem reemissão após cancelamento.
- XML autorizado e de cancelamento ficam no PostgreSQL. DANFE é obtido da Focus sob demanda. Inclua o banco em backups protegidos. Há dados pessoais e fiscais nos documentos.

## API autenticada

Prefixo `/v1/fiscal-transmissions`. Todas as respostas usam o envelope padrão. Login, cookies e proteção de origem permanecem iguais. Administrador e fiscal operam ambos os modelos. Caixa emite, consulta e baixa NFC-e. Financeiro apenas lê e baixa arquivos neste módulo.

| Método e caminho | Entrada e retorno |
| --- | --- |
| GET / | Emitente, configuração sem tokens, modelos homologados e histórico sem XML ou payload, sem paginação |
| GET /draft/:orderId/:model | Itens e meios de pagamento ordenados para revisão |
| POST / | orderId, model (nfe ou nfce), environment (test ou production), confirmed literal true, fields com cabeçalho, items e formas_pagamento na ordem do rascunho. Retorna status e mensagem |
| POST /:id/query | Consulta por referência persistida. Retorna status e mensagem |
| POST /:id/cancel | reason de 15 a 255 caracteres. Apenas administrador e fiscal |
| GET /:id/files/:kind | xml, cancel ou danfe. Retorna fileName e base64 |

400 indica validação, 401/403 autenticação ou permissão, 404 ausência de registro/arquivo, 409 concorrência ou estado incompatível, 503 credencial ou arquivo indisponível. HTTP 201 indica operação registrada. Verifique o status retornado antes de considerar uma nota autorizada. A consulta é manual.

## Implantação e testes

A migration aditiva 0007_focus cria FiscalTransmission com chave por venda e ambiente, referência única e FK restritiva. Não converte pendências internas nem exige backfill. Faça backup antes de aplicar. Em rollback desative emissões e preserve a tabela e os arquivos. Não opere versão antiga enquanto houver notas em processamento. A suíte focus.e2e usa PostgreSQL descartável migrado e simula HTTP da Focus, sem token real. Consulte o README para os comandos.

Na validação local, 32 testes unitários e 35 de integração passaram. A suíte Focus cobre concorrência, rejeição, prazo, desconto, UF, quitação de balcão, timeout, XML com ambiente divergente, autorização, QR em CDATA, downloads e cancelamento simulado. O navegador abriu o pedido do PDV e verificou os bloqueios sem credencial. Migração limpa e atualização da base demo com 12 pedidos e 2 pendências preservados foram conferidas. Não houve transmissão externa ou validação contábil.
