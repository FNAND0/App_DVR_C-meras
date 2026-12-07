# Corujão NVR — aplicativo desktop local

O Corujão é uma interface responsiva de demonstração para monitoramento local. A
versão desktop empacota a interface com Electron e mantém câmeras e preferências no
armazenamento local deste dispositivo. Ela não é um NVR completo nem substitui um
sistema de segurança em produção.

## Executar no desenvolvimento

Requisitos: Node.js 22.12 ou superior e npm.

```sh
npm ci
npm start
```

Para validar a sintaxe:

```sh
npm run check
```

Também é possível abrir `index.html` diretamente em um navegador, sem Electron.

## Instaladores Windows

Os instaladores NSIS são por usuário, não solicitam privilégios de administrador,
permitem escolher a pasta de instalação e criam atalhos no Menu Iniciar e na área
de trabalho. O assistente está configurado em português.
O app não inicia com o Windows e não instala serviços em segundo plano.

Em Windows com Node.js e npm instalados, execute:

```sh
npm ci
npm run dist:win:x64
npm run dist:win:ia32
```

Os arquivos `.exe` ficam em `release/`. A GitHub Action **Windows installers**
gera os dois instaladores em Windows. A execução manual publica artifacts por 30
dias; uma tag `v*` também cria um rascunho de GitHub Release com os instaladores,
que pode ser publicado depois da revisão.

O instalador x64 atende Windows 10/11 de 64 bits. O instalador x86 atende Windows
10 de 32 bits e também pode rodar em Windows 10/11 de 64 bits via WoW64. Não existe
Windows 11 de 32 bits. Para preservar compatibilidade x86, ambos os instaladores
usam Electron 43.9.1, a última linha com binários Windows x86; isso não equivale à
linha atual do Electron. Atualizações do runtime devem ser avaliadas com cuidado
antes de cada distribuição.

Os instaladores não são assinados digitalmente. O Windows pode exibir um aviso do
SmartScreen; distribuição pública confiável exige certificado de assinatura de
código e assinatura dos executáveis e instaladores no processo de release.

## O que está implementado

- Painel, eventos demonstrativos, pesquisa e filtro.
- Cadastro, edição e remoção local de câmeras.
- Preferências e nome de exibição salvos localmente.
- Visualização de streams HTTP(S) compatíveis com imagem no navegador.
- Janela Electron isolada, sem acesso Node.js no renderer, sem pop-ups e com
  permissões do navegador negadas por padrão.
- Protocolo local restrito a arquivos da interface, política CSP e instalador
  por usuário sem elevação.

## Requisitos do RAD ainda não implementados

Autenticação por e-mail/OAuth/MFA, gestão de conta real, notificações push,
sincronização entre dispositivos, API, persistência central, ingestão RTSP,
gravação, detecção, criptografia de dados de negócio, SLA e métricas de latência
dependem dos serviços de backend e da infraestrutura descritos no RAD. A tela de
perfil atual é somente um nome de exibição local: não é uma conta nem controle de
acesso. Os eventos e clipes apresentados são exemplos, não dados de câmeras.

Não introduza credenciais de câmera na URL. O cadastro bloqueia usuário e senha
embutidos no endereço; use um serviço local de retransmissão com autenticação.
Streams HTTP não criptografam o tráfego; prefira HTTPS quando a câmera/serviço
oferecer suporte. Esta versão não deve ser usada como sistema de segurança em
produção.
