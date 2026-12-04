# PokeIdleDECK

**Quatro contas, um painel.** PokeIdleDECK é um aplicativo Windows para abrir o [PokéIdle](https://pokeidle.io/app) em até quatro sessões independentes. Cada conta tem seu próprio perfil, com login, cookies, armazenamento e preferências de extensões separados.

## Comece sua jornada

1. Gere o `PokeIdleDECK.exe` com o [build.bat](./build.bat) seguindo os passos abaixo e abra o arquivo gerado.
2. Em **Configurações**, escolha um espaço de 1 a 4 e marque as extensões que deseja usar. As opções são salvas automaticamente.
3. Clique em **Abrir conta** no cabeçalho do cartão e entre no PokéIdle pelo próprio jogo. Use um espaço diferente para cada treinador.
4. Use as quatro abas do topo para alternar entre as contas. Os nomes são identificados ao conectar. Em **Configurações**, os pontos verdes mostram as sessões que seguem abertas, e **Encerrar sessão** libera os recursos daquele perfil.

No DexHunt, a meta da sessão pode ser editada entre o total semanal confirmado mais um e o máximo alcançável nas hunts liberadas. Deixe o campo vazio para seguir sem limite.

A edição é para Windows 10 ou 11 de 64 bits com o [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/). Os dados das contas ficam no perfil local do aplicativo.

## Gerar ou instalar

### Instalar pelo build do GitHub

1. Abra [Actions → Build Windows](https://github.com/ZtHLs/PokeIdleDeck/actions/workflows/build-windows.yml).
2. Para reaproveitar um pacote, abra a execução mais recente concluída com sucesso. Para gerar um novo, clique em **Run workflow**, selecione a branch **main** e confirme em **Run workflow**.
3. Aguarde o job **windows-x64** terminar. Na página dessa execução, vá a **Artifacts** e baixe **PokeIdleDECK-Windows-x64**.
4. Extraia o ZIP no Windows. Abra o arquivo terminado em **-setup.exe** e siga as etapas do instalador.
5. Abra **PokeIdleDECK** pelo menu Iniciar. O ZIP também contém **PokeIdleDECK.exe**, que pode ser aberto diretamente como versão portátil.

### Compilar no seu Windows

1. Instale o Rust estável para Windows x64 (MSVC) pelo [rustup](https://rustup.rs/) e o [Microsoft C++ Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/) com a carga de trabalho **Desenvolvimento para desktop com C++** e o Windows SDK.
2. Baixe o código atual da branch `main` (ou atualize seu clone) e feche o PokeIdleDECK se estiver aberto.
3. Execute o [build.bat](./build.bat). Quando a compilação terminar, abra o `PokeIdleDECK.exe` gerado na mesma pasta. Repita esses passos para atualizar o executável.

Para gerar também o instalador NSIS, instale o Node.js e execute na raiz do repositório:

```powershell
npx --yes @tauri-apps/cli@2.11.2 build --target x86_64-pc-windows-msvc --bundles nsis -- --locked
```

Os arquivos ficam em `src-tauri/target/x86_64-pc-windows-msvc/release/`. O instalador fica na subpasta `bundle/nsis/`.

## Extensões por treinador

| Ferramenta | Como usar |
| --- | --- |
| **DexHunt** | Abra a conta e clique em **DexHunt**. O painel abre em Ultra Economia. Use o botão do jogo para sair do modo enquanto o painel estiver aberto. |
| **PokeSniper** | Marque a extensão no cartão da conta. O PokeIdleDECK baixa a versão disponível na [Chrome Web Store](https://chromewebstore.google.com/detail/rotom-sniper-assistente-p/olccbpdjdkbfgondiiaicmlifhbcggmk) na primeira ativação e verifica a assinatura do pacote. Na conta aberta, clique em **PokeSniper** para acessar o cockpit. |

O login é feito diretamente no jogo em cada perfil. O Google pode bloquear a autenticação em navegadores incorporados. Use um método oferecido na tela de login. As extensões são configuradas por conta. Para alterar quais estão habilitadas, encerre a sessão correspondente, salve os ajustes e abra a conta novamente. Com o PokeSniper instalado, o aplicativo consulta a loja uma vez ao iniciar. Uma versão nova é preparada em segundo plano e aplicada antes da próxima abertura de conta com todas as sessões encerradas, ou na próxima abertura do aplicativo.

## Logs de atividade

Os cartões mostram o treinador, o mapa, a hunt e o Pokémon selvagem com o nível do encontro quando o jogo o informa. A aba **Logs** reúne shinies, drops raros da Outland e capturas com nota a partir de 3,500. Avistamentos em Cerulean ficam fora do histórico. Os registros incluem data, hora local, conta, mapa, hunt e o nível quando informado pelo jogo. As capturas incluem a nota quando disponível. O filtro permite ver uma conta por vez, e o painel indica as extensões habilitadas e em execução. Até 120 registros são salvos ao encerrar o aplicativo. Use **Limpar logs** para apagar o histórico de todas as contas.

Em **Logs → Sistema**, **Limpar logs** apaga o histórico de conexões de todas as contas após confirmar. Em **Configurações**, o botão **F5** fica ao lado de **Encerrar sessão** e recarrega a página da conta aberta em segundo plano.

Eventos de atividade, quedas de conexão, reconexões e vendas ao vivo aparecem por oito segundos no canto inferior direito do monitor ativo, inclusive quando o Deck está na bandeja. Os avisos mostram o treinador e os detalhes do evento, usam a cor da conta e têm 100% de opacidade. Nas vendas, **Valor recebido** indica o valor líquido que entrou na conta após a taxa do Mercado. Clique no **×** para dispensar o aviso. Em **Logs → Notificações**, escolha as categorias **Captura de Pokémon (nota 3,500+)**, **Shiny**, **Compras**, **Vendas** e **Logs do sistema**. Desmarcar todas desliga os avisos. O Deck continua registrando as ocorrências.

Em **Logs → Vendas**, o Deck consulta o histórico do Mercado da Comunidade das contas conectadas e guarda até 120 vendas por conta. Cada registro mostra o item ou Pokémon, o nível quando informado, o preço bruto da venda em Coins ou Gemas, o treinador e o horário local da venda. Use **Atualizar vendas** para consultar novamente a conta do filtro ou todas as contas abertas.

Em **Logs → Compras**, o Deck sincroniza até 120 compras do Mercado da Comunidade por conta. Você pode filtrar por conta e consultar o histórico com **Atualizar compras**. Os cards de logs usam a mesma cor da conta na barra de navegação.

## Mercado

Abra **Mercado** e selecione uma conta conectada. O Deck usa essa sessão para consultar o Mercado da Comunidade diretamente no PokéIdle.

### Itens

A tabela mostra os ícones dos itens e cruza o catálogo oficial com as quantidades disponíveis para venda no inventário. Alterne entre **Coins** e **Gemas**, busque um item ou clique em **Atualizar** para consultar novamente.

A sugestão é por unidade. O Deck compara o menor anúncio com a média de vendas de sete dias. Exibe **Bom para vender** quando o menor anúncio está pelo menos 10% acima da média e **Aguardar** quando está pelo menos 10% abaixo. O preço sugerido parte da média e pode baixar até 10% para se aproximar dos anúncios. O sinal depende de uma cotação de até uma hora e de pelo menos sete unidades vendidas em sete dias. A consulta roda sob demanda enquanto a aba está aberta.

### Precificar Pokémon

1. No seletor da aba **Mercado**, escolha **Precificar Pokémon**.
2. Selecione um Pokémon da **Equipe** ou **Coleção** da conta. O seletor mostra nome, nível e nota quando disponível. Busque pelo nome, apelido ou ID para filtrar coleções grandes.
3. Clique em **Precificar**. O card mostra os atributos e o retrato do Pokémon quando disponível. Use **Copiar preço** na moeda em que pretende anunciar.

O Deck estima uma faixa e um preço de anúncio em **Gemas** e **Coins** usando vendas concluídas da mesma espécie e condição shiny nos últimos 30 dias. Dá mais peso às vendas recentes e semelhantes e ajusta o preço para cima ou para baixo conforme as diferenças de nota, nível, potência, refino e golpes extras. Quando falta a nota, usa qualidade e IV na comparação. Em **Vendas comparáveis**, você pode conferir o preço vendido e o ajustado. Se a amostra de uma moeda for pequena demais, o painel avisa.

### Assistente

O Assistente usa o treinador selecionado em **Mercado**. Os alvos vêm da sessão do Rotom e começam protegidos. Salve a moeda de saída, o retorno líquido mínimo, a reserva pessoal e, se precisar comparar moedas, a equivalência em Coins por Gema. **Iniciar assistente** cria o marco de acompanhamento e **Pausar assistente** encerra a entrada de novos lotes. O Log do sistema identifica o treinador e a conta em cada mudança.

O histórico do jogo confirma a compra. Como a origem ainda precisa de revisão, selecione o lote e confira o custo, a quantidade, o piso e a proposta antes de aprová-lo. O Deck usa cotações e transações recentes para sugerir um preço unitário. Para Pokémon, a análise considera os poderes PvP e PvE quando a ficha fornece os dados e inclui a diária no piso. O painel guarda as operações por perfil e treinador. A conciliação manual de vendas usa uma entrada do histórico e o líquido comprovado no jogo.

A publicação é feita pelo jogador no **Mercado da Comunidade (RMT) → Anunciar**. O cliente permite escolher um item negociável da bolsa ou um Pokémon elegível, ajustar preço e moeda, conferir bruto, comissão e líquido e publicar. Em Coins, aparece uma confirmação adicional. Pokémon passam também pela seleção de dias. O Deck ainda exige validação autenticada do recibo, da atribuição da compra ao Rotom e do vínculo com o anúncio antes de usar publicação automática. A opção Automático registra a preferência.

Pedras compradas ficam fora da seleção de revenda. Tokens e fragmentos só aparecem como opções quando fazem parte do catálogo do Mercado e as unidades presas são descontadas da disponibilidade do lote. A lista de alvos pode ser vista com estoque zero.

Execute `node --test tests/*.test.mjs` para testar os cálculos e a conciliação. O teste de interface usa o executável do Edge e Playwright Core quando as variáveis `IDLEDECK_BROWSER` e `IDLEDECK_PLAYWRIGHT_MODULE` apontam para essas instalações.

## Modo de descanso

O painel abre sem carregar nenhuma página do jogo. Uma conta só cria seu WebView ao ser aberta. Ao trocar de conta, abrir **Configurações**, **Mercado** ou **Logs**, ou ir para a bandeja, o PokeIdleDECK oculta a página fora de foco e desativa a exibição da cena. As sessões abertas continuam conectadas, e os temporizadores de segundo plano ficam liberados nos perfis com DexHunt ou PokeSniper habilitado. **Encerrar sessão** fecha o WebView daquela conta, e a autenticação fica salva no perfil para a próxima abertura.

Contas novas usam **Modo Desempenho** por padrão. O modo compartilha os processos WebView2 e mantém um perfil para cada conta. Para ativá-lo em uma conta existente, encerre a sessão no Deck e marque a opção. O Deck salva a mudança automaticamente. Entre no jogo uma vez no novo perfil. Desmarcar a opção volta a usar o perfil anterior com os dados que estavam salvos nele.

Cada conta inicia com Modo Economia e Modo Otimizado no jogo. O WebView2 recebe uma meta de memória baixa para páginas ocultas e sessões em Economia ou Ultra Economia. O aplicativo também escolhe a política de temporizadores do navegador conforme o hardware.

Em **Configurações**, use **Medir consumo** para ver CPU, memória residente, RAM privada residente e GPU. As contas do mesmo ambiente WebView2 aparecem em um total único. As demais aparecem por conta. A RAM privada e a GPU dependem dos contadores disponíveis no Windows. O executável é compilado com otimização de tamanho e o áudio fica desativado. Minimizar envia o app para a bandeja, cujo menu mostra as contas conectadas e quais estão caçando. O **X** e o item **Sair** encerram o aplicativo e todas as sessões.

O uso de CPU e GPU depende do hardware, do jogo e das extensões ligadas. Uma sessão que continua conectada executa tarefas em segundo plano e pode usar CPU. Para o menor consumo, encerre as contas que estiverem sobrando.

---

Projeto independente para a comunidade PokéIdle.
