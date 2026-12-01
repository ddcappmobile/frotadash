from __future__ import annotations

import json
import os
import threading
import urllib.request
import zipfile
from collections import OrderedDict
from pathlib import Path

import duckdb
from flask import Flask, jsonify, render_template, request
from openpyxl import load_workbook


ROOT = Path(__file__).resolve().parent
DATA_DIR = ROOT / "data"
DB_PATH = DATA_DIR / "frota.duckdb"
ZIP_PATH = DATA_DIR / "frota_outubro_2026.zip"
TYPE_XLSX = DATA_DIR / "tipos_outubro_2026.xlsx"
SOURCE_PAGE = "https://www.gov.br/transportes/pt-br/assuntos/transito/conteudo-Senatran/frota-de-veiculos-2026"
BRAND_MODEL_URL = (
    "https://dados.transportes.gov.br/dataset/12686da0-3d71-4499-b432-"
    "d270f785c907/resource/453f37c0-f01a-4193-b7ac-7b0c38901be7/download/"
    "i_frota_por_uf_municipio_marca_e_modelo_ano_outubro_2026.zip"
)
TYPE_URL = (
    "https://www.gov.br/transportes/pt-br/assuntos/transito/"
    "conteudo-Senatran/frota-de-veiculos-2026-2/"
    "frota_por_municipio_e_tipo_outubro_2026.xlsx/@@download/file"
)

app = Flask(__name__)
app.config.update(TEMPLATES_AUTO_RELOAD=True, SEND_FILE_MAX_AGE_DEFAULT=0)
app.jinja_env.auto_reload = True
state = {"ready": False, "phase": "Aguardando inicialização", "error": None}
state_lock = threading.Lock()
read_con: duckdb.DuckDBPyConnection | None = None

MODEL_SEGMENTS = {
    "SUV": ["SUV", "CROSS", "SPORTAGE", "COMPASS", "TRACKER", "RENEGADE", "T-CROSS", "CRETA", "KICKS", "HR-V", "COROLLA CROSS", "TIGGO", "NIVUS"],
    "CAMINHONETE": ["CAMINHONETE", "PICK", "STRADA", "SAVEIRO", "RANGER", "HILUX", "S10", "MONTANA", "AMAROK", "FRONTIER"],
    "UTILITARIO": ["UTILIT", "VAN", "FURGAO", "FURGÃO", "MASTER", "DUCATO", "SPRINTER", "TRANSIT", "KANGOO", "DOBLO"],
    "MOTOCICLETA": ["MOTO", "CG ", "BIZ", "FACTOR", "XRE", "NXR", "TITAN", "POP 110", "YBR", "FAN"],
}

INVALID_SQL_LIST = "('SEM INFORMACAO','SEM INFORMACOES','SEM INFORMAÇÃO','SEM INFORMAÇÕES','NAO INFORMADO','NÃO INFORMADO','NAO IDENTIFICADO','NÃO IDENTIFICADO','IGNORADO','SEM DADOS')"
INVALID_BRAND_SQL_LIST = "('AUTOMOVEL','AUTOMÓVEL','MOTOCICLETA','CAMINHONETE','CAMIONETA','MOTONETA','CAMINHAO','CAMINHÃO','REBOQUE','SEMI-REBOQUE','SEMI REBOQUE','CAMINHAO TRATOR','CAMINHÃO TRATOR','MICROONIBUS','MICRO-ONIBUS','ONIBUS','ÔNIBUS','UTILITARIO','UTILITÁRIO','CICLOMOTOR')"
INVALID_BRAND_FILTER_SENTINEL = "__INVALID_BRAND_FILTER__"
INVALID_LABELS = {
    "SEM INFORMACAO",
    "SEM INFORMACOES",
    "SEM INFORMAÇÃO",
    "SEM INFORMAÇÕES",
    "NAO INFORMADO",
    "NÃO INFORMADO",
    "NAO IDENTIFICADO",
    "NÃO IDENTIFICADO",
    "IGNORADO",
    "SEM DADOS",
    "N/I",
    "NI",
}


def valid_dimension(column: str) -> str:
    return f"{column} <> '' AND {column} NOT IN {INVALID_SQL_LIST}"


def canonical_brand_expr() -> str:
    return "marca_norm"


DATA_NORM_VERSION = "3"
# In the source these are prefixes (import, trailer, semi-trailer); the manufacturer is the first token of the model.
BRAND_PREFIXES = "('IMP','SR','REB','REBOQUES')"
# The source uses abbreviations; these unify the same manufacturer.
BRAND_ALIASES = {
    "VW": "VOLKSWAGEN",
    "GM": "CHEVROLET",
    "CHEV": "CHEVROLET",
    "M.BENZ": "MERCEDES-BENZ",
    "MBENZ": "MERCEDES-BENZ",
    "MERCEDES": "MERCEDES-BENZ",
    "MERCEDES BENZ": "MERCEDES-BENZ",
    "MMC": "MITSUBISHI",
    "JTA": "SUZUKI",
    "JTA-SUZUKI": "SUZUKI",
    "LR": "LAND ROVER",
    "LAND": "LAND ROVER",
    "H-D": "HARLEY-DAVIDSON",
    "HARLEY": "HARLEY-DAVIDSON",
    "HARLEY DAVIDSON": "HARLEY-DAVIDSON",
    "CAOACHERY": "CAOA CHERY",
    "MOTO TRAXX": "TRAXX",
}
# The type spreadsheet uses UF codes while the brand/model file uses full names.
UF_NAMES = {
    "AC": "ACRE", "AL": "ALAGOAS", "AP": "AMAPA", "AM": "AMAZONAS", "BA": "BAHIA", "CE": "CEARA",
    "DF": "DISTRITO FEDERAL", "ES": "ESPIRITO SANTO", "GO": "GOIAS", "MA": "MARANHAO", "MT": "MATO GROSSO",
    "MS": "MATO GROSSO DO SUL", "MG": "MINAS GERAIS", "PA": "PARA", "PB": "PARAIBA", "PR": "PARANA",
    "PE": "PERNAMBUCO", "PI": "PIAUI", "RJ": "RIO DE JANEIRO", "RN": "RIO GRANDE DO NORTE",
    "RS": "RIO GRANDE DO SUL", "RO": "RONDONIA", "RR": "RORAIMA", "SC": "SANTA CATARINA", "SP": "SAO PAULO",
    "SE": "SERGIPE", "TO": "TOCANTINS",
}


def case_map_sql(column: str, mapping: dict[str, str]) -> tuple[str, list[str]]:
    when_sql = " ".join("WHEN ? THEN ?" for _ in mapping)
    placeholders = ",".join(["?"] * len(mapping))
    params = [value for pair in mapping.items() for value in pair]
    return f"SET {column} = CASE {column} {when_sql} END WHERE {column} IN ({placeholders})", [*params, *mapping.keys()]


def normalize_data(con: duckdb.DuckDBPyConnection) -> None:
    columns = con.execute("PRAGMA table_info('vehicles')").fetchall()
    names = {str(col[1]).lower() for col in columns}
    if "marca_norm" not in names:
        con.execute("ALTER TABLE vehicles ADD COLUMN marca_norm VARCHAR")
    con.execute("CREATE TABLE IF NOT EXISTS etl_meta(key VARCHAR PRIMARY KEY, value VARCHAR)")
    current = con.execute("SELECT value FROM etl_meta WHERE key = 'data_norm'").fetchone()
    if current and current[0] == DATA_NORM_VERSION:
        return
    set_phase("Padronizando marcas (ex.: VW → VOLKSWAGEN, GM/CHEV → CHEVROLET) e UFs…")
    con.execute(f"""
        UPDATE vehicles
        SET marca_norm = CASE
            WHEN marca IN {INVALID_SQL_LIST}
              OR marca IN {INVALID_BRAND_SQL_LIST}
              OR marca IN {BRAND_PREFIXES}
              OR length(trim(marca)) <= 1
            THEN upper(trim(regexp_extract(modelo, '([A-Z0-9][A-Z0-9.-]*)', 1)))
            ELSE marca
        END
    """)
    brand_sql, brand_params = case_map_sql("marca_norm", BRAND_ALIASES)
    con.execute(f"UPDATE vehicles {brand_sql}", brand_params)
    uf_sql, uf_params = case_map_sql("uf", UF_NAMES)
    con.execute(f"UPDATE vehicle_types {uf_sql}", uf_params)
    con.execute("INSERT OR REPLACE INTO etl_meta VALUES ('data_norm', ?)", [DATA_NORM_VERSION])


ROLLUP_VERSION = f"{DATA_NORM_VERSION}.1"
# Pre-aggregations of the 23 M-row base; sorted so brand/model filters can skip row groups.
ROLLUPS = {
    "vehicles_uf": "SELECT uf, marca_norm, modelo, ano_fabricacao, sum(qtd) AS qtd FROM vehicles GROUP BY ALL ORDER BY marca_norm, modelo, uf",
    "vehicles_city": "SELECT uf, municipio, marca_norm, ano_fabricacao, sum(qtd) AS qtd FROM vehicles GROUP BY ALL ORDER BY marca_norm, uf, municipio",
}


def build_rollups(con: duckdb.DuckDBPyConnection) -> None:
    current = con.execute("SELECT value FROM etl_meta WHERE key = 'rollup'").fetchone()
    existing = {row[0] for row in con.execute("SELECT table_name FROM information_schema.tables").fetchall()}
    if current and current[0] == ROLLUP_VERSION and set(ROLLUPS) <= existing:
        return
    set_phase("Pré-agregando a base para consultas rápidas (apenas uma vez)…")
    for name, sql in ROLLUPS.items():
        con.execute(f"CREATE OR REPLACE TABLE {name} AS {sql}")
    con.execute("INSERT OR REPLACE INTO etl_meta VALUES ('rollup', ?)", [ROLLUP_VERSION])


def source_table(filters: dict[str, list[str]], needs_municipio: bool = False, needs_modelo: bool = False) -> str:
    if not needs_municipio and not filters.get("municipio"):
        return "vehicles_uf"
    # The type filter is applied through keywords on modelo, which vehicles_city does not keep.
    if not needs_modelo and not filters.get("modelo") and not filters.get("tipo"):
        return "vehicles_city"
    return "vehicles"


def normalize_label(value) -> str:
    text = str(value or "").upper().strip().strip('"\'`')
    return " ".join(text.split())


def is_invalid_label(value, *, reject_single_char: bool = False) -> bool:
    label = normalize_label(value)
    if not label:
        return True
    if reject_single_char and len(label) <= 1:
        return True
    if label in INVALID_LABELS:
        return True
    return (
        label.startswith("SEM INFORM")
        or label.startswith("NAO INFORM")
        or label.startswith("NÃO INFORM")
    )


def aggregate_rank_rows(rows, *, reject_single_char: bool = False) -> list[tuple[str, float]]:
    totals: dict[str, float] = {}
    for name, value in rows:
        clean_name = normalize_label(name)
        if is_invalid_label(clean_name, reject_single_char=reject_single_char):
            continue
        totals[clean_name] = totals.get(clean_name, 0.0) + float(value or 0)
    return sorted(totals.items(), key=lambda item: item[1], reverse=True)


@app.after_request
def disable_browser_cache(response):
    response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
    response.headers["Pragma"] = "no-cache"
    response.headers["Expires"] = "0"
    return response

# State capital coordinates are used as the map anchors for UF-level totals.
UF_COORDS = {
    "ACRE": [-9.9754, -67.8249], "ALAGOAS": [-9.6498, -35.7089],
    "AMAPA": [0.0349, -51.0694], "AMAPA": [0.0349, -51.0694],
    "AMAZONAS": [-3.1190, -60.0217], "BAHIA": [-12.9777, -38.5016],
    "CEARA": [-3.7172, -38.5433], "DISTRITO FEDERAL": [-15.7939, -47.8828],
    "ESPIRITO SANTO": [-20.3155, -40.3128], "GOIAS": [-16.6869, -49.2648],
    "MARANHAO": [-2.5307, -44.3068], "MATO GROSSO": [-15.6014, -56.0979],
    "MATO GROSSO DO SUL": [-20.4697, -54.6201], "MINAS GERAIS": [-19.9167, -43.9345],
    "PARA": [-1.4558, -48.4902], "PARAIBA": [-7.1195, -34.8450],
    "PARANA": [-25.4284, -49.2733], "PERNAMBUCO": [-8.0476, -34.8770],
    "PIAUI": [-5.0892, -42.8016], "RIO DE JANEIRO": [-22.9068, -43.1729],
    "RIO GRANDE DO NORTE": [-5.7945, -35.2110], "RIO GRANDE DO SUL": [-30.0346, -51.2177],
    "RONDONIA": [-8.7612, -63.9004], "RORAIMA": [2.8235, -60.6758],
    "SANTA CATARINA": [-27.5954, -48.5480], "SAO PAULO": [-23.5505, -46.6333],
    "SERGIPE": [-10.9472, -37.0731], "TOCANTINS": [-10.1840, -48.3336],
}


def set_phase(phase: str) -> None:
    with state_lock:
        state["phase"] = phase


def download(url: str, path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(path.suffix + ".part")
    req = urllib.request.Request(url, headers={"User-Agent": "FrotaDashboard/1.0"})
    with urllib.request.urlopen(req, timeout=180) as response, temp.open("wb") as target:
        while True:
            block = response.read(1024 * 1024)
            if not block:
                break
            target.write(block)
    temp.replace(path)


def import_brand_model(con: duckdb.DuckDBPyConnection) -> None:
    set_phase("Baixando a base de marca e modelo de outubro de 2026…")
    if not ZIP_PATH.exists():
        download(BRAND_MODEL_URL, ZIP_PATH)
    set_phase("Extraindo e preparando a base de veículos…")
    with zipfile.ZipFile(ZIP_PATH) as archive:
        members = [name for name in archive.namelist() if name.lower().endswith((".txt", ".csv"))]
        if not members:
            raise RuntimeError("O arquivo oficial não contém um CSV/TXT reconhecível.")
        extracted = DATA_DIR / Path(members[0]).name
        if not extracted.exists():
            archive.extract(members[0], DATA_DIR)
            nested = DATA_DIR / members[0]
            if nested != extracted:
                nested.replace(extracted)
    csv_path = str(extracted).replace("'", "''")
    set_phase("Importando aproximadamente 1,2 GB de dados (primeira execução)…")
    con.execute("DROP TABLE IF EXISTS vehicles")
    con.execute(f"""
        CREATE TABLE vehicles AS
        SELECT
            upper(trim("UF")) AS uf,
            upper(trim("Município")) AS municipio,
            upper(trim(split_part("Marca Modelo", '/', 1))) AS marca,
            upper(trim(regexp_replace("Marca Modelo", '^[^/]*/', ''))) AS modelo,
            try_cast(trim("Ano Fabricação Veículo CRV") AS INTEGER) AS ano_fabricacao,
            try_cast(replace(trim("Qtd. Veículos"), ',', '.') AS DOUBLE) AS qtd
        FROM read_csv('{csv_path}', delim=';', header=true, encoding='utf-8',
            columns={{'UF':'VARCHAR','Município':'VARCHAR','Marca Modelo':'VARCHAR',
                     'Ano Fabricação Veículo CRV':'VARCHAR','Qtd. Veículos':'VARCHAR'}},
            ignore_errors=true)
        WHERE trim("Qtd. Veículos") <> ''
    """)
    extracted.unlink(missing_ok=True)


def import_types(con: duckdb.DuckDBPyConnection) -> None:
    set_phase("Baixando a tabela oficial de tipos de veículo…")
    if not TYPE_XLSX.exists():
        download(TYPE_URL, TYPE_XLSX)
    set_phase("Preparando a tabela de tipos por município…")
    workbook = load_workbook(TYPE_XLSX, read_only=True, data_only=True)
    sheet = workbook[workbook.sheetnames[0]]
    rows = sheet.iter_rows(values_only=True)
    next(rows, None)
    next(rows, None)
    headers = next(rows)
    columns = [str(x or "").strip().upper() for x in headers]
    # The source repeats the header on the following row; vehicle categories start after TOTAL.
    categories = columns[3:]
    con.execute("DROP TABLE IF EXISTS vehicle_types")
    con.execute("CREATE TABLE vehicle_types(uf VARCHAR, municipio VARCHAR, tipo VARCHAR, qtd DOUBLE)")
    batch: list[tuple[str, str, str, float]] = []
    for row in rows:
        if not row or str(row[0]).strip().upper() == "UF":
            continue
        uf, city = str(row[0] or "").strip().upper(), str(row[1] or "").strip().upper()
        if not uf or not city:
            continue
        for index, category in enumerate(categories, start=3):
            value = row[index] if index < len(row) else None
            try:
                amount = float(value or 0)
            except (TypeError, ValueError):
                amount = 0
            if category and amount:
                batch.append((uf, city, category, amount))
        if len(batch) >= 8000:
            con.executemany("INSERT INTO vehicle_types VALUES (?, ?, ?, ?)", batch)
            batch.clear()
    if batch:
        con.executemany("INSERT INTO vehicle_types VALUES (?, ?, ?, ?)", batch)
    workbook.close()


PARQUET_TABLES = ("vehicles", "vehicles_uf", "vehicles_city", "vehicle_types")


def attach_parquet(con: duckdb.DuckDBPyConnection) -> bool:
    files = {table: DATA_DIR / f"{table}.parquet" for table in PARQUET_TABLES}
    if not all(path.exists() for path in files.values()):
        return False
    set_phase("Carregando a base pré-processada (Parquet)…")
    for table, path in files.items():
        safe_path = path.as_posix().replace("'", "''")
        con.execute(f"CREATE OR REPLACE VIEW {table} AS SELECT * FROM read_parquet('{safe_path}')")
    # Parquet files are exported already normalized and rolled up.
    con.execute("CREATE TABLE IF NOT EXISTS etl_meta(key VARCHAR PRIMARY KEY, value VARCHAR)")
    con.execute("INSERT OR REPLACE INTO etl_meta VALUES ('data_norm', ?), ('rollup', ?)", [DATA_NORM_VERSION, ROLLUP_VERSION])
    return True


def initialize() -> None:
    try:
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        con = duckdb.connect(str(DB_PATH))
        has_vehicles = con.execute("SELECT count(*) FROM information_schema.tables WHERE table_name='vehicles'").fetchone()[0]
        has_types = con.execute("SELECT count(*) FROM information_schema.tables WHERE table_name='vehicle_types'").fetchone()[0]
        if has_vehicles or not attach_parquet(con):
            if not has_vehicles:
                import_brand_model(con)
            if not has_types:
                import_types(con)
            normalize_data(con)
            build_rollups(con)
        con.close()
        global read_con
        # Small hosts (e.g. Render Free, 512 MB) need an explicit cap; DuckDB spills the rest to disk.
        memory_limit = os.environ.get("DUCKDB_MEMORY_LIMIT", "").strip()
        config = {"memory_limit": memory_limit} if memory_limit else {}
        read_con = duckdb.connect(str(DB_PATH), read_only=True, config=config)
        warm_cache()
        with state_lock:
            state.update(ready=True, phase="Dados prontos", error=None)
    except Exception as exc:  # Keep the service alive so the status can explain the failure.
        with state_lock:
            state.update(ready=False, phase="Falha ao carregar os dados", error=str(exc))


def ensure_started() -> None:
    with state_lock:
        if state.get("started"):
            return
        state["started"] = True
    threading.Thread(target=initialize, daemon=True).start()


def request_values(key: str) -> list[str]:
    raw_values = request.args.getlist(key)
    values: list[str] = []
    for raw in raw_values:
        parts = [part for part in str(raw or "").split(",")]
        for part in parts:
            normalized = normalize_label(part)
            if normalized:
                values.append(normalized)
    unique: list[str] = []
    seen = set()
    for value in values:
        if value in seen:
            continue
        seen.add(value)
        unique.append(value)
    return unique


def filters_from_request() -> dict[str, list[str]]:
    filters = {key: request_values(key) for key in ("uf", "municipio", "marca", "modelo", "ano", "tipo")}
    clean_brands: list[str] = []
    for brand in filters.get("marca", []):
        if is_invalid_label(brand, reject_single_char=True):
            clean_brands.append(INVALID_BRAND_FILTER_SENTINEL)
            continue
        clean_brands.append(brand)
    filters["marca"] = clean_brands
    return filters


def in_clause(column: str, values: list) -> tuple[str, list]:
    if not values:
        return "", []
    placeholders = ",".join(["?"] * len(values))
    return f"{column} IN ({placeholders})", values


def where_clause(filters: dict[str, list[str]], type_only: bool = False) -> tuple[str, list]:
    clauses, params = [], []
    uf_values = filters.get("uf", [])
    if uf_values:
        uf_clause, uf_params = in_clause("uf", uf_values)
        clauses.append(uf_clause)
        params.extend(uf_params)
    municipio_values = filters.get("municipio", [])
    if municipio_values:
        municipio_clause, municipio_params = in_clause("municipio", municipio_values)
        clauses.append(municipio_clause)
        params.extend(municipio_params)
    if not type_only:
        brand_values = filters.get("marca", [])
        if brand_values:
            brand_clause, brand_params = in_clause(canonical_brand_expr(), brand_values)
            clauses.append(brand_clause)
            params.extend(brand_params)
        model_values = filters.get("modelo", [])
        if model_values:
            model_clause, model_params = in_clause("modelo", model_values)
            clauses.append(model_clause)
            params.extend(model_params)
        year_values = []
        for year_value in filters.get("ano", []):
            try:
                year_values.append(int(year_value))
            except ValueError:
                continue
        if year_values:
            year_clause, year_params = in_clause("ano_fabricacao", year_values)
            clauses.append(year_clause)
            params.extend(year_params)
    return (" WHERE " + " AND ".join(clauses) if clauses else "", params)


def append_condition(base_where: str, condition: str) -> str:
    if not condition:
        return base_where
    return base_where + ((" AND " if base_where else " WHERE ") + condition)


def model_segment_condition(filters: dict[str, list[str]]) -> tuple[str, list]:
    selected_types = filters.get("tipo", [])
    if not selected_types:
        return "", []
    keywords: list[str] = []
    seen = set()
    for selected in selected_types:
        for keyword in MODEL_SEGMENTS.get(selected, []):
            if keyword in seen:
                continue
            seen.add(keyword)
            keywords.append(keyword)
    if not keywords:
        return "", []
    condition = "(" + " OR ".join(["modelo LIKE ?" for _ in keywords]) + ")"
    params = [f"%{keyword}%" for keyword in keywords]
    return condition, params


def segment_label(filters: dict[str, list[str]]) -> str:
    selected_types = filters.get("tipo", [])
    return ", ".join(selected_types) if selected_types else "TODOS"


def run_query(sql: str, params: list = (), con: duckdb.DuckDBPyConnection | None = None):
    if con is not None:
        return con.execute(sql, params).fetchall()
    with read_cursor() as cur:
        return cur.execute(sql, params).fetchall()


def read_cursor() -> duckdb.DuckDBPyConnection:
    # One cursor per request on the shared connection lets requests run in parallel.
    if read_con is None:
        raise RuntimeError("Base de dados ainda não está pronta.")
    return read_con.cursor()


@app.get("/")
def index():
    ensure_started()
    return render_template("index.html")


@app.get("/api/status")
def api_status():
    ensure_started()
    with state_lock:
        return jsonify(state)


OPTION_FIELDS = ("marca", "modelo", "tipo", "uf", "municipio", "ano")
FACET_LIMIT = 5000
FACET_CONDITIONS = {
    "marca": ("marca_norm", f"{valid_dimension('marca_norm')} AND marca_norm NOT IN {INVALID_BRAND_SQL_LIST} AND length(trim(marca_norm)) > 1"),
    "modelo": ("modelo", valid_dimension("modelo")),
    "uf": ("uf", "uf <> ''"),
    "municipio": ("municipio", valid_dimension("municipio")),
    "ano": ("ano_fabricacao", "ano_fabricacao IS NOT NULL"),
}
CACHE_LIMIT = 256
# Cards pick their own Top N from these longer lists.
RANK_LIMIT = 50
DETAIL_PAGE_SIZE = 250
response_cache: OrderedDict[str, dict] = OrderedDict()
cache_lock = threading.Lock()


def vehicle_scope(filters: dict[str, list[str]]) -> tuple[str, list]:
    where, params = where_clause(filters)
    seg_clause, seg_params = model_segment_condition(filters)
    return append_condition(where, seg_clause), [*params, *seg_params]


def facet_items(con: duckdb.DuckDBPyConnection, field: str, filters: dict[str, list[str]]) -> list[dict]:
    # Each facet ignores its own filter so the user can widen a selection, as in Power BI slicers.
    scoped = {key: values for key, values in filters.items() if key != field}
    if field == "tipo":
        where, params = where_clause(scoped, type_only=True)
        sql = f"SELECT tipo, sum(qtd) FROM vehicle_types{append_condition(where, valid_dimension('tipo'))} GROUP BY 1"
    else:
        column, condition = FACET_CONDITIONS[field]
        where, params = vehicle_scope(scoped)
        table = source_table(scoped, needs_municipio=field == "municipio", needs_modelo=field == "modelo")
        sql = f"SELECT {column}, sum(qtd) FROM {table}{append_condition(where, condition)} GROUP BY 1 ORDER BY 2 DESC LIMIT {FACET_LIMIT}"
    rows = run_query(sql, params, con=con)
    return [{"name": name, "count": round(value)} for name, value in aggregate_rank_rows(rows, reject_single_char=field == "marca")]


def build_options(filters: dict[str, list[str]]) -> dict[str, list[dict]]:
    with read_cursor() as con:
        return {field: facet_items(con, field, filters) for field in OPTION_FIELDS}


def cache_key(kind: str, filters: dict[str, list[str]], *flags: str) -> str:
    normalized = {key: sorted(values) for key, values in filters.items()}
    return json.dumps([kind, normalized, *flags], ensure_ascii=False, sort_keys=True)


def cache_get(key: str) -> dict | None:
    with cache_lock:
        value = response_cache.get(key)
        if value is not None:
            response_cache.move_to_end(key)
        return value


def cache_put(key: str, value: dict) -> None:
    with cache_lock:
        response_cache[key] = value
        response_cache.move_to_end(key)
        while len(response_cache) > CACHE_LIMIT:
            response_cache.popitem(last=False)


@app.get("/api/options")
def api_options():
    if not state["ready"]:
        return jsonify({"ready": False})
    filters = filters_from_request()
    return jsonify({"ready": True, "options": cached_options(filters)})


@app.get("/api/dashboard")
def api_dashboard():
    if not state["ready"]:
        return jsonify({"ready": False})
    f = filters_from_request()
    include_details = request.args.get("includeDetalhes", "").strip() == "1"
    include_comparator = request.args.get("includeComparador", "").strip() == "1"
    try:
        details_page = max(0, int(request.args.get("detalhesPagina", "0")))
    except ValueError:
        details_page = 0
    return jsonify(cached_dashboard(f, include_details, include_comparator, details_page))


def cached_dashboard(f: dict[str, list[str]], include_details: bool, include_comparator: bool, details_page: int = 0) -> dict:
    cache_id = cache_key("dashboard", f, str(include_details), str(include_comparator), str(details_page))
    payload = cache_get(cache_id)
    if payload is None:
        payload = build_dashboard(f, include_details, include_comparator, details_page)
        cache_put(cache_id, payload)
    return payload


def build_dashboard(f: dict[str, list[str]], include_details: bool, include_comparator: bool, details_page: int = 0) -> dict:
    wc, params = where_clause(f)
    type_wc, type_params = where_clause(f, type_only=True)
    seg_clause, seg_params = model_segment_condition(f)
    vw = append_condition(wc, seg_clause)
    vw_params = [*params, *seg_params]
    src = source_table(f)
    model_src = source_table(f, needs_modelo=True)
    city_src = source_table(f, needs_municipio=True)

    with read_cursor() as con:
        total = run_query(f"SELECT coalesce(sum(qtd),0) FROM {src}{vw}", vw_params, con=con)[0][0]
        brand_wc = append_condition(vw, valid_dimension("modelo"))
        model_wc = append_condition(vw, valid_dimension("modelo"))
        city_wc = append_condition(vw, valid_dimension("municipio"))
        brand = run_query(f"""
            SELECT marca_norm, sum(qtd)
            FROM {model_src}{append_condition(brand_wc, valid_dimension('marca_norm'))}
              AND marca_norm NOT IN {INVALID_BRAND_SQL_LIST}
            GROUP BY 1
            ORDER BY 2 DESC
            LIMIT {RANK_LIMIT}
        """, vw_params, con=con)
        model = run_query(f"SELECT modelo, sum(qtd) FROM {model_src}{model_wc} GROUP BY 1 ORDER BY 2 DESC LIMIT {RANK_LIMIT}", vw_params, con=con)
        cities = run_query(f"SELECT municipio, sum(qtd) FROM {city_src}{city_wc} GROUP BY 1 ORDER BY 2 DESC LIMIT {RANK_LIMIT}", vw_params, con=con)
        states = run_query(f"SELECT uf, sum(qtd) FROM {src}{vw} GROUP BY 1 ORDER BY 2 DESC", vw_params, con=con)
        details = []
        details_total = 0
        if include_details:
            details_wc = append_condition(vw, valid_dimension('modelo'))
            details_wc = append_condition(details_wc, valid_dimension('marca_norm'))
            details_wc = append_condition(details_wc, f"marca_norm NOT IN {INVALID_BRAND_SQL_LIST} AND length(trim(marca_norm)) > 1")
            for column in ('marca_norm', 'modelo'):
                details_wc = append_condition(details_wc, f"{column} NOT IN ('N/I','NI') AND NOT starts_with({column}, 'SEM INFORM') AND NOT starts_with({column}, 'NAO INFORM') AND NOT starts_with({column}, 'NÃO INFORM')")
            details = run_query(f"""
                SELECT ano_fabricacao, marca_norm, modelo, sum(qtd)
                     , count(*) OVER () AS total
                FROM {model_src}{details_wc}
                GROUP BY 1,2,3
                ORDER BY 4 DESC, 1 NULLS LAST, 2, 3
                LIMIT {DETAIL_PAGE_SIZE} OFFSET ?
            """, [*vw_params, details_page * DETAIL_PAGE_SIZE], con=con)
            details_total = int(details[0][4]) if details else 0
        top_states = states[:5]
        year_wc = append_condition(vw, "ano_fabricacao IS NOT NULL")
        top_years = run_query(f"SELECT ano_fabricacao, sum(qtd) FROM {src}{year_wc} GROUP BY 1 ORDER BY 2 DESC LIMIT {RANK_LIMIT}", vw_params, con=con)
        common = []
        if include_details:
            common_wc = append_condition(append_condition(vw, valid_dimension('modelo')), valid_dimension('marca_norm'))
            common = run_query(f"""
                SELECT uf, marca_norm, modelo, qtd FROM (
                    SELECT uf, marca_norm, modelo, sum(qtd) AS qtd,
                           row_number() OVER(PARTITION BY uf ORDER BY sum(qtd) DESC, marca_norm, modelo) AS rn
                    FROM {model_src}{common_wc}
                      AND marca_norm NOT IN {INVALID_BRAND_SQL_LIST}
                    GROUP BY uf, marca_norm, modelo
                ) WHERE rn=1 ORDER BY uf
            """, vw_params, con=con)

        type_names = f.get("tipo", [])
        has_type_scope = bool(f.get("uf") or f.get("municipio"))
        if has_type_scope:
            if type_names:
                placeholders = ",".join(["?"] * len(type_names))
                type_wc = append_condition(type_wc, f"tipo IN ({placeholders})")
                type_params = [*type_params, *type_names]
            types = run_query(f"SELECT tipo, sum(qtd) FROM vehicle_types{type_wc} GROUP BY 1 ORDER BY 2 DESC", type_params, con=con)
        else:
            types = []
        comparator_rows = []
        if include_comparator:
            comparator_where = append_condition(vw, valid_dimension("modelo"))
            comparator_rows = run_query(f"""
                WITH base AS (
                    SELECT {canonical_brand_expr()} AS marca_ref, modelo, sum(qtd) AS qtd
                    FROM {model_src}{comparator_where}
                    GROUP BY 1,2
                ),
                clean AS (
                    SELECT marca_ref, modelo, qtd
                    FROM base
                    WHERE marca_ref <> ''
                      AND marca_ref NOT IN {INVALID_SQL_LIST}
                      AND marca_ref NOT IN {INVALID_BRAND_SQL_LIST}
                      AND NOT regexp_matches(marca_ref, '^[0-9]+$')
                ),
                brand_totals AS (
                    SELECT marca_ref, sum(qtd) AS total_qtd
                    FROM clean
                    GROUP BY 1
                ),
                top_model AS (
                    SELECT marca_ref, modelo, qtd,
                           row_number() OVER (PARTITION BY marca_ref ORDER BY qtd DESC, modelo) AS rn
                    FROM clean
                )
                SELECT bt.marca_ref, bt.total_qtd, tm.modelo
                FROM brand_totals bt
                LEFT JOIN top_model tm ON tm.marca_ref = bt.marca_ref AND tm.rn = 1
                ORDER BY bt.total_qtd DESC
                LIMIT {RANK_LIMIT}
            """, vw_params, con=con)
    brand = aggregate_rank_rows(brand, reject_single_char=True)
    model = aggregate_rank_rows(model)
    cities = aggregate_rank_rows(cities)

    details_map: dict[tuple[int | None, str, str], float] = {}
    for year, row_brand, row_model, qty, _ in details:
        clean_brand = normalize_label(row_brand)
        clean_model = normalize_label(row_model)
        if is_invalid_label(clean_brand, reject_single_char=True) or is_invalid_label(clean_model):
            continue
        key = (year, clean_brand, clean_model)
        details_map[key] = details_map.get(key, 0.0) + float(qty or 0)
    details_clean = sorted(details_map.items(), key=lambda item: item[1], reverse=True)

    common_clean = []
    for uf, row_brand, row_model, qty in common:
        clean_brand = normalize_label(row_brand)
        clean_model = normalize_label(row_model)
        if is_invalid_label(clean_brand, reject_single_char=True) or is_invalid_label(clean_model):
            continue
        common_clean.append((normalize_label(uf), clean_brand, clean_model, float(qty or 0)))

    comparator_map: dict[str, dict[str, float | str]] = {}
    for brand_name, value, model_name in comparator_rows:
        clean_brand = normalize_label(brand_name)
        clean_model = normalize_label(model_name) or "—"
        if is_invalid_label(clean_brand, reject_single_char=True):
            continue
        current = comparator_map.get(clean_brand)
        if not current:
            comparator_map[clean_brand] = {"value": float(value or 0), "model": clean_model}
            continue
        current["value"] = float(current["value"] or 0) + float(value or 0)

    comparator_sorted = sorted(comparator_map.items(), key=lambda item: float(item[1]["value"] or 0), reverse=True)[:RANK_LIMIT]
    comparator_total = sum(float(item[1]["value"] or 0) for item in comparator_sorted)
    comparator = []
    for name, payload in comparator_sorted:
        value = float(payload["value"] or 0)
        comparator.append({
            "name": name,
            "value": value,
            "model": payload["model"],
            "share": round((value / comparator_total) * 100, 2) if comparator_total else 0,
        })
    payload = {
        "ready": True, "total": total,
        "marca": [{"name": r[0], "value": r[1]} for r in brand],
        "modelo": [{"name": r[0], "value": r[1]} for r in model],
        "municipio": [{"name": r[0], "value": r[1]} for r in cities],
        "uf": [{"name": normalize_label(r[0]), "value": r[1], "coords": UF_COORDS.get(normalize_label(r[0]))} for r in states],
        "topEstados": [{"name": r[0], "value": r[1]} for r in top_states],
        "anos": [{"name": str(r[0]), "value": r[1]} for r in top_years],
        "tipos": [{"name": r[0], "value": r[1]} for r in types],
        "detalhes": [{"ano": row[0][0], "marca": row[0][1], "modelo": row[0][2], "qtd": row[1]} for row in details_clean],
        "detalhesTotal": details_total,
        "detalhesPagina": details_page,
        "detalhesPorPagina": DETAIL_PAGE_SIZE,
        "modeloPorUf": [{"uf": r[0], "marca": r[1], "modelo": r[2], "qtd": r[3]} for r in common_clean],
        "totalTipos": sum(float(r[1] or 0) for r in types),
        "comparador": {
            "segmento": segment_label(f),
            "marcas": comparator,
            "total": comparator_total,
        },
    }
    return payload


REF_YEAR = 2026
REF_MONTH = 10
MIN_YEAR = 1900
TIMELINE_FROM = 1900
RECENT_YEARS = 5
SHARE_WINDOW = REF_YEAR - MIN_YEAR + 1
LEADER_COUNT = 6
RIVAL_COUNT = 50
MIX_UF_COUNT = 27
TYPE_GROUPS = {
    "AUTOMOVEL": "Automóveis",
    "CAMINHONETE": "Comerciais leves",
    "CAMIONETA": "Comerciais leves",
    "UTILITARIO": "Comerciais leves",
    "MOTOCICLETA": "Duas rodas",
    "MOTONETA": "Duas rodas",
    "CICLOMOTOR": "Duas rodas",
    "TRICICLO": "Duas rodas",
    "SIDE-CAR": "Duas rodas",
    "QUADRICICLO": "Duas rodas",
    "CAMINHAO": "Pesados",
    "CAMINHAO TRATOR": "Pesados",
    "ONIBUS": "Pesados",
    "MICRO-ONIBUS": "Pesados",
    "REBOQUE": "Rebocados",
    "SEMI-REBOQUE": "Rebocados",
}
TYPE_GROUP_ORDER = ["Automóveis", "Comerciais leves", "Duas rodas", "Pesados", "Rebocados", "Outros"]
AGE_BUCKETS = [("0 a 3 anos", 0, 3), ("4 a 10 anos", 4, 10), ("11 a 20 anos", 11, 20), ("21 a 30 anos", 21, 30), ("Mais de 30 anos", 31, None)]


def fmt_compact(value: float) -> str:
    if abs(value) >= 1e6:
        return f"{value / 1e6:.1f} mi".replace(".", ",")
    if abs(value) >= 1e3:
        return f"{value / 1e3:.0f} mil"
    return f"{value:.0f}"


def fmt_pct(value: float, signed: bool = False) -> str:
    text = f"{value:+.1f}" if signed else f"{value:.1f}"
    return text.replace(".", ",") + "%"


def fmt_pp(value: float) -> str:
    return f"{value:+.1f}".replace(".", ",") + " p.p."


def growth(current: float, previous: float) -> float | None:
    return (current / previous - 1) * 100 if previous else None


def share(part: float, whole: float) -> float:
    return part / whole * 100 if whole else 0.0


def concentration_level(hhi: float) -> str:
    if hhi < 1500:
        return "baixa"
    if hhi <= 2500:
        return "moderada"
    return "alta"


def momentum(delta: float) -> str:
    if delta >= 0.5:
        return "Ganhando"
    if delta <= -0.5:
        return "Perdendo"
    return "Estável"


def build_analysis(f: dict[str, list[str]]) -> dict:
    scope, params = vehicle_scope(f)
    recent_from = REF_YEAR - RECENT_YEARS + 1
    share_from = REF_YEAR - SHARE_WINDOW + 1
    year_ok = f"ano_fabricacao BETWEEN {MIN_YEAR} AND {REF_YEAR}"
    brand_ok = f"{valid_dimension('marca_norm')} AND marca_norm NOT IN {INVALID_BRAND_SQL_LIST} AND length(marca_norm) > 1"
    type_where, type_params = where_clause(f, type_only=True)
    if f.get("tipo"):
        tipo_clause, tipo_params = in_clause("tipo", f["tipo"])
        type_where = append_condition(type_where, tipo_clause)
        type_params = [*type_params, *tipo_params]
    type_where = append_condition(type_where, valid_dimension("tipo"))
    src = source_table(f)

    with read_cursor() as con:
        total = run_query(f"SELECT coalesce(sum(qtd), 0) FROM {src}{scope}", params, con=con)[0][0]
        year_rows = run_query(
            f"SELECT ano_fabricacao, sum(qtd) FROM {src}{append_condition(scope, year_ok)} GROUP BY 1",
            params, con=con,
        )
        brand_rows = run_query(f"""
            SELECT marca_norm,
                   sum(qtd),
                   coalesce(sum(qtd) FILTER (WHERE ano_fabricacao BETWEEN {recent_from} AND {REF_YEAR}), 0),
                   coalesce(sum(qtd * ({REF_YEAR} - ano_fabricacao)) FILTER (WHERE {year_ok}), 0),
                   coalesce(sum(qtd) FILTER (WHERE {year_ok}), 0)
            FROM {src}{append_condition(scope, brand_ok)}
            GROUP BY 1
        """, params, con=con)
        leaders = sorted(
            ((normalize_label(row[0]), float(row[2] or 0)) for row in brand_rows
             if not is_invalid_label(row[0], reject_single_char=True)),
            key=lambda item: item[1], reverse=True,
        )[:LEADER_COUNT]
        leader_names = [name for name, recent in leaders if recent > 0]
        brand_year_rows = []
        if leader_names:
            leader_clause, leader_params = in_clause("marca_norm", leader_names)
            window = f"ano_fabricacao BETWEEN {share_from} AND {REF_YEAR}"
            brand_year_rows = run_query(
                f"SELECT ano_fabricacao, marca_norm, sum(qtd) FROM {src}"
                f"{append_condition(append_condition(scope, leader_clause), window)} GROUP BY 1, 2",
                [*params, *leader_params], con=con,
            )
        type_rows = run_query(f"SELECT uf, tipo, sum(qtd) FROM vehicle_types{type_where} GROUP BY 1, 2", type_params, con=con)

    # Timeline and trend: fleet still in circulation grouped by manufacturing year.
    years = {int(year): float(qty or 0) for year, qty in year_rows if year is not None}
    dated_total = sum(years.values())
    timeline = []
    previous = None
    first_year = max(TIMELINE_FROM, min(years)) if years else REF_YEAR
    # Tiny bases produce meaningless percentages (e.g. 1 -> 3 = +200%).
    min_base = max(years.values(), default=0) * 0.01
    for year in range(first_year, REF_YEAR + 1):
        qty = years.get(year, 0.0)
        partial = year == REF_YEAR
        yoy = None if partial or not previous or previous < min_base else growth(qty, previous)
        timeline.append({"ano": year, "qtd": qty, "yoy": yoy, "parcial": partial})
        previous = qty

    last_full = REF_YEAR - 1
    avg_age = sum((REF_YEAR - year) * qty for year, qty in years.items()) / dated_total if dated_total else None
    young_share = share(sum(qty for year, qty in years.items() if year >= recent_from), dated_total)
    yoy_last = growth(years.get(last_full, 0.0), years.get(last_full - 1, 0.0))
    base_cagr = years.get(last_full - 5, 0.0)
    cagr = ((years.get(last_full, 0.0) / base_cagr) ** (1 / 5) - 1) * 100 if base_cagr and years.get(last_full) else None
    pace = growth(years.get(REF_YEAR, 0.0) * 12 / REF_MONTH, years.get(last_full, 0.0))
    peak_year = max(years, key=years.get) if years else None

    ages = []
    for label, low, high in AGE_BUCKETS:
        qty = sum(value for year, value in years.items() if REF_YEAR - year >= low and (high is None or REF_YEAR - year <= high))
        ages.append({"name": label, "value": qty, "share": share(qty, dated_total)})

    # Competition: share of the whole fleet vs share among recent vintages (proxy for recent sales).
    brands: dict[str, dict[str, float]] = {}
    for name, qty, recent, age_sum, dated in brand_rows:
        label = normalize_label(name)
        if is_invalid_label(label, reject_single_char=True):
            continue
        entry = brands.setdefault(label, {"total": 0.0, "recent": 0.0, "age_sum": 0.0, "dated": 0.0})
        entry["total"] += float(qty or 0)
        entry["recent"] += float(recent or 0)
        entry["age_sum"] += float(age_sum or 0)
        entry["dated"] += float(dated or 0)
    brand_total = sum(entry["total"] for entry in brands.values())
    recent_total = sum(entry["recent"] for entry in brands.values())
    rivals = []
    for label, entry in brands.items():
        fleet_share = share(entry["total"], brand_total)
        recent_share = share(entry["recent"], recent_total)
        delta = recent_share - fleet_share if recent_total else 0.0
        rivals.append({
            "name": label,
            "total": entry["total"],
            "recente": entry["recent"],
            "share": fleet_share,
            "shareRecente": recent_share,
            "delta": delta,
            "idade": entry["age_sum"] / entry["dated"] if entry["dated"] else None,
            "momento": momentum(delta),
        })
    rivals.sort(key=lambda row: row["total"], reverse=True)
    hhi = sum(row["share"] ** 2 for row in rivals)
    hhi_recent = sum(row["shareRecente"] ** 2 for row in rivals)
    cr4 = sum(row["share"] for row in rivals[:4])
    cr4_recent = sum(sorted((row["shareRecente"] for row in rivals), reverse=True)[:4])
    relevant = [row for row in rivals if row["share"] >= 0.5 or row["shareRecente"] >= 0.5]
    gainers = [row for row in sorted(relevant, key=lambda row: row["delta"], reverse=True) if row["delta"] > 0][:3]
    losers = [row for row in sorted(relevant, key=lambda row: row["delta"]) if row["delta"] < 0][:3]
    recent_leader = max(rivals, key=lambda row: row["recente"]) if rivals and recent_total else None

    share_years = list(range(share_from, REF_YEAR + 1))
    series = {name: [0.0] * len(share_years) for name in leader_names}
    for year, name, qty in brand_year_rows:
        label = normalize_label(name)
        if label in series and year is not None and share_from <= int(year) <= REF_YEAR:
            series[label][int(year) - share_from] += float(qty or 0)
    share_series = [
        {"name": name, "values": [round(share(qty, years.get(year, 0.0)), 2) if years.get(year) else None for year, qty in zip(share_years, values)]}
        for name, values in series.items()
    ]

    # Vehicle types: official table only supports UF/município (and type) filters.
    type_totals: dict[str, float] = {}
    group_totals = {group: 0.0 for group in TYPE_GROUP_ORDER}
    uf_groups: dict[str, dict[str, float]] = {}
    for uf, tipo, qty in type_rows:
        label, value = normalize_label(tipo), float(qty or 0)
        group = TYPE_GROUPS.get(label, "Outros")
        type_totals[label] = type_totals.get(label, 0.0) + value
        group_totals[group] += value
        uf_label = normalize_label(uf)
        if uf_label in UF_COORDS:
            bucket = uf_groups.setdefault(uf_label, {name: 0.0 for name in TYPE_GROUP_ORDER})
            bucket[group] += value
    types_total = sum(type_totals.values())
    top_ufs = sorted(uf_groups, key=lambda uf: sum(uf_groups[uf].values()), reverse=True)[:MIX_UF_COUNT]
    mix_groups = [group for group in TYPE_GROUP_ORDER if any(uf_groups[uf][group] for uf in top_ufs)]
    mix_series = [
        {"name": group, "values": [round(share(uf_groups[uf][group], sum(uf_groups[uf].values())), 2) for uf in top_ufs]}
        for group in mix_groups
    ]
    two_wheel = {uf: share(groups["Duas rodas"], sum(groups.values())) for uf, groups in uf_groups.items() if sum(groups.values())}

    insights = []
    if avg_age is not None:
        insights.append(f"Idade média da frota: {avg_age:.1f} anos".replace(".", ",")
                        + f"; {fmt_pct(young_share)} dos veículos foram fabricados nos últimos {RECENT_YEARS} anos.")
    if peak_year is not None:
        insights.append(f"Pico da linha do tempo em {peak_year}: {fmt_compact(years[peak_year])} veículos desse ano ainda estão registrados.")
    if yoy_last is not None:
        text = f"Safra {last_full} {'cresceu' if yoy_last >= 0 else 'recuou'} {fmt_pct(abs(yoy_last))} sobre {last_full - 1}"
        if pace is not None:
            text += f"; o ritmo de {REF_YEAR} (anualizado até {REF_MONTH:02d}/{REF_YEAR}) indica {fmt_pct(pace, signed=True)}"
        insights.append(text + ".")
    has_competition = len(rivals) > 1
    if has_competition:
        text = f"{rivals[0]['name']} lidera a frota com {fmt_pct(rivals[0]['share'])}"
        if recent_leader:
            text += f"; entre os fabricados desde {recent_from}, a líder é {recent_leader['name']} com {fmt_pct(recent_leader['shareRecente'])}"
        insights.append(text + ".")
    if has_competition and gainers:
        insights.append("Ganham participação recente: " + ", ".join(f"{row['name']} ({fmt_pp(row['delta'])})" for row in gainers) + ".")
    if has_competition and losers:
        insights.append("Perdem participação recente: " + ", ".join(f"{row['name']} ({fmt_pp(row['delta'])})" for row in losers) + ".")
    if has_competition and recent_total:
        insights.append(f"Concentração {concentration_level(hhi_recent)} nos veículos recentes: HHI {hhi_recent:.0f}; as 4 maiores somam {fmt_pct(cr4_recent)}.")
    if types_total:
        main_group = max(group_totals, key=group_totals.get)
        text = f"{main_group} representam {fmt_pct(share(group_totals[main_group], types_total))} da frota por tipo"
        if len(two_wheel) > 1:
            top_uf = max(two_wheel, key=two_wheel.get)
            text += f"; {top_uf.title()} tem a maior fatia de duas rodas ({fmt_pct(two_wheel[top_uf])})"
        insights.append(text + ".")

    return {
        "ready": True,
        "referencia": {"ano": REF_YEAR, "mes": REF_MONTH, "recenteDesde": recent_from},
        "kpis": {
            "total": float(total or 0),
            "totalDatado": dated_total,
            "coberturaAno": share(dated_total, float(total or 0)),
            "idadeMedia": avg_age,
            "ateCincoAnos": young_share,
            "ultimoAno": last_full,
            "variacaoUltimoAno": yoy_last,
            "cagr5": cagr,
            "ritmoAnoAtual": pace,
            "anoPico": peak_year,
        },
        "insights": insights,
        "timeline": timeline,
        "idades": ages,
        "participacao": {"anos": share_years, "series": share_series},
        "concorrencia": {
            "hhi": hhi,
            "hhiRecente": hhi_recent,
            "cr4": cr4,
            "cr4Recente": cr4_recent,
            "nivel": concentration_level(hhi_recent if recent_total else hhi),
            "marcas": rivals[:RIVAL_COUNT],
            "totalMarcas": len(rivals),
            "ganhadores": [{"name": row["name"], "delta": row["delta"]} for row in gainers],
            "perdedores": [{"name": row["name"], "delta": row["delta"]} for row in losers],
        },
        "tipos": {
            "total": types_total,
            "itens": [{"name": name, "value": value, "share": share(value, types_total)}
                      for name, value in sorted(type_totals.items(), key=lambda item: item[1], reverse=True)],
            "grupos": [{"name": group, "value": group_totals[group]} for group in TYPE_GROUP_ORDER if group_totals[group]],
            "mixUf": {"ufs": top_ufs, "series": mix_series},
        },
    }


@app.get("/api/analise")
def api_analise():
    if not state["ready"]:
        return jsonify({"ready": False})
    filters = filters_from_request()
    return jsonify(cached_analysis(filters))


def cached_analysis(filters: dict[str, list[str]]) -> dict:
    key = cache_key("analise", filters)
    payload = cache_get(key)
    if payload is None:
        payload = build_analysis(filters)
        cache_put(key, payload)
    return payload


def cached_options(filters: dict[str, list[str]]) -> dict:
    key = cache_key("options", filters)
    options = cache_get(key)
    if options is None:
        options = build_options(filters)
        cache_put(key, options)
    return options


def warm_cache() -> None:
    # Pre-compute the unfiltered views so the first visit to each tab is instant.
    empty = {key: [] for key in ("uf", "municipio", "marca", "modelo", "ano", "tipo")}
    try:
        cached_options(empty)
        cached_dashboard(empty, True, False)
        cached_dashboard(empty, False, True)
        cached_analysis(empty)
    except Exception:  # Warm-up is best effort; requests compute on demand.
        pass


if __name__ == "__main__":
    app.run(host="127.0.0.1", port=int(os.environ.get("PORT", "8000")), debug=False)
