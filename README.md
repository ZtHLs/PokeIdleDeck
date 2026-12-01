# PokeIdleDECK

**Quatro treinadores, um painel.** PokeIdleDECK é um aplicativo Windows para abrir o [PokéIdle](https://pokeidle.io/app) em até quatro sessões independentes. Cada treinador tem seu próprio perfil do WebView2, com login, cookies, armazenamento e preferências de extensões separados.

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
| **PokeCatch [SEMANAL]** | Vem no executável. Abra a conta e clique em **PokeCatch** no topo para ver a hunt atual, iniciar ou parar a fila do Top Catch e acompanhar as capturas. |
| **Rotom Sniper** | Marque a extensão no cartão da conta e salve. O PokeIdleDECK baixa a versão disponível na [Chrome Web Store](https://chromewebstore.google.com/detail/rotom-sniper-assistente-p/olccbpdjdkbfgondiiaicmlifhbcggmk) na primeira ativação e verifica a assinatura do pacote. Abra a conta e clique em **Rotom Sniper** para acessar o cockpit. |

O login é feito diretamente no jogo em cada perfil. O Google pode bloquear a autenticação em navegadores incorporados. Use um método oferecido na tela de login. As extensões são configuradas por conta. Para alterar quais estão habilitadas, encerre a sessão correspondente, salve os ajustes e abra a conta novamente. Com o Rotom instalado, o aplicativo consulta a loja uma vez ao iniciar. Uma versão nova é preparada em segundo plano e aplicada antes da próxima abertura de conta com todas as sessões encerradas, ou na próxima abertura do aplicativo.

## Diário de shinies

Os cartões reconhecem o nome e o nível do treinador ao conectar. A aba **Logs** reúne os avistamentos e as capturas das sessões abertas. O PokeIdleDECK mantém até 60 registros recentes em memória enquanto o app está aberto. Cada entrada mostra a data e a hora local do evento, com segundos, além da conta, do treinador, da hunt, do Pokémon e do nível quando o jogo informa esse dado. O filtro permite ver uma conta por vez. O avistamento depende dos dados de campo ou de batalha enviados pelo jogo.

## Modo de descanso

O painel abre sem carregar nenhuma página do jogo. Uma conta só cria seu WebView ao ser aberta. Ao trocar de conta, abrir **Configurações** ou **Logs** ou ir para a bandeja, o PokeIdleDECK oculta a página fora de foco e desativa a exibição da cena. As sessões abertas podem continuar conectadas em segundo plano. **Encerrar sessão** fecha o WebView daquela conta, e a autenticação fica salva no perfil para a próxima abertura.

Na abertura, o PokeIdleDECK escolhe entre modo econômico e balanceado usando os núcleos disponíveis e a memória física. Em máquinas com menos recursos, reduz a prioridade de memória das páginas ocultas e deixa o WebView2 limitar a atividade em segundo plano.

Em **Configurações**, use **Medir consumo** para ver uma amostra de CPU, memória residente e GPU por sessão. A GPU é exibida quando o contador do Windows está disponível. O painel é estático, sem animações nem consultas periódicas. O executável é compilado com otimização de tamanho. A saída de áudio do jogo é desativada. Minimizar ou fechar a janela envia o app para a bandeja, e **Sair** no menu da bandeja encerra todas as sessões.

O uso de CPU e GPU depende do hardware, do jogo e das extensões ligadas. Uma sessão que continua conectada executa tarefas em segundo plano e pode usar CPU. Para o menor consumo, encerre as contas que estiverem sobrando.

---

Projeto independente para a comunidade PokéIdle.
