# PokeIdleDECK

PokeIdleDECK é um aplicativo para Windows que reúne até quatro sessões de PokéIdle. Cada treinador mantém seu próprio login, armazenamento do jogo e configuração de extensões. O Deck também reúne os registros das contas e oferece ferramentas para consultar, precificar e operar no Mercado da Comunidade. [Abrir PokéIdle](https://pokeidle.io/app)

## Primeiros passos

1. Instale o Deck pelo GitHub ou gere o executável com o [build.bat](./build.bat).
2. Abra **Configurações**, escolha um espaço de 1 a 4 e habilite as extensões desejadas para esse treinador.
3. Clique em **Abrir conta** no cartão e faça login no próprio jogo. Use um espaço diferente para cada treinador.
4. Alterne entre os treinadores nas abas superiores. Os pontos verdes indicam sessões abertas. Use **Encerrar sessão** para fechar uma conta ou **F5** para recarregar a página daquela conta.

O aplicativo usa o WebView2 Runtime no Windows 10 ou 11 de 64 bits. Os dados do Deck ficam no perfil local do Windows. [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)

### Sessões e extensões

| Função | Como usar |
| --- | --- |
| **DexHunt** | Abra a conta e clique em **DexHunt**. Ajuste a meta da sessão dentro do intervalo permitido pelas hunts liberadas ou deixe o campo vazio para seguir sem limite. O painel abre em Ultra Economia. |
| **PokeSniper** | Habilite a extensão no cartão da conta e use **PokeSniper** para abrir o cockpit. O Deck verifica a assinatura do pacote baixado da Chrome Web Store. |
| **Modo Desempenho** | Compartilha os processos do WebView2 entre contas compatíveis e mantém perfis independentes. Para mudar o modo de uma conta existente, encerre a sessão e faça login no perfil escolhido na próxima abertura. |
| **Medir consumo** | Mostra CPU, memória residente, RAM privada residente e GPU conforme os contadores disponíveis no Windows. As contas que compartilham um ambiente WebView2 aparecem no mesmo total. |

Cada conta cria seu WebView ao ser aberta. Ao trocar de aba ou minimizar para a bandeja, o Deck reduz a renderização das páginas ocultas e mantém as sessões abertas. O menu da bandeja mostra as contas conectadas e a atividade de hunt. Use **Sair** para encerrar o aplicativo e suas sessões.

As extensões são configuradas por conta. Para mudar quais estão habilitadas, encerre a sessão correspondente antes de alterar as opções. O Deck prepara atualizações do PokeSniper para aplicar com as sessões fechadas. [PokeSniper na Chrome Web Store](https://chromewebstore.google.com/detail/rotom-sniper-assistente-p/olccbpdjdkbfgondiiaicmlifhbcggmk)

## Mercado

Selecione um treinador conectado em **Mercado**. As consultas usam a sessão dessa conta no PokéIdle.

### Itens e Precificar Pokémon

- **Itens** cruza o catálogo com o estoque disponível para venda. Busque pelo nome, alterne entre Coins e Gemas e consulte preços por unidade. O painel mostra a referência das vendas, a oferta atual e os sinais de alta ou baixa.
- **Precificar Pokémon** avalia Pokémon da equipe, coleção, reserva ou vitrine. O painel mostra a faixa estimada de venda e permite copiar o preço sugerido. As referências consideram vendas comparáveis dos últimos 90 dias e anúncios ativos.
- **Anúncios e vendas** mostra a ficha e o preço dos comparáveis, com filtros de origem, espécie, faixa de preço, nota, nível e período. A coluna **Comparação** usa nota, IV e nível para indicar se o Pokémon selecionado é superior, inferior, semelhante ou tem atributos mistos. A participação de cada registro na estimativa aparece na própria tabela.

### Trader automático

Em **Mercado → Assistente → Compra e venda automática**, abra **Configurar**. Selecione Pokémon ou itens da vitrine, defina tetos por moeda e configure a nota mínima e a margem desejada. Também é possível colocar na fila Pokémon da coleção e compras anteriores. As margens iniciais são de 23% para Pokémon e 32% para itens.

1. **Referência de venda.** O trader prioriza vendas confirmadas do mesmo item ou da mesma espécie na moeda da revenda. Usa os últimos 7 dias quando há amostra suficiente e busca referências em até 90 dias quando necessário.
2. **Preço de revenda.** A média fica visível para comparação. Para calcular a compra, o trader usa a referência do precificador de Pokémon ou a mediana por unidade dos itens para conter o efeito de transações atípicas. Quando usa 90 dias para Pokémon, considera a parte inferior da faixa estimada. Os anúncios ativos servem para verificar a oferta de compra e orientar ajustes em anúncios de revenda.
3. **Nota, nível e procura.** O trader compara nota e nível com as médias da espécie. Uma oferta abaixo dessas médias pode passar com pelo menos cinco vendas comparáveis nos últimos 7 dias, confiança suficiente no precificador e margem preservada na faixa conservadora.
4. **Margem e saldo.** A decisão desconta a comissão e as diárias aplicáveis, verifica o saldo e respeita os tetos configurados. As operações abertas do trader comprometem até 25% do saldo de referência de cada moeda. Para comparar moedas, o Assistente usa a equivalência configurada ou estima uma pelas vendas recentes.
5. **Confirmação.** O trader reconfirma a oferta antes de enviar a compra. Uma tentativa ou participação no sorteio fica pendente até o jogo confirmar a compra. Depois, o trader aguarda a disponibilidade do ativo e o prazo de revenda antes de anunciar.

A referência e o lucro exibidos são estimativas. O jogo define a comissão, a carência de compra e o resultado dos sorteios. [Regras do Mercado da Comunidade](https://pokeidle.io/terms)

### Acompanhar preços, Operações e Meus anúncios

| Aba | O que mostra |
| --- | --- |
| **Acompanhar preços** | Nota, nível, preço, ação do trader, referência histórica, revenda estimada e lucro líquido estimado. Filtre compras confirmadas, recusas, espera por preço e operações em andamento. O gasto aparece na moeda do anúncio original. A diária continua no cálculo do lucro. A aba também reúne as regras individuais de itens e a conciliação por lotes. |
| **Operações** | Subabas para operações em andamento, compras confirmadas, vendas confirmadas, avaliações e operações encerradas. Abra **Em andamento** para remover um Pokémon da automação ou retirar um anúncio e encerrar a operação. |
| **Meus anúncios** | Lista os anúncios ativos da conta, mostra a nota dos Pokémon e oferece atalhos para avaliar, editar ou retirar um anúncio. |

### Snipe

Abra **Mercado → Assistente → Snipe** para acompanhar fragmentos, casas e bicicletas. Escolha o item, configure o preço máximo por unidade em Coins, Gemas ou ambas e defina a quantidade desejada. Marque **Ilimitada** para continuar enquanto a regra e o Snipe estiverem ativos.

O Snipe faz compras sem criar anúncios de revenda. A regra mostra quantas unidades foram confirmadas e quantas ainda faltam. Tentativas e sorteios ficam no log com sprite, preço, quantidade, data e hora. As compras confirmadas registram também o horário da confirmação e avançam a meta. O filtro permite encontrar tentativas, sorteios, compras confirmadas, falhas e casos sem confirmação.

## Logs e notificações

| Área | Informação registrada |
| --- | --- |
| **Atividade** | Capturas com nota a partir de 3,500, shinies e drops raros da Outland. Os registros trazem treinador, data, hora, mapa, hunt e os detalhes disponíveis do encontro. |
| **Compras e Vendas** | Até 120 transações por conta, com horário, preço, sprite do Pokémon ou item e nota do Pokémon quando o jogo fornece os dados. Use o filtro por conta e os botões de atualização para sincronizar o histórico. |
| **Sistema** | Histórico de conexões e status do Assistente nas contas abertas. |
| **Notificações** | Categorias configuráveis para capturas, shinies, compras, vendas e eventos de sistema. As notificações aparecem no monitor ativo, inclusive quando o Deck está na bandeja. O valor anunciado no aviso de venda é o líquido recebido após a comissão. |

## Instalação e compilação

### Pacote do GitHub

1. Abra a página do workflow **Build Windows** no GitHub. [Build Windows](https://github.com/ZtHLs/PokeIdleDeck/actions/workflows/build-windows.yml)
2. Escolha uma execução bem-sucedida ou use **Run workflow** para gerar um pacote da branch desejada.
3. Baixe o artefato **PokeIdleDECK-Windows-x64**. O ZIP contém o instalador `-setup.exe` e o executável portátil `PokeIdleDECK.exe`.

### Build local

Instale o Rust estável para Windows x64 (MSVC), o Microsoft C++ Build Tools com a carga de trabalho **Desenvolvimento para desktop com C++** e o Windows SDK. [Instalação do Rust](https://rustup.rs/) · [Microsoft C++ Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/)

| Comando | Resultado |
| --- | --- |
| `.\build.bat` | Compila em modo release e atualiza `PokeIdleDECK.exe` na raiz após o build. Feche essa cópia do Deck antes de usar o comando. |
| `.\build.bat --build-only --no-pause` | Gera o executável em `src-tauri/target/x86_64-pc-windows-msvc/release/`. |
| `.\build.bat --check --no-pause` | Executa a checagem do código nativo. |
| `.\build.bat --help` | Mostra as opções disponíveis, incluindo `--offline` para usar as dependências já presentes. |

Para gerar o instalador NSIS com Node.js, execute o comando abaixo na raiz. O instalador fica na subpasta `bundle/nsis/` do diretório de release.

```powershell
npx --yes @tauri-apps/cli@2.11.2 build --target x86_64-pc-windows-msvc --bundles nsis -- --locked
```

### Testes

Na branch de desenvolvimento, execute `node --test tests/*.test.mjs` com Node.js 22. A suíte cobre os cálculos, o fluxo de compras e os estados do trader com respostas simuladas do jogo. Para rodar também a suíte de interface, aponte `IDLEDECK_PLAYWRIGHT_MODULE` para o Playwright Core e `IDLEDECK_BROWSER` para o executável Chromium. [Testes do Assistente](https://github.com/ZtHLs/PokeIdleDeck/tree/assistente-mercado/tests)

---

Projeto independente para a comunidade PokéIdle.
