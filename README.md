# Baralho — Pif Paf online
### Imagem 
<img width="1901" height="938" alt="image" src="https://github.com/user-attachments/assets/77ac71b7-036b-407e-8bff-81096cd89b36" />



Aplicação multiplayer de Pif Paf em português. O servidor controla as cartas, a ordem da partida e a validação de cada ação; o navegador recebe uma projeção do estado filtrada por jogador.

## Iniciar localmente

Requisitos: Node.js 22+, npm 10+ e Docker Desktop.

```powershell
Copy-Item .env.example .env
```

Troque `JWT_SECRET` por uma chave aleatória com pelo menos 32 caracteres. Depois suba PostgreSQL e Redis e inicie o app:

```powershell
docker compose up -d db redis
npm install
npm run dev
```

Abra <http://localhost:5173>. O Vite encaminha chamadas HTTP e Socket.IO ao servidor em `localhost:3001`. O PostgreSQL local usa os valores de `DATABASE_URL` no `.env`; o servidor cria as tabelas ao iniciar.

Para subir a versão em contêineres:

```powershell
docker compose up --build
```

Abra <http://localhost:8080>. Para encerrar os serviços, use `docker compose down`. Os dados do PostgreSQL e do Redis ficam nos volumes nomeados do Compose.

## Preparar produção

O pacote de produção fica em `docker-compose.production.yml`, com as variáveis-modelo em `.env.production.example`. O exemplo para Nginx com TLS fica em `deploy/nginx-production.conf.example`. Copie o projeto para o servidor, use `openssl rand -base64 48` para gerar valores para `DB_PASSWORD` e `JWT_SECRET`, substitua os exemplos em `.env.production` e restrinja o arquivo (`chmod 600 .env.production`). Mantenha o `.env.production` apenas no servidor; ele não deve ir para o Git.

Configure um certificado TLS para seu domínio, ajuste `deploy/nginx-production.conf.example` e instale-o no Nginx do servidor. Ele encaminha HTTPS e WebSocket para `127.0.0.1:8080`; substitua `baralho.seudominio.com` pelo seu domínio e obtenha o certificado antes de habilitar a configuração. Em `.env.production`, defina `PUBLIC_ORIGIN` com a origem exata do site, por exemplo `https://baralho.seudominio.com`.

```sh
cp .env.production.example .env.production
# Edite .env.production e gere os segredos antes de publicar.
docker compose --env-file .env.production -f docker-compose.production.yml config -q
docker compose --env-file .env.production -f docker-compose.production.yml up -d --build
docker compose --env-file .env.production -f docker-compose.production.yml ps
```

O serviço web fica ligado apenas ao endereço local, e as portas do PostgreSQL e Redis não são publicadas. Use um proxy ou túnel TLS no host e exponha somente 443/80. Atualize o deploy com o mesmo comando `up -d --build`; volumes de dados são preservados. `docker compose ... down` para os contêineres, sem remover volumes. Não use `down -v` sem querer apagar permanentemente os dados.

Este compose mantém uma única instância do servidor de jogo. Reiniciar o processo encerra salas em andamento; partidas ainda não são restauradas do banco, e o Redis não compartilha o estado autoritativo entre réplicas. Antes de uma operação pública de maior escala, configure backups automatizados do PostgreSQL, monitoramento, política de abuso e um processo de restauração testado.

### Publicar no Render

O arquivo `render.yaml` define um Web Service Docker, PostgreSQL gerenciado e verificações de saúde. O contêiner compila o cliente e o serve junto com Express e Socket.IO, na mesma origem. O Blueprint seleciona planos pagos para o serviço e o banco; confira os valores exibidos no seu painel Render antes de confirmar a criação dos recursos. O Render documenta que os planos são cobrados conforme o recurso e o plano selecionado ([planos e recursos](https://render.com/docs/compute-plans)).

1. Envie este projeto para um repositório GitHub seu.
2. No Render, crie um Blueprint e conecte esse repositório; ele detectará `render.yaml` na raiz.
3. Revise a lista de recursos e os preços mostrados e confirme o Blueprint.
4. Aguarde o deploy e confira `/api/health` no domínio gerado.

O Blueprint gera `JWT_SECRET`, ativa cookies seguros e mantém uma instância web para preservar a autoridade do estado de jogo. Contas e auditoria ficam no PostgreSQL. A partida em andamento ainda fica na memória do processo: um reinício ou deploy encerra as salas ativas. Para escalar para várias instâncias ou recuperar partidas, falta persistir e coordenar o estado autoritativo das salas; o adapter Redis sozinho não faz isso. O plano pequeno é um ponto de partida para publicação, não uma promessa de capacidade para tráfego alto.

## Arquitetura

```mermaid
flowchart LR
  B[React no navegador] -->|HTTPS / WSS, JWT de acesso| N[Nginx ou proxy TLS]
  N -->|HTTP / WebSocket| S[Express + Socket.IO]
  S --> G[RoomHandler autoritativo]
  G --> E[GameEngine]
  G -->|eventos append-only| P[(PostgreSQL)]
  S <-->|adapter pub/sub| R[(Redis)]
  G -->|projeção privada| U1[Socket do jogador 1]
  G -->|projeção privada| U2[Socket do jogador 2]
  U1 -->|sua mão + estado público| B
  U2 -->|sua mão + estado público| B
```

O estado interno da sala contém o monte e todas as mãos. Ele nunca é enviado ao navegador. Cada projeção contém apenas a mão do destinatário, a contagem de cartas dos outros jogadores, o topo da lixeira, contadores, turno e chat da sala. As ações recebidas do navegador são tratadas como pedidos e validadas novamente no servidor.

## Regras implementadas

- De 2 a 4 lugares: 2 baralhos sem curingas. De 5 a 8: 3 ou 4 baralhos.
- Cada pessoa recebe 9 cartas. A cada turno compra do monte ou pega o topo da lixeira e termina descartando uma carta.
- A batida descarta a 10ª carta e precisa deixar exatamente 9 cartas organizáveis em três jogos válidos.
- Trincas exigem mesmo valor e três naipes diferentes. Sequências exigem mesmo naipe e três valores consecutivos. Ás vale em A–2–3 e Q–K–A; K–A–2 não vale.
- A carta recém-pega da lixeira não pode ser descartada no mesmo turno.
- O indicador “Pifado · por uma” é um alerta opcional quando há dois jogos e um par que pode ser completado com uma carta.
- Se o monte acabar, o descarte é embaralhado para formar novo monte, preservando a carta do topo.
- Em “Acumular pontos”, cada jogador que perde soma os pontos das cartas restantes (A=1, 2–10 pelo valor, J/Q/K=10). O menor total fica na frente. O dono da sala pode iniciar outra rodada; o placar é mantido enquanto a sala existir.
- No tempo limite, o servidor compra e descarta por conta própria. Se um jogador cair, sua vaga fica reservada por 45 segundos; depois ele sai da rodada.

Variações regionais (Pif obrigatório, valores diferentes de pontuação, estouro de 100 pontos, curingas e limites de mão) ainda não estão configuradas na interface.

## Eventos em tempo real

| Evento | Ação |
| --- | --- |
| `lobby:watch` | Solicita a lista de salas abertas |
| `room:create` / `room:join` | Cria uma sala ou entra com senha/link temporário |
| `game:start` | Inicia uma partida ou a próxima rodada em modo de pontos |
| `game:reset` | O host conectado reinicia a mesa e zera a pontuação |
| `game:draw` | Compra do monte ou da lixeira |
| `game:discard` | Descarta; `declareWin` pede a validação da batida |
| `game:forfeit` / `room:leave` | Desiste da partida ou sai da sala de espera |
| `chat:send` | Envia mensagem para a sala atual |

As mutações usam uma fila por sala para impedir compras ou descartes concorrentes. A interface também inclui organização local da mão por arrastar e soltar, botão de convite para sala privada e opção local de mutar mensagens de uma pessoa.

## Pastas principais

```text
client/
  public/cards/        Imagens de cartas fornecidas
  src/App.tsx          Login, lobby, salas e criação
  src/GameTable.tsx    Mesa responsiva, mão, cartas e chat
  src/rules.ts         Prévia local de combinações para habilitar a batida
server/
  db/init.sql          Usuários, refresh tokens e log append-only
  src/GameEngine.ts    Baralho, Fisher–Yates, melds, batida e pontos
  src/RoomHandler.ts  Estado autoritativo, salas, turnos e projeções
  src/web.ts           Cadastro, login, refresh e autenticação HTTP
  src/index.ts         Express, Socket.IO, Postgres e Redis
docker-compose.yml
```

## Segurança e operação

- Senhas de contas e salas são armazenadas com bcrypt. O refresh token aleatório fica em cookie `HttpOnly`, `SameSite=Lax`; seu hash é persistido no PostgreSQL. O JWT de acesso fica só na memória do navegador.
- O baralho é embaralhado com Fisher–Yates e `crypto.randomInt`. O banco registra um hash do baralho embaralhado; após a rodada, o evento privado de auditoria inclui a ordem para permitir comparar o hash. A ordem não vai para os clientes durante a partida. O gatilho SQL bloqueia `UPDATE` e `DELETE` na tabela de eventos para usuários normais do banco; um administrador com privilégios ainda pode alterar o esquema.
- Socket.IO exige JWT e limita conexões e eventos. O chat aceita até 3 mensagens por jogador a cada 5 segundos, limita o texto a 300 caracteres, filtra alguns termos e remove ângulos; React também renderiza mensagens como texto, sem HTML.
- `docker-compose.yml` entrega Nginx, servidor, PostgreSQL e Redis. O proxy do contêiner atende HTTP na porta 8080 para desenvolvimento local. Em produção, publique atrás de um proxy com certificado TLS para HTTPS/WSS, defina `PUBLIC_ORIGIN` e `CLIENT_ORIGIN` para seu domínio e use `SECURE_COOKIES=true`. Gere credenciais próprias para PostgreSQL e `JWT_SECRET`; não use os valores de desenvolvimento.
- O adapter Redis propaga eventos Socket.IO, mas o estado de salas permanece na memória de um processo Node. Use uma instância do servidor por vez: reiniciar o servidor encerra as partidas em andamento, e várias réplicas ainda não podem compartilhar a autoridade das salas. O PostgreSQL mantém contas e auditoria, não o estado recuperável das partidas.
- O filtro de ofensas é uma lista curta de demonstração e precisa de uma política adequada antes de abrir o chat ao público. O app ainda não implementa lobby com matchmaking, bots de substituição, tabela global de ranking, recuperação de partidas após reinício, pagamentos ou apostas.

## Configuração

| Variável | Uso |
| --- | --- |
| `DATABASE_URL` | Conexão PostgreSQL para execução local |
| `PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD`, `PGDATABASE` | Alternativa por campos separados, usada pelo Compose |
| `REDIS_URL` | Adapter pub/sub do Socket.IO |
| `JWT_SECRET` | Chave de assinatura; mínimo de 32 caracteres |
| `JWT_TTL` | Validade do token de acesso (padrão `12h`) |
| `CLIENT_ORIGIN` | Origem permitida pelo servidor HTTP e WebSocket |
| `PUBLIC_ORIGIN` | Origem pública usada pelo Compose |
| `SECURE_COOKIES` | Use `true` quando a aplicação estiver atrás de HTTPS |
| `RECONNECT_GRACE_SECONDS` | Reserva de vaga (padrão 45) |
| `TURN_TIMEOUT_SECONDS` | Fallback do relógio de turno |

Os tempos por sala são 15, 30 ou 60 segundos. O valor `TURN_TIMEOUT_SECONDS` é um fallback para salas sem tempo configurado.
