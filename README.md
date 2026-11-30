# Viagens

App para organizar viagens em grupo: passageiros, hospedagens, passagens aéreas, roteiro e despesas com comprovante, divisão em partes iguais, Pix ou crédito parcelado e controle do que cada pessoa paga por mês.

- **Várias viagens:** o administrador cria as viagens; o organizador de cada uma cria o usuário e a senha dos participantes.
- **Cada participante vê só o que é dele:** quanto falta pagar, o valor de cada mês, as despesas em que tem parte, o roteiro, os voos e as hospedagens. Não edita nada.
- **Cartão de embarque:** em cada passagem o organizador anexa o cartão (foto, print ou PDF), de todos ou de uma pessoa. Cada participante vê só o dele, e o arquivo fica guardado no aparelho para abrir sem internet no aeroporto.
- **PWA:** instala na tela inicial do celular e abre sem internet com os últimos dados. O que o organizador lançar offline é enviado quando a conexão voltar (comprovantes precisam de internet para subir).
- **Auto-hospedado:** um container Docker com Node.js e SQLite. Os dados ficam na pasta `data/` do seu servidor.

## Instalação

Precisa de um servidor Linux com `git` e `curl`. O instalador instala o Docker se ele não existir.

```bash
git clone https://github.com/ecruz-acamps/app-jhani-viagens.git
cd app-jhani-viagens
./instalador.sh
```

O instalador pergunta:

1. a porta local do app (padrão `4012`);
2. se o app também deve abrir pela rede local, em `http://IP-do-servidor:4012` (padrão: não, só pelo túnel);
3. o usuário, o nome e a senha do administrador;
4. o token do Cloudflare Tunnel (opcional: o mais fácil é deixar em branco e colar depois na tela **Configurações** do app).

Depois ele monta a imagem, sobe o app e mostra o endereço local.

### Publicar pela Cloudflare (tela Configurações)

O jeito mais simples: entre no app com o administrador, clique em **Configurações** e cole o token do túnel. O próprio app roda o `cloudflared` e mostra se está conectado. A tela traz o passo a passo completo; em resumo:

1. Em [one.dash.cloudflare.com](https://one.dash.cloudflare.com) (Zero Trust), abra **Networks › Tunnels** e clique em **Create a tunnel** › **Cloudflared**. Dê um nome, por exemplo `viagens`.
2. Na tela **Install and run a connector**, copie o comando mostrado (ele contém o token, que começa com `eyJ`) e cole no campo da tela Configurações. Não precisa rodar o comando no servidor.
3. Quando aparecer **Conectado**, volte à Cloudflare, clique em **Next** e crie o **Public hostname**: subdomínio `viagens`, o seu domínio, serviço `HTTP` e URL `localhost:4012`.
4. Abra `https://viagens.seudominio.com.br`.

Só o administrador vê essa tela, e o token nunca é mostrado inteiro depois de salvo. Para despublicar, use **Remover token e despublicar**.

### Cloudflare Tunnel por fora do app

Se preferir rodar o túnel fora do app, no painel da Cloudflare (Zero Trust > Networks > Tunnels), crie um *Public hostname* (por exemplo `viagens.seudominio.com.br`) apontando para:

| Onde roda o cloudflared | Serviço no hostname |
| --- | --- |
| Já instalado no servidor | `http://localhost:4012` |
| Dentro do Docker (token informado no instalador) | `http://app:4012` |
| Dentro do app (token na tela Configurações) | `http://localhost:4012` |

Por padrão o app só escuta em `127.0.0.1`, então não fica exposto na rede sem passar pelo túnel. Para liberar na rede local depois da instalação, coloque `ENDERECO=0.0.0.0` no arquivo `.env` e rode `docker compose up -d`. O login usa cookie seguro quando o acesso vem pelo HTTPS da Cloudflare.

### Lembretes por WhatsApp

Boas-vindas e avisos automáticos pelo WhatsApp, com um servidor próprio ([WAHA](https://waha.devlike.pro)) que roda num container ao lado do app.

> **Atenção:** o WhatsApp não tem API oficial gratuita para isso. O WAHA usa o WhatsApp Web, o que contraria os termos do WhatsApp e pode levar ao **banimento do número**. Use um **chip dedicado**, nunca o seu número principal, e mande só para conhecidos que esperam as mensagens. O app envia uma mensagem por vez, com intervalo de alguns segundos, e respeita quem responde **PARAR**.

1. Ligue: `./instalador.sh whatsapp` (ou responda `s` na pergunta do instalador).
2. No app, como administrador: **Configurações › Lembretes por WhatsApp › Conectar WhatsApp** e leia o QR code com o celular do chip dedicado (WhatsApp › Aparelhos conectados). Mande uma mensagem de teste.
3. Ajuste a hora do envio diário e os textos das mensagens (usam `{nome}`, `{viagem}`, `{local}`...).
4. Em cada viagem, aba **Lembretes** (organizador): cadastre os passageiros com telefone, toque em **Enviar boas-vindas** e ligue os **avisos automáticos**.

O que o app envia sozinho, todo dia na hora configurada: contagem regressiva (30, 15, 7, 3 e 1 dia antes) e mensagem no dia da partida, véspera do check-in de cada hospedagem, véspera de cada voo (avisa se o cartão de embarque está no app) e, no dia escolhido do mês, o valor da parcela ainda não paga. Cada mensagem sai uma única vez por pessoa e fica registrada no histórico. Quem responder **PARAR** deixa de receber (e **VOLTAR** reativa); no cadastro do passageiro também dá para desmarcar o aviso.

### Botão Atualizar dentro do app

Em vez de entrar no servidor e rodar `./instalador.sh atualizar`, o administrador atualiza pelo app: **Configurações › Atualização do app**.

- Mostra a versão instalada, verifica o GitHub e lista as novidades (os commits novos).
- Ao clicar em **Atualizar agora** (pede a senha do administrador), o app: faz backup do banco (`data/backups/`), baixa o código novo, reconstrói a imagem e reinicia. Mostra cada passo, fica fora do ar por 1 a 3 minutos e a tela volta sozinha. Se a construção ou a subida da versão nova falhar, ele volta para a versão anterior.
- Recusa atualizar se houver arquivos alterados à mão no servidor (avisa quais).

**Como é seguro:** o app em si não tem acesso ao Docker. Quem tem é um container separado, o `atualizador` (pasta `updater/`), que não publica porta, só aceita pedidos do app com uma chave secreta e sempre executa as mesmas ações fixas, sem receber comando de fora. Mesmo assim, ele tem acesso ao Docker do servidor, o que equivale a controle total da máquina: por isso só liga se você aceitar no instalador. Para ligar depois: `./instalador.sh atualizar` (uma vez, para pegar este código) e `./instalador.sh atualizador`. Para desligar, tire as linhas `PROJETO_DIR`, `ATUALIZADOR_URL` e `ATUALIZADOR_KEY` do `.env` e rode `docker compose rm -sf atualizador`.

O repositório precisa ser acessível sem senha pelo servidor (público, ou com credencial já configurada no `git` de quem instalou).

### Instalar no celular

Abra o endereço no navegador do celular, entre e use **Adicionar à tela inicial** (Safari no iPhone, menu do Chrome no Android).

## Uso

1. Entre com o administrador e crie a viagem.
2. Cadastre os passageiros.
3. Na aba **Acessos**, clique em **Novo acesso**, escolha o passageiro e copie o usuário e a senha provisória para enviar à pessoa. No primeiro acesso ela cria a própria senha.
4. Lance hospedagens, passagens e despesas. Na aba **Valor mensal**, toque no valor do mês quando a pessoa pagar.

Se alguém esquecer a senha, use **Nova senha** na aba Acessos.

## Manutenção

```bash
./instalador.sh atualizar   # baixa a versão nova do GitHub e reinicia
./instalador.sh backup      # gera backups/viagens-AAAAMMDD-HHMM.tar.gz (banco + arquivos)
./instalador.sh status      # mostra se está rodando
./instalador.sh logs        # registros do app
```

Para backup diário às 3h, adicione no `crontab -e`:

```
0 3 * * * cd /caminho/app-jhani-viagens && ./instalador.sh backup
```

Para restaurar, pare o app (`docker compose down`), extraia o backup dentro de `data/` (renomeie o `.db` para `viagens.db`) e suba de novo com `./instalador.sh`.

## Importar dados de outro app

Com um arquivo JSON que tenha as chaves `viagem`, `passageiros`, `hospedagens`, `voos`, `despesas`, `pagamentos` e `roteiro`:

```bash
cp dados.json data/
docker compose exec app node server/importar.js <id-da-viagem> /data/dados.json
```

O id da viagem aparece no endereço da API (`/api/trips/<id>/...`) ou no banco.

## Desenvolvimento

```bash
npm install
ADMIN_USER=admin ADMIN_PASSWORD=admin123 npm start   # http://localhost:4012
npm test                                             # testes da API e das permissões
```

Estrutura:

- `server/index.js`: API, login e sessões.
- `server/permissoes.js`: o que o participante pode ver.
- `server/db.js`: banco SQLite.
- `public/`: o app (página única), `manifest.webmanifest`, `sw.js` e ícones.
