# NVR Corujão

NVR local com interface web, API FastAPI, SQLite, relay go2rtc e gravação
segmentada em MP4. A configuração inicial cria a câmera **Sala**
(`192.168.0.2:554`, caminho `/live/ch0`). O sistema foi pensado para rodar no
computador conectado à mesma rede da câmera.

## Instalação no Windows 10/11 (64 bits)

O instalador x64 é produzido pelo GitHub Actions. Baixe
`Instalador-Corujao-NVR-Windows-x64.exe` e o arquivo `.sha256` correspondente
na página **Releases** do repositório. Para versões ainda sem Release, encontre
o artefato **Instalador-Corujao-NVR-Windows-x64** em
**GitHub → Actions → Construir instalador Windows → Artifacts**.

1. Abra o PowerShell na pasta dos downloads e valide o arquivo antes de
   executá-lo:

   ```powershell
   $exe = ".\Instalador-Corujao-NVR-Windows-x64.exe"
   $esperado = (Get-Content "$exe.sha256" -Raw).Split()[0].ToLower()
   $obtido = (Get-FileHash $exe -Algorithm SHA256).Hash.ToLower()
   if ($obtido -ne $esperado) { throw "SHA-256 inválido; não execute o instalador." }
   ```

2. Execute o instalador. Ele instala somente para o usuário atual; não requer
   privilégios de administrador nem abre portas de entrada no firewall.
3. No menu Iniciar, abra **NVR Corujão**. Uma janela de console permanece aberta
   enquanto o NVR está rodando e o navegador abre `http://127.0.0.1:8000`.
   Para parar o NVR, feche essa janela ou pressione `Ctrl+C`.
4. Em **Câmeras**, edite **Sala** e informe usuário/senha RTSP locais. Use
   **Testar Conexão** e depois salve. O teste verifica TCP, autenticação e
   presença de vídeo.
5. Ative RTSP/ONVIF no aplicativo da câmera. Se necessário, reserve
   `192.168.0.2` para o MAC `1c:4e:a2:3a:01:b5` no roteador.

As gravações, banco SQLite e logs ficam em
`%LOCALAPPDATA%\CorujaoNVR\`. Desinstalar o programa não apaga esses dados.
O instalador não é assinado digitalmente; confira sempre o SHA-256 publicado
junto com o arquivo. Não execute um download cujo hash não corresponda.

## Instalação com Docker Compose

Requer Docker Engine e Docker Compose v2:

```sh
cp .env.example .env
# Edite .env e informe CAMERA_USER e CAMERA_PASSWORD.
docker compose up -d --build
```

Abra <http://localhost:8000>. Consulte os logs com:

```sh
docker compose logs -f nvr go2rtc
```

O SQLite e os arquivos MP4 ficam no volume Docker `nvr-data`. A porta 1984 do
go2rtc fica apenas na rede interna do Compose; não a publique. A porta WebRTC
8555/UDP e TCP fica vinculada a `127.0.0.1` por padrão. Para acesso pela LAN,
configure `GO2RTC_WEBRTC_BIND` com o endereço LAN do host e restrinja o firewall.

Por padrão, a interface é vinculada somente a `127.0.0.1`. Para acessá-la de
outro dispositivo, defina `NVR_BIND=0.0.0.0` no `.env` e restrinja `NVR_PORT`
no firewall à LAN confiável. A aplicação não tem autenticação de usuários:
não a exponha à Internet, não configure encaminhamento de portas e prefira uma
VPN autenticada para acesso remoto. Para WebRTC em Docker pela LAN, configure `webrtc.candidates` em `go2rtc.yaml`
com o endereço LAN do host e restrinja os listeners expostos no firewall.

## Executar no host sem Docker

Instale Python 3.11+, FFmpeg (com `ffprobe`) e go2rtc. Inicie o relay:

```sh
go2rtc -config go2rtc.local.yaml
```

Em outro terminal, na raiz do projeto:

```sh
python -m venv .venv
. .venv/bin/activate
pip install -r server/requirements.txt
export TZ=America/Manaus
export CAMERA_IP=192.168.0.2 CAMERA_PORT=554 CAMERA_RTSP_PATH=/live/ch0
export CAMERA_USER=admin CAMERA_PASSWORD='sua-senha-local'
export GO2RTC_API_URL=http://127.0.0.1:1984
export GO2RTC_RTSP_URL=rtsp://127.0.0.1:8554
export NVR_DATA_DIR=./data
uvicorn server.main:app --host 127.0.0.1 --port 8000
```

Abra <http://127.0.0.1:8000>. No Windows, prefira o instalador acima; para
desenvolvimento no PowerShell, use `.venv\Scripts\Activate.ps1` e defina as
mesmas variáveis com `$env:NOME="valor"`. Não exponha a API do go2rtc (1984).
Se a câmera já foi cadastrada, editar `.env` ou variáveis `CAMERA_*` não
substitui os dados persistidos; altere a câmera pela interface.

## Caminhos RTSP comuns em câmeras Tuya/ONVIF

Ative RTSP/ONVIF nas configurações do aplicativo e crie uma senha local. Os
caminhos dependem do firmware; exemplos usuais:

```text
rtsp://admin:SENHA@192.168.0.2:554/live/ch0
rtsp://admin:SENHA@192.168.0.2:554/h264Preview_01_main
rtsp://admin:SENHA@192.168.0.2:554/11
```

Informe IP, porta, caminho, usuário e senha separadamente na interface. Não
inclua credenciais em URLs compartilhadas, capturas de tela ou repositórios.
O navegador não reproduz RTSP diretamente: go2rtc entrega o vídeo por WebRTC,
MSE ou MJPEG, escolhendo automaticamente o modo compatível.

## Segurança e privacidade

- O instalador Windows e o Compose vinculam a API a `127.0.0.1` por padrão.
  Ativar acesso pela LAN amplia quem pode administrar o NVR; use firewall e
  rede confiável. Não há login, portanto não use essa opção em redes públicas.
- O painel não retorna usuário ou senha da câmera. O backend valida endereços
  IP privados, limita o teste de conexão à rede local e rejeita origens WebSocket
  diferentes da página aberta.
- O SQLite guarda credenciais em texto simples, mas o arquivo tem permissões
  restritas no host. Proteja a conta do sistema, backups e o volume Docker; use
  BitLocker ou criptografia de disco equivalente quando apropriado.
- `.env`, banco, gravações e artefatos locais são excluídos do Git e do contexto
  de build Docker. Nunca coloque senhas em commits ou logs.
- O endpoint administrativo do go2rtc (1984) não é publicado no Compose nem
  exposto pelo instalador. Binaries de go2rtc e FFmpeg usados no instalador são
  baixados de seus projetos oficiais e verificados por SHA-256 durante o build.
- Cabeçalhos CSP, `nosniff`, proteção contra framing, política de referenciador
  e cache `no-store` nas respostas da API reduzem riscos no navegador.

## API, gravações e dados

- `GET /api/health`: estado da API, go2rtc, FFmpeg e câmeras.
- `GET/POST /api/cameras`, `PUT/DELETE /api/cameras/{id}`: gestão de câmeras.
- `POST /api/cameras/test`: diagnóstico TCP/RTSP sem salvar a câmera.
- `GET/PUT /api/settings`: retenção de 1 a 90 dias.
- `GET/POST /api/events`: leitura e persistência de eventos para integrações.
- `GET /api/recordings`: lista de segmentos; `GET /api/recordings/{id}` reproduz MP4.

As gravações são contínuas, sem áudio, em cópia do codec de vídeo e segmentadas
por padrão a cada 300 segundos. Arquivos mais antigos que a retenção são
removidos periodicamente. A interface mostra horários em `America/Manaus`; o
banco guarda timestamps UTC.

O GitHub Actions executa os testes da API e constrói o instalador Windows x64
em commits relevantes. Para publicar uma versão baixável, crie uma tag `v*`;
a Release inclui o executável e seu SHA-256. Dependabot acompanha dependências
Python e GitHub Actions.

GitHub Codespaces e outros hosts remotos não alcançam o IP privado
`192.168.0.2` da residência sem VPN/túnel. O NVR precisa rodar em um computador
na mesma LAN da câmera.
