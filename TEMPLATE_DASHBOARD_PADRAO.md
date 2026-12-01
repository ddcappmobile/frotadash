# Template Padrão de Dashboard (Reutilizável)

Este documento descreve o padrão arquitetural e visual do dashboard atual para reaproveitamento em próximos projetos.

## 1. Visão geral do padrão

Este template segue um modelo de dashboard analítico com:

- Frontend em página única com navegação por abas.
- Backend Flask servindo HTML e APIs JSON.
- Camada de dados local com DuckDB para consultas agregadas rápidas.
- Visualização com Chart.js (gráficos) e Leaflet (mapa).
- Filtro global único afetando todos os componentes (gráficos, mapa e tabelas).

## 2. Estrutura base do projeto

Use esta estrutura como referência inicial:

- app.py
- templates/index.html
- static/style.css
- static/app.js
- static/assets/fonts/
- static/assets/logos/
- data/base_local.duckdb

## 3. Template de layout (HTML)

A página é organizada em blocos reutilizáveis:

1. Topbar com identidade e filtros.
2. Barra de abas para alternar visões do painel.
3. Área de filtros ativos em formato de chips.
4. Estado de loading (pré-carga de dados).
5. Estado de erro (falha de inicialização/processamento).
6. Área principal com páginas (seções) por contexto analítico.
7. Rodapé com fonte dos dados e metadados de atualização.

### Padrão de cards

Cada visualização deve ser encaixada em cards padronizados:

- Card KPI (valor total e contexto).
- Card de gráfico (barra/pizza).
- Card de mapa.
- Card de tabela com cabeçalho e rolagem.

Esse padrão facilita composição e expansão sem quebrar o layout.

## 4. Template visual (CSS / Design System)

O tema é baseado em variáveis CSS no :root:

- Cores principais de marca.
- Cores de superfície (cards/fundos).
- Cores de texto (principal e secundário).
- Bordas, sombras e raios de canto.
- Tipografia padrão.

### Diretriz de reutilização

Para criar um novo dashboard com a mesma base:

- Mantenha a estrutura de classes e componentes.
- Troque apenas os tokens visuais (cores/fontes/espaçamentos).
- Preserve o comportamento responsivo por breakpoints.

## 5. Responsividade (padrão recomendado)

A estratégia responsiva é progressiva:

- Desktop: grids com múltiplas colunas e áreas nomeadas.
- Tablet: redução para 2 colunas em blocos principais.
- Mobile: 1 coluna, cards empilhados.
- Mobile compacto: ajustes finos de tipografia, paddings e alturas.

## 6. Template funcional (JavaScript)

A lógica de UI segue estes pilares:

1. Estado de filtros centralizado.
2. Serialização dos filtros para query string.
3. Atualização única por função refresh().
4. Renderização desacoplada por componente:
   - gráficos
   - tabelas
   - mapa
   - chips de filtros ativos
5. Interação cruzada: clique em gráfico aplica filtro automaticamente.
6. Tratamento de estado vazio (“Sem dados para os filtros selecionados”).
7. Redimensionamento de gráficos no resize da janela.

## 7. Contrato de APIs (backend)

### Endpoints padrão

- GET /api/status: estado de inicialização e disponibilidade de dados.
- GET /api/options: listas para filtros (marcas, UFs, anos etc.).
- GET /api/options: opções de todos os filtros, com filtragem cruzada (cada filtro considera os demais, exceto o próprio).
- GET /api/dashboard: payload consolidado para todos os cards.

### Regra importante

O backend deve retornar dados já agregados e prontos para visualização. O frontend deve focar em renderizar e interagir, evitando processamento pesado no navegador.

## 8. Padrão de dados e performance

- ETL inicial no startup (download/importação/normalização).
- Persistência local em DuckDB para reuso entre execuções.
- Cálculos pesados e agregações no backend.
- Tabelas grandes carregadas sob demanda (somente quando necessário).
- Lock de banco para segurança em acesso concorrente.

## 9. Checklist para iniciar um novo projeto com este template

1. Copiar estrutura de pastas base.
2. Manter shell de layout (topbar, abas, cards, loading/erro).
3. Definir tokens do tema em :root.
4. Implementar endpoints padrão de options/dashboard/status.
5. Adaptar consultas SQL ao novo domínio.
6. Reutilizar função central de refresh no frontend.
7. Validar responsividade em desktop, tablet e mobile.
8. Garantir estados vazios e mensagens de erro amigáveis.

## 10. O que este padrão resolve bem

- Escalabilidade para grandes volumes de dados.
- Forte reaproveitamento entre projetos.
- Experiência de filtro cruzado estilo BI.
- Manutenção simples por separação clara de responsabilidades.

## 11. Evoluções recomendadas

- Extrair utilitários JS para módulos (ex.: charts.js, filters.js, map.js).
- Versionar contrato de API para evoluções seguras.
- Adicionar testes para endpoints de agregação.
- Implementar camada de cache para cenários com múltiplos usuários.

---

Baseado no dashboard Frota Nacional (Out/2026), estruturado para servir como template padrão em projetos analíticos futuros.