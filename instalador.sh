#!/usr/bin/env bash
# Instalador do app Viagens.
#   ./instalador.sh            instala ou reconfigura e sobe o app
#   ./instalador.sh atualizar  baixa a versão nova do GitHub e reinicia
#   ./instalador.sh backup     gera um backup em ./backups
#   ./instalador.sh status     mostra se está rodando
#   ./instalador.sh logs       mostra os registros do app
#   ./instalador.sh whatsapp   liga o servidor de WhatsApp (WAHA) para os lembretes
#   ./instalador.sh atualizador liga o botão Atualizar dentro do app
set -euo pipefail
cd "$(dirname "$0")"

verde() { printf '\033[32m%s\033[0m\n' "$*"; }
amarelo() { printf '\033[33m%s\033[0m\n' "$*"; }
vermelho() { printf '\033[31m%s\033[0m\n' "$*" >&2; }
pergunta() { local txt="$1" padrao="${2:-}" r; read -r -p "$txt${padrao:+ [$padrao]}: " r; echo "${r:-$padrao}"; }

SUDO=""
[ "$(id -u)" -ne 0 ] && command -v sudo >/dev/null 2>&1 && SUDO="sudo"

docker_ok() {
  if ! command -v docker >/dev/null 2>&1; then
    amarelo "O Docker não está instalado."
    if [ "$(pergunta 'Instalar o Docker agora pelo script oficial (get.docker.com)? s/n' 's')" = "s" ]; then
      curl -fsSL https://get.docker.com | $SUDO sh
      [ -n "$SUDO" ] && $SUDO usermod -aG docker "$USER" || true
    else
      vermelho "Instale o Docker e rode o instalador de novo."; exit 1
    fi
  fi
  if docker info >/dev/null 2>&1; then DOCKER="docker"; else DOCKER="$SUDO docker"; fi
  if ! $DOCKER compose version >/dev/null 2>&1; then
    vermelho "Falta o plugin 'docker compose'. Instale o pacote docker-compose-plugin e tente de novo."; exit 1
  fi
}

compose() {
  local perfis=()
  if [ -f .env ] && grep -q '^TUNNEL_TOKEN=.\+' .env; then perfis+=(--profile tunel); fi
  if [ -f .env ] && grep -q '^WAHA_URL=.\+' .env; then perfis+=(--profile whatsapp); fi
  if [ -f .env ] && grep -q '^ATUALIZADOR_URL=.\+' .env; then perfis+=(--profile atualizador); fi
  $DOCKER compose ${perfis[@]+"${perfis[@]}"} "$@"
}

esperar_saude() {
  local porta; porta="$(grep '^PORTA=' .env | cut -d= -f2)"; porta="${porta:-4012}"
  for _ in $(seq 1 60); do
    if curl -fs "http://127.0.0.1:${porta}/api/saude" >/dev/null 2>&1; then return 0; fi
    sleep 2
  done
  return 1
}

configurar() {
  if [ -f .env ]; then
    if [ "$(pergunta 'Já existe uma configuração (.env). Manter? s/n' 's')" = "s" ]; then return; fi
  fi
  echo; verde "Configuração"
  local porta usuario nome senha senha2 token
  porta="$(pergunta 'Porta local do app (o Cloudflare Tunnel aponta para ela)' '4012')"
  local endereco="127.0.0.1"
  if [ "$(pergunta 'Liberar acesso também pela rede local (http://IP-do-servidor:porta)? s/n' 'n')" = "s" ]; then endereco="0.0.0.0"; fi
  usuario="$(pergunta 'Usuário do administrador' 'erick')"
  nome="$(pergunta 'Nome do administrador' "$usuario")"
  while true; do
    read -r -s -p "Senha do administrador (mínimo 6 caracteres): " senha; echo
    read -r -s -p "Repita a senha: " senha2; echo
    [ "${#senha}" -ge 6 ] && [ "$senha" = "$senha2" ] && break
    amarelo "As senhas não conferem ou são curtas. Tente de novo."
  done
  echo
  echo "Cloudflare Tunnel:"
  echo "  - Se você JÁ usa o cloudflared neste servidor, deixe em branco e aponte o hostname para http://localhost:${porta}"
  echo "  - Mais fácil: deixe em branco e, depois de instalar, cole o token em Configurações, dentro do app"
  echo "  - Ou cole aqui o token do túnel para rodá-lo num container separado (Zero Trust > Networks > Tunnels)"
  read -r -s -p "Token do túnel (opcional): " token; echo
  local zap=""
  echo; aviso_whatsapp
  [ "$(pergunta 'Ativar os lembretes por WhatsApp (instala o WAHA)? s/n' 'n')" = "s" ] && zap="s"
  local atu=""
  echo; aviso_atualizador
  [ "$(pergunta 'Ligar o botão Atualizar? s/n' 's')" = "s" ] && atu="s"
  umask 077
  cat > .env <<EOF
PORTA=${porta}
ENDERECO=${endereco}
ADMIN_USER=${usuario}
ADMIN_NAME=${nome}
ADMIN_PASSWORD=${senha}
TUNNEL_TOKEN=${token}
EOF
  [ -n "$zap" ] && ativar_whatsapp_env
  [ -n "$atu" ] && ativar_atualizador_env
  verde "Configuração salva em .env"
}

segredo() { openssl rand -hex 16 2>/dev/null || head -c 16 /dev/urandom | od -An -tx1 | tr -d ' \n'; }

ativar_whatsapp_env() {
  grep -q '^WAHA_URL=.\+' .env 2>/dev/null && return 0
  { echo "WAHA_URL=http://waha:3000"; echo "WAHA_API_KEY=$(segredo)"; echo "WA_HOOK_KEY=$(segredo)"; } >> .env
}

aviso_whatsapp() {
  amarelo "Lembretes por WhatsApp: atenção"
  echo "  O WhatsApp não tem API oficial gratuita. O WAHA usa o WhatsApp Web, o que contraria os termos"
  echo "  do WhatsApp e pode levar ao banimento do número. Use um CHIP DEDICADO (não o seu número principal)"
  echo "  e mande só para conhecidos que esperam as mensagens."
}

whatsapp() {
  docker_ok
  [ -f .env ] || { vermelho "Rode ./instalador.sh primeiro."; exit 1; }
  aviso_whatsapp
  if [ "$(pergunta 'Ligar o servidor de WhatsApp (WAHA)? s/n' 's')" != "s" ]; then return; fi
  ativar_whatsapp_env
  compose up -d
  esperar_saude && verde "WhatsApp ligado. Entre no app como administrador, abra Configurações e conecte lendo o QR code." || { vermelho "O app não respondeu. Veja: ./instalador.sh logs"; exit 1; }
}

ativar_atualizador_env() {
  grep -q '^ATUALIZADOR_URL=.\+' .env 2>/dev/null && return 0
  { echo "PROJETO_DIR=$(pwd -P)"; echo "ATUALIZADOR_URL=http://atualizador:4013"; echo "ATUALIZADOR_KEY=$(segredo)"; } >> .env
}

aviso_atualizador() {
  amarelo "Botão Atualizar dentro do app"
  echo "  Liga um pequeno container 'atualizador', que tem acesso ao Docker deste servidor (necessário para"
  echo "  reiniciar o app). Ele não abre porta, só aceita pedidos do app com uma chave secreta, e o app só"
  echo "  pede quando o administrador confirma a senha. Se preferir, deixe desligado e use ./instalador.sh atualizar."
}

atualizador() {
  docker_ok
  [ -f .env ] || { vermelho "Rode ./instalador.sh primeiro."; exit 1; }
  garantir_git
  aviso_atualizador
  if [ "$(pergunta 'Ligar o botão Atualizar? s/n' 's')" != "s" ]; then return; fi
  ativar_atualizador_env
  compose up -d --build
  esperar_saude && verde "Pronto. No app, abra Configurações > Atualização do app." || { vermelho "O app não respondeu. Veja: ./instalador.sh logs"; exit 1; }
}

instalar() {
  docker_ok
  configurar
  mkdir -p data backups
  $SUDO chown -R 1000:1000 data 2>/dev/null || chown -R 1000:1000 data 2>/dev/null || true
  verde "Montando e iniciando o app (a primeira vez leva alguns minutos)..."
  compose up -d --build
  if esperar_saude; then
    # a senha do administrador só é usada na primeira subida; tira do arquivo
    sed -i '/^ADMIN_PASSWORD=/d' .env
    local porta; porta="$(grep '^PORTA=' .env | cut -d= -f2)"
    echo; verde "Pronto! O app está rodando em http://127.0.0.1:${porta}"
    if grep -q '^ENDERECO=0.0.0.0' .env; then
      local ip; ip="$(hostname -I 2>/dev/null | awk '{print $1}')"
      echo "Na rede local: http://${ip:-IP-do-servidor}:${porta}"
    fi
    if grep -q '^TUNNEL_TOKEN=.\+' .env; then
      echo "No painel da Cloudflare, configure o hostname público do túnel com o serviço: http://app:4012"
    else
      echo "Para publicar pela Cloudflare: entre no app como administrador, abra Configurações e siga o passo a passo."
      echo "(Se você já usa o cloudflared neste servidor, aponte o hostname para http://localhost:${porta}.)"
    fi
    echo "Depois abra o endereço no celular e use 'Adicionar à tela inicial' para instalar."
  else
    vermelho "O app não respondeu. Veja os registros com: ./instalador.sh logs"; exit 1
  fi
}

REPO_URL="${REPO_URL:-https://github.com/ecruz-acamps/app-jhani-viagens.git}"

# Atualizar e o botão do app dependem do git. Se a pasta foi copiada ou baixada em zip (sem .git),
# liga a pasta ao repositório sem mexer no .env nem em data/.
garantir_git() {
  [ -d .git ] && return 0
  command -v git >/dev/null 2>&1 || { vermelho "O git não está instalado. Instale (ex.: sudo apt install git) e rode de novo."; exit 1; }
  amarelo "Esta pasta não é um clone do git (provavelmente foi copiada ou baixada em zip)."
  echo "  Posso ligá-la ao repositório $REPO_URL. O .env e a pasta data/ não são alterados."
  if [ "$(pergunta 'Ligar agora? s/n' 's')" != "s" ]; then vermelho "Sem o git não dá para atualizar."; exit 1; fi
  git init -q
  git remote add origin "$REPO_URL" 2>/dev/null || git remote set-url origin "$REPO_URL"
  git fetch -q origin main || { vermelho "Não consegui baixar de $REPO_URL (repositório privado? sem internet?)."; rm -rf .git; exit 1; }
  git checkout -q -f -B main origin/main
  verde "Pasta ligada ao repositório."
}

atualizar() {
  docker_ok
  garantir_git
  # versões antigas pediam editar o docker-compose.yml à mão; desfaz para o git pull passar
  git diff --quiet -- docker-compose.yml || git checkout -- docker-compose.yml
  git pull --ff-only
  compose up -d --build
  esperar_saude && verde "Atualizado." || { vermelho "O app não respondeu após atualizar. Veja: ./instalador.sh logs"; exit 1; }
}

backup() {
  docker_ok
  local arq; arq="$(compose exec -T app node server/backup.js | tail -1)"
  mkdir -p backups
  local destino="backups/viagens-$(date +%Y%m%d-%H%M).tar.gz"
  $SUDO tar -czf "$destino" -C data "$arq" arquivos
  $SUDO rm -f "data/$arq"
  verde "Backup salvo em $destino"
  echo "Dica: agende com 'crontab -e' a linha:  0 3 * * * cd $(pwd) && ./instalador.sh backup"
}

case "${1:-instalar}" in
  instalar) instalar ;;
  atualizar) atualizar ;;
  backup) backup ;;
  status) docker_ok; compose ps ;;
  logs) docker_ok; compose logs --tail=200 -f app ;;
  whatsapp) whatsapp ;;
  atualizador) atualizador ;;
  *) echo "Uso: $0 [instalar|atualizar|backup|status|logs|whatsapp|atualizador]"; exit 1 ;;
esac
