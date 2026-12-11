#!/bin/zsh -l
# Gera o app do Mac a partir do código desta pasta e instala (ou atualiza) em
# /Applications/Go subagents.app. Dois cliques no Finder. Um app instalado com
# o nome antigo (/Applications/Orquestrador de Agentes.app) é trocado pelo novo
# e não fica para trás.
#
# Não puxa nada do git: rode depois de atualizar o código (git pull / merge).
# O histórico fica em ~/Library/Application Support/Orquestrador de Agentes (a
# pasta de dados manteve o nome antigo) e não é tocado; só o app em
# /Applications é trocado.
#
# O app não tem assinatura da Apple (só a local, "ad-hoc"). Por isso o script
# tira a marca de quarentena; se o macOS ainda reclamar, abra uma vez com o
# botão direito > Abrir.

cd "${0:A:h}" || exit 1
unset ELECTRON_RUN_AS_NODE

NOME="Go subagents"
NOME_ANTIGO="Orquestrador de Agentes"
DESTINO="/Applications/$NOME.app"
ANTIGO="/Applications/$NOME_ANTIGO.app"

falha() {
  echo
  echo "Não foi possível gerar ou instalar o app. Veja as mensagens acima."
  read -k 1 "?Aperte uma tecla para fechar."
  exit 1
}

if ! command -v node >/dev/null 2>&1 && [ -s "$HOME/.nvm/nvm.sh" ]; then
  . "$HOME/.nvm/nvm.sh"
fi
if ! command -v npm >/dev/null 2>&1; then
  echo "Não achei o Node.js. Instale o Node 22 ou mais novo (https://nodejs.org) e tente de novo."
  falha
fi

# npm ci (e não npm install): instala exatamente o que está nos package-lock
# sem reescrevê-los. Uma pasta com os lock files alterados faz o botão
# Atualização do app recusar a pasta ("pasta limpa" é exigida).
echo "Instalando dependências..."
npm ci || falha
npm --prefix web ci || falha

echo "Gerando o app..."
npm run dist:mac || falha

# O nome novo; o antigo se o código desta pasta ainda for de antes da troca.
GERADO="dist_electron/mac-arm64/$NOME.app"
[ -d "$GERADO" ] || GERADO="dist_electron/mac-arm64/$NOME_ANTIGO.app"
if [ ! -d "$GERADO" ]; then
  echo "Não achei o app gerado em dist_electron/mac-arm64."
  falha
fi

# Pelo caminho do executável: o pgrep -x compara o nome do processo, que o
# macOS corta em 16 caracteres ("Orquestrador de "), e não achava o app aberto.
while pgrep -fq "/Contents/MacOS/$NOME\$" || pgrep -fq "/Contents/MacOS/$NOME_ANTIGO\$"; do
  echo
  read -k 1 "?O app está aberto. Feche o Go subagents e aperte uma tecla para continuar."
  echo
done

echo "Instalando em $DESTINO..."
rm -rf "$DESTINO" "$ANTIGO" || falha
ditto "$GERADO" "$DESTINO" || falha
xattr -cr "$DESTINO"

echo "Pronto. Abrindo o app."
open "$DESTINO"
