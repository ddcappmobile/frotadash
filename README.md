# Frota Nacional de Veículos — dashboard interativo

Recriação local das duas páginas de referência: **Frota** e **Indicadores**. A edição usa os dados mensais oficiais mais recentes publicados para 2026, com referência a **outubro de 2026** e atualização da página da SENATRAN em **23/11/2026**.

## Executar

Requisitos: Python 3.10 ou mais recente, conexão com a internet na primeira execução e cerca de **3 GB livres** para preparar e armazenar a base local.

```bash
python -m venv .venv
```

Ative o ambiente virtual e instale as dependências:

```bash
# Windows
.venv\Scripts\activate
pip install -r requirements.txt
python app.py
```

```bash
# macOS / Linux
source .venv/bin/activate
pip install -r requirements.txt
python app.py
```

Abra [http://127.0.0.1:8000](http://127.0.0.1:8000). Na primeira execução, o painel baixa a base comprimida de marca/modelo (cerca de 137 MB), importa o conteúdo e prepara a tabela de tipos de veículo. Isso pode levar alguns minutos. As bases processadas ficam em `data/` e são reutilizadas nas execuções seguintes.

## O que está incluído

- Filtros por marca, modelo, UF, município e ano de fabricação.
- Seleção múltipla de filtros (estilo BI): marque várias marcas/UFs/anos com **Ctrl/Cmd + clique** e informe múltiplos modelos/municípios/tipos separados por vírgula.
- Para abrir mais rápido, as tabelas pesadas (detalhamento e modelo por UF) são carregadas quando há pelo menos um filtro aplicado.
- Página Frota: total, ranking por marca/modelo/município, mapa de bolhas e tabela detalhada.
- Página Indicadores: cinco UFs, dez anos, quantidade por tipo, dez municípios e modelo mais comum por UF.
- Tabela por tipo ligada apenas aos filtros de UF e município, conforme a observação do painel de referência.

## Fontes oficiais

- [Frota de Veículos — SENATRAN, 2026](https://www.gov.br/transportes/pt-br/assuntos/transito/conteudo-Senatran/frota-de-veiculos-2026)
- [Conjunto RENAVAM — Dados Abertos do Ministério dos Transportes](https://dados.transportes.gov.br/pt_BR/dataset/registro-nacional-de-veiculos-automotores-renavam)

## Nota sobre o mapa

A tabela mensal de marca/modelo tem UF e município, mas não traz coordenadas geográficas. Para manter o mapa interativo sem inventar a localização de cada cidade, as bolhas mostram totais agregados por UF e são posicionadas nas capitais estaduais. O ranking de municípios continua mostrando os valores municipais exatos. O mapa usa tiles do OpenStreetMap; é necessário estar conectado à internet para visualizá-los.

## Hospedagem na Azure (App Service Linux)

Este projeto pode ser hospedado completo na Azure usando App Service Linux (Python), com deploy por ZIP.

### 1) Pré-requisitos

- Azure CLI instalado.
- Conta Azure com permissão para criar recursos.
- Recomendado: plano App Service Basic B1 ou superior para a carga inicial.

### 2) Login e variáveis

```bash
az login

# Ajuste os nomes abaixo
RG=frota-rg
LOCATION=brazilsouth
PLAN=frota-plan
APP=frota-dashboard-<sufixo-unico>
```

### 3) Criar infraestrutura

```bash
az group create --name $RG --location $LOCATION

az appservice plan create \
	--name $PLAN \
	--resource-group $RG \
	--is-linux \
	--sku B1

az webapp create \
	--resource-group $RG \
	--plan $PLAN \
	--name $APP \
	--runtime "PYTHON|3.12"
```

### 4) Configurar startup e timeout

```bash
az webapp config set \
	--resource-group $RG \
	--name $APP \
	--startup-file "gunicorn --bind=0.0.0.0 --timeout 600 app:app"

az webapp config appsettings set \
	--resource-group $RG \
	--name $APP \
	--settings SCM_DO_BUILD_DURING_DEPLOYMENT=true WEBSITES_PORT=8000
```

### 5) Publicar o código

No diretório do projeto:

```bash
zip -r deploy.zip . -x ".venv/*" "__pycache__/*" "*.pyc" "data/*"

az webapp deployment source config-zip \
	--resource-group $RG \
	--name $APP \
	--src deploy.zip
```

Abra o app:

```bash
az webapp browse --resource-group $RG --name $APP
```

### 6) Observações importantes

- A primeira execução baixa e processa a base, e pode levar alguns minutos.
- O armazenamento local do App Service não deve ser tratado como banco definitivo para longo prazo. Para produção estável, o ideal é mover os dados para um banco/armazenamento gerenciado.
- Se quiser menor tempo de inicialização, publique já com a base pré-processada em um serviço de dados externo.
