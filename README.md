# PokeIdleDECK

**Quatro contas, um painel.** PokeIdleDECK é um aplicativo Windows para abrir o [PokéIdle](https://pokeidle.io/app) em até quatro sessões independentes. Cada conta tem seu próprio perfil, com login, cookies, armazenamento e preferências de extensões separados.

## Novidades da versão 3.0.1

- No topo, Configurações e Logs ficam junto às contas. Em janelas largas, a navegação divide a linha com o título.
- No painel PokeCatch, informe uma **Meta semanal desta sessão** antes de iniciar ou edite o campo durante a execução. Confirme a edição com Tab ou clicando fora do campo. Se o Top Catch já marca 80 espécies e a meta é 100, faltam 20. O mínimo é o total semanal confirmado mais um. O máximo é esse total somado às espécies distintas ainda acessíveis nas hunts liberadas. O painel mostra o intervalo disponível. Quando o total semanal chega à meta, o Deck encerra a fila de hunts. Os arremessos do próprio jogo seguem a configuração do VIP. Deixe o campo vazio para percorrer todas as hunts liberadas.
- Em Configurações, **Anti-AFK do Discord** ativa um recurso local do Windows. Enquanto o Deck estiver aberto, ele verifica a última entrada a cada 30 segundos. Após 90 segundos de inatividade, envia um evento de mouse com deslocamento zero. A opção começa desligada a cada abertura. A exibição da presença depende do cliente do Discord e da integração do Spotify.

## Comece sua jornada

1. Baixe o [PokeIdleDECK.exe](./PokeIdleDECK.exe) deste repositório privado e abra o arquivo.
2. Em **Configurações**, escolha um espaço de 1 a 4 e salve as extensões que deseja usar.
3. Clique em **Abrir** e entre no PokéIdle pelo próprio jogo. Use um espaço diferente para cada treinador. Depois do primeiro login identificado, **Retomar conta** reabre o perfil do último treinador salvo no aplicativo.
4. Use as quatro abas do topo para alternar entre as contas. Os nomes são identificados ao conectar. Em **Configurações**, os pontos verdes mostram as sessões que seguem abertas, e **Encerrar sessão** libera os recursos daquele perfil.

A edição é para Windows 10 ou 11 de 64 bits com o [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/). O executável incluído no repositório é a versão portátil. Os dados das contas ficam no perfil local do aplicativo.

## Gerar ou instalar

### Instalar pelo build do GitHub

1. Entre no GitHub com uma conta que tenha acesso ao repositório privado e abra [Actions → Build Windows](https://github.com/ZtHLs/PokeIdleDeck/actions/workflows/build-windows.yml).
2. Para reaproveitar um pacote, abra a execução mais recente concluída com sucesso. Para gerar um novo, clique em **Run workflow**, selecione a branch **main** e confirme em **Run workflow**.
3. Aguarde o job **windows-x64** terminar. Na página dessa execução, vá a **Artifacts** e baixe **PokeIdleDECK-Windows-x64**.
4. Extraia o ZIP no Windows. Abra o arquivo terminado em **-setup.exe** e siga as etapas do instalador.
5. Abra **PokeIdleDECK** pelo menu Iniciar. O ZIP também contém **PokeIdleDECK.exe**, que pode ser aberto diretamente como versão portátil.

### Compilar no seu Windows

Para compilar localmente no Windows, com Rust estável, Node.js e o Microsoft C++ Build Tools instalados, execute na raiz do repositório:

```powershell
npx --yes @tauri-apps/cli@2.11.2 build --target x86_64-pc-windows-msvc --bundles nsis -- --locked
```

Os arquivos ficam em `src-tauri/target/x86_64-pc-windows-msvc/release/`. O instalador fica na subpasta `bundle/nsis/`.

## Extensões por treinador

| Ferramenta | Como usar |
| --- | --- |
| **PokeCatch [SEMANAL]** | Abra a conta e clique em **PokeCatch**. O painel abre em Ultra Economia. Use o botão do jogo para sair do modo enquanto o painel estiver aberto. |
| **Rotom Sniper** | Marque a extensão no cartão da conta e salve. O PokeIdleDECK baixa a versão disponível na [Chrome Web Store](https://chromewebstore.google.com/detail/rotom-sniper-assistente-p/olccbpdjdkbfgondiiaicmlifhbcggmk) na primeira ativação e verifica a assinatura do pacote. Abra a conta e clique em **Rotom Sniper** para acessar o cockpit. |

O login é feito diretamente no jogo em cada perfil. O Google pode bloquear a autenticação em navegadores incorporados. Use um método oferecido na tela de login. As extensões são configuradas por conta. Para alterar quais estão habilitadas, encerre a sessão correspondente, salve os ajustes e abra a conta novamente. Com o Rotom instalado, o aplicativo consulta a loja uma vez ao iniciar. Uma versão nova é preparada em segundo plano e aplicada antes da próxima abertura de conta com todas as sessões encerradas, ou na próxima abertura do aplicativo.

## Logs de atividade

Os cartões mostram o treinador, o mapa, a hunt e o Pokémon selvagem com o nível do encontro quando o jogo o informa. A aba **Logs** reúne shinies, drops raros da Outland e capturas com nota maior que 3,500. Avistamentos em Cerulean ficam fora do histórico. Os registros incluem data, hora local, conta, mapa, hunt e o nível quando informado pelo jogo. As capturas incluem a nota quando disponível. O filtro permite ver uma conta por vez, e o painel indica as extensões habilitadas e em execução. Até 120 registros são salvos ao encerrar o aplicativo. Use **Limpar logs** para apagar o histórico de todas as contas.

## Modo de descanso

O painel abre sem carregar nenhuma página do jogo. Uma conta só cria seu WebView ao ser aberta. Ao trocar de conta, abrir **Configurações** ou **Logs** ou ir para a bandeja, o PokeIdleDECK oculta a página fora de foco e desativa a exibição da cena. As sessões abertas continuam conectadas, e os temporizadores de segundo plano ficam liberados nos perfis com PokéCatch ou Rotom Sniper habilitado. **Encerrar sessão** fecha o WebView daquela conta, e a autenticação fica salva no perfil para a próxima abertura.

Cada conta inicia com Modo Economia e Modo Otimizado no jogo. O WebView2 recebe uma meta de memória baixa para páginas ocultas e sessões em Economia ou Ultra Economia. O aplicativo também escolhe a política de temporizadores do navegador conforme o hardware.

Em **Configurações**, use **Medir consumo** para ver CPU, memória residente, RAM privada residente e GPU por sessão. A RAM privada e a GPU dependem dos contadores disponíveis no Windows. O executável é compilado com otimização de tamanho e o áudio fica desativado. Minimizar envia o app para a bandeja, cujo menu mostra as contas conectadas e quais estão caçando. O **X** e o item **Sair** encerram o aplicativo e todas as sessões.

O uso de CPU e GPU depende do hardware, do jogo e das extensões ligadas. Uma sessão que continua conectada executa tarefas em segundo plano e pode usar CPU. Para o menor consumo, encerre as contas que estiverem sobrando.

---

Projeto independente para a comunidade PokéIdle.
