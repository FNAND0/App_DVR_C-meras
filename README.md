# Corujão NVR — protótipo web

O Corujão é uma interface web responsiva para um NVR local, inspirada na coruja da
floresta amazônica. Inclui painel ao vivo, revisão de eventos, lista de câmeras e
preferências básicas. O protótipo roda sem dependências e mantém câmeras adicionadas
e preferências no `localStorage` do navegador.

## Executar

Abra `index.html` no navegador ou inicie um servidor estático na raiz:

```sh
python -m http.server 8000
```

Então acesse <http://localhost:8000>.

## Estado do protótipo

- Os eventos e as câmeras iniciais são dados demonstrativos.
- O cadastro de câmeras e as preferências são armazenados apenas no navegador atual.
- Este protótipo não ingere RTSP, grava vídeo, executa detecção de objetos ou envia
  notificações. Essas funções precisam de serviços locais (por exemplo, API, worker
  de inferência, armazenamento, `go2rtc` e MQTT).
- Para uma câmera real, a URL informada precisa ser um stream HTTP(S) compatível
  com o navegador, como MJPEG. RTSP deve ser retransmitido por um serviço como
  `go2rtc`; navegadores não reproduzem RTSP diretamente.
- Não use este protótipo como sistema de segurança em produção: ele não implementa
  autenticação, autorização nem persistência fora do navegador.
