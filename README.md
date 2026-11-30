# Viagens

App para organizar viagens em grupo: passageiros, hospedagens, passagens aéreas, roteiro e despesas com comprovante, divisão em partes iguais, Pix ou crédito parcelado e controle do que cada pessoa paga por mês.

- **Várias viagens:** o administrador cria as viagens; o organizador de cada uma cria o usuário e a senha dos participantes.
- **Cada participante vê só o que é dele:** quanto falta pagar, o valor de cada mês, as despesas em que tem parte, o roteiro, os voos e as hospedagens. Não edita nada.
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
4. o token do Cloudflare Tunnel, **só** se você quiser que o túnel rode dentro do Docker.

Depois ele monta a imagem, sobe o app e mostra o endereço local.

### Cloudflare Tunnel

No painel da Cloudflare (Zero Trust > Networks > Tunnels), crie um *Public hostname* (por exemplo `viagens.seudominio.com.br`) apontando para:

| Onde roda o cloudflared | Serviço no hostname |
| --- | --- |
| Já instalado no servidor | `http://localhost:4012` |
| Dentro do Docker (token informado no instalador) | `http://app:4012` |

Por padrão o app só escuta em `127.0.0.1`, então não fica exposto na rede sem passar pelo túnel. Para liberar na rede local depois da instalação, coloque `ENDERECO=0.0.0.0` no arquivo `.env` e rode `docker compose up -d`. O login usa cookie seguro quando o acesso vem pelo HTTPS da Cloudflare.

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
