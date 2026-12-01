# Iniciar.ps1
# Script seguro: verifica y arranca toda la infraestructura de SHelpDesk.
# Por defecto NO borra nada; usa -ResetDb para recrear la base de datos.
#   PostgreSQL (pgvector) + Ollama + n8n + Backend FastAPI + Streamlit
# Además monta la base de datos completa si no existe:
#   esquema (db_logic.sql) + rol de app (helpdesk_app) + usuarios de prueba (seed_usuarios.sql)
#   + datos de demostración (seed_datos_demo.sql: tickets resueltos y de balanceo)
#
# Reset opcional de la base de datos:
#   .\Iniciar.ps1 -ResetDb
#   Borra Postgres (helpdesk_db + n8n_db), adjuntos y respaldos. Conserva los
#   modelos de Ollama y la configuración local/clave de n8n (n8n_data).

param(
    [switch]$ResetDb
)

$ErrorActionPreference = "Stop"
$ProjectRoot = $PSScriptRoot
$ComposeFile = Join-Path $ProjectRoot "docker\docker-compose.yml"
$EnvFile = Join-Path $ProjectRoot ".env"

function Invoke-DockerQuiet {
    $prevEap = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try {
        docker @args *> $null
        return $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $prevEap
    }
}

Write-Host "`n🚀 Iniciando HelpDesk (Contenedores + Backend)..." -ForegroundColor Cyan

# ============================================
# 0. REQUISITOS PREVIOS (Docker + .env)
# ============================================
if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
    Write-Host " Docker no está instalado o no está en el PATH." -ForegroundColor Red
    exit 1
}

$dockerOk = ((Invoke-DockerQuiet info) -eq 0)
if (-not $dockerOk) {
    Write-Host " El demonio de Docker no está corriendo. Abre Docker Desktop e inténtalo de nuevo." -ForegroundColor Red
    exit 1
}

# Plugin docker compose (v2)
if ((Invoke-DockerQuiet compose version) -ne 0) {
    Write-Host " No se encontró el plugin 'docker compose' (v2). Instálalo y vuelve a intentarlo." -ForegroundColor Red
    exit 1
}

if (-not (Test-Path $ComposeFile)) {
    Write-Host " No se encontró el compose en: $ComposeFile" -ForegroundColor Red
    exit 1
}

if (-not (Test-Path $EnvFile)) {
    Write-Host " No se encontró el archivo .env en: $EnvFile" -ForegroundColor Red
    Write-Host "   Es obligatorio: contiene las credenciales (POSTGRES_*, JWT_SECRET_KEY, N8N_*)." -ForegroundColor Yellow
    exit 1
}

# docker compose solo auto-carga .env desde el directorio del compose (docker/),
# pero el .env vive en la raíz: se pasa SIEMPRE con --env-file.

$envContent = Get-Content $EnvFile -Raw
$requiredVars = @("POSTGRES_USER", "POSTGRES_PASSWORD", "POSTGRES_DB",
                  "APP_DB_USER", "APP_DB_PASSWORD", "AI_CALLBACK_KEY",
                  "JWT_SECRET_KEY")
$faltan = $requiredVars | Where-Object { $envContent -notmatch "(?m)^\s*$_\s*=" }
if ($faltan) {
    Write-Host " Faltan variables obligatorias en .env: $($faltan -join ', ')" -ForegroundColor Red
    exit 1
}

# Usuario de PostgreSQL leído del .env (por si no es 'postgres')
$PgUser = "postgres"
if ($envContent -match "(?m)^\s*POSTGRES_USER\s*=\s*(.+?)\s*$") { $PgUser = $Matches[1] }

# ============================================
# 0.5 RESET OPCIONAL DE LA BASE DE DATOS
#     -ResetDb elimina los datos de la app (Postgres + adjuntos + respaldos).
#     Conserva ollama_data (modelos IA) y n8n_data (config local/clave de n8n);
#     n8n_db se recrea dentro de Postgres.
# ============================================
if ($ResetDb) {
    Write-Host "`n🧨 Reset de base de datos solicitado..." -ForegroundColor Yellow
    docker compose -f $ComposeFile --env-file $EnvFile down --remove-orphans
    if ($LASTEXITCODE -ne 0) {
        Write-Host " Error deteniendo los contenedores para el reset" -ForegroundColor Red
        exit 1
    }
    foreach ($vol in @("shelpdeskmicrosoft_postgres_data",
                       "shelpdeskmicrosoft_db_backups",
                       "shelpdeskmicrosoft_adjuntos_data")) {
        Invoke-DockerQuiet volume rm $vol | Out-Null
    }
    Write-Host "✅ Datos de la app eliminados (Postgres, adjuntos y respaldos)" -ForegroundColor Green
}

# ============================================
# 1. DOCKER COMPOSE - Levantar servicios base
# ============================================
Write-Host "`n🐳 Levantando servicios base (postgres, ollama)..." -ForegroundColor Cyan
# Solo servicios base: n8n/backend/streamlit se levantan DESPUÉS de configurar la BD.
docker compose -f $ComposeFile --env-file $EnvFile up -d postgres ollama
if ($LASTEXITCODE -ne 0) {
    Write-Host " Error al iniciar los contenedores base" -ForegroundColor Red
    exit 1
}

# ============================================
# 2. Esperar a que PostgreSQL esté listo
# ============================================
Write-Host "`n⏳ Esperando a que PostgreSQL esté disponible..." -ForegroundColor Yellow
$maxAttempts = 30
$attempt = 0
$pgReady = $false

while (-not $pgReady -and $attempt -lt $maxAttempts) {
    $attempt++
    Start-Sleep -Seconds 2

    if ((Invoke-DockerQuiet exec helpdesk-db pg_isready -U $PgUser) -eq 0) {
        $pgReady = $true
        break
    }

    Write-Host "   Intento $attempt/$maxAttempts - PostgreSQL aún no está listo..." -ForegroundColor DarkGray
}

if (-not $pgReady) {
    Write-Host "`n PostgreSQL no respondió después de $($maxAttempts * 2) segundos" -ForegroundColor Red
    Write-Host "📋 Revisa los logs con: docker logs helpdesk-db" -ForegroundColor Yellow
    exit 1
}

Write-Host "`n✅ PostgreSQL está listo y aceptando conexiones" -ForegroundColor Green

# Mostrar estado de contenedores
Write-Host "`n📊 Estado de los servicios Docker:" -ForegroundColor Cyan
docker compose -f $ComposeFile --env-file $EnvFile ps --format "table {{.Name}}`t{{.Status}}`t{{.Ports}}"

# Variables de la BD de la aplicación (leídas del .env)
$SchemaFile = Join-Path $ProjectRoot "database\db_logic.sql"
$SeedFile = Join-Path $ProjectRoot "database\seed_usuarios.sql"
$DemoFile = Join-Path $ProjectRoot "database\seed_datos_demo.sql"
$AppUser = "helpdesk_app"
if ($envContent -match "(?m)^\s*APP_DB_USER\s*=\s*(.+?)\s*$") { $AppUser = $Matches[1] }
$AppPass = ""
if ($envContent -match "(?m)^\s*APP_DB_PASSWORD\s*=\s*(.+?)\s*$") { $AppPass = $Matches[1] }
$PgDb = "helpdesk_db"
if ($envContent -match "(?m)^\s*POSTGRES_DB\s*=\s*(.+?)\s*$") { $PgDb = $Matches[1] }

if ([string]::IsNullOrWhiteSpace($AppPass)) {
    Write-Host " APP_DB_PASSWORD está vacía en .env" -ForegroundColor Red
    exit 1
}
if ($AppUser -notmatch "^[a-z_][a-z0-9_]*$" -or $PgDb -notmatch "^[a-z_][a-z0-9_]*$") {
    Write-Host " APP_DB_USER y POSTGRES_DB deben ser solo minúsculas/números/guion bajo" -ForegroundColor Red
    exit 1
}

# ============================================
# 2.5 ESQUEMA DE LA BD (db_logic.sql)
#     Se aplica solo si la BD está vacía (primera vez / volumen nuevo).
#     Va ANTES de los permisos para que el rol herede acceso a las tablas.
# ============================================
Write-Host "`n🗄️ Verificando esquema de la BD..." -ForegroundColor Cyan

$SchemaAplicado = (docker exec helpdesk-db psql -tA -U $PgUser -d $PgDb -c `
    "SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='usuarios'") -eq "1"
if ($LASTEXITCODE -ne 0) {
    Write-Host " No se pudo consultar el esquema de la BD" -ForegroundColor Red
    exit 1
}

if (-not $SchemaAplicado) {
    if (-not (Test-Path $SchemaFile)) {
        Write-Host " No se encontró db_logic.sql en: $SchemaFile" -ForegroundColor Red
        exit 1
    }
    Write-Host "   Esquema vacío; aplicando db_logic.sql..." -ForegroundColor DarkGray
    if ((Invoke-DockerQuiet cp $SchemaFile "helpdesk-db:/tmp/db_logic.sql") -ne 0) { Write-Host " No se pudo copiar db_logic.sql al contenedor" -ForegroundColor Red; exit 1 }
    if ((Invoke-DockerQuiet exec helpdesk-db psql -v ON_ERROR_STOP=1 -U $PgUser -d $PgDb -f /tmp/db_logic.sql) -ne 0) {
        Write-Host " Error aplicando db_logic.sql. Revisa: docker exec helpdesk-db psql -U $PgUser -d $PgDb -f /tmp/db_logic.sql" -ForegroundColor Red
        exit 1
    }
    docker exec helpdesk-db rm -f /tmp/db_logic.sql
    Write-Host "✅ Esquema (db_logic.sql) aplicado" -ForegroundColor Green
} else {
    Write-Host "✅ El esquema ya existe; no se toca" -ForegroundColor Green
}

# ============================================
# 2.5.1 MIGRACIONES (database\migraciones\*.sql)
#     Idempotentes y seguras de repetir. Alinean BDs creadas con esquemas
#     anteriores (pgvector 1024, columnas nuevas, trigger duplicador fuera).
# ============================================
Write-Host "`n🔧 Aplicando migraciones (idempotentes)..." -ForegroundColor Cyan
$MigracionesDir = Join-Path $ProjectRoot "database\migraciones"
$Migraciones = @()
if (Test-Path $MigracionesDir) {
    $Migraciones = Get-ChildItem -Path $MigracionesDir -Filter *.sql | Sort-Object Name
}
# Tabla de control de migraciones (idempotente; se crea antes del bucle).
Invoke-DockerQuiet exec helpdesk-db psql -v ON_ERROR_STOP=1 -U $PgUser -d $PgDb -c "CREATE TABLE IF NOT EXISTS schema_migrations (version VARCHAR(100) PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW());" | Out-Null
if ($Migraciones.Count -eq 0) {
    Write-Host "   (no hay migraciones en database\migraciones; se omite)" -ForegroundColor DarkGray
} else {
    foreach ($m in $Migraciones) {
        if ((Invoke-DockerQuiet cp $m.FullName "helpdesk-db:/tmp/helpdesk_mig.sql") -ne 0) {
            Write-Host " No se pudo copiar la migración $($m.Name)" -ForegroundColor Red
            exit 1
        }
        if ((Invoke-DockerQuiet exec helpdesk-db psql -v ON_ERROR_STOP=1 -U $PgUser -d $PgDb -f /tmp/helpdesk_mig.sql) -ne 0) {
            Write-Host " Error aplicando la migración $($m.Name)" -ForegroundColor Red
            exit 1
        }
        docker exec helpdesk-db rm -f /tmp/helpdesk_mig.sql
        Invoke-DockerQuiet exec helpdesk-db psql -v ON_ERROR_STOP=1 -U $PgUser -d $PgDb -c "INSERT INTO schema_migrations (version) VALUES ('$($m.BaseName)') ON CONFLICT (version) DO NOTHING;" | Out-Null
        Write-Host "   ✅ $($m.Name)" -ForegroundColor Green
    }
}

# ============================================
# 2.6 USUARIO DE BD DE LA APLICACIÓN (mínimo privilegio)
#     docker-compose solo inyecta APP_DB_USER/APP_DB_PASSWORD al backend;
#     el rol debe existir dentro de PostgreSQL. Idempotente.
# ============================================
Write-Host "`n👤 Configurando el usuario de BD de la aplicación..." -ForegroundColor Cyan

$EscPass = $AppPass.Replace("'", "''")
$Sql = @'
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '__USER__') THEN
    CREATE ROLE __USER__ LOGIN PASSWORD '__PASS__';
  ELSE
    ALTER ROLE __USER__ WITH LOGIN PASSWORD '__PASS__';
  END IF;
END
$$;
GRANT CONNECT ON DATABASE __DB__ TO __USER__;
GRANT USAGE ON SCHEMA public TO __USER__;
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['usuarios','categoria','prioridad','solicitud','adjunto',
                           'comentario','sla','clasificacion_ia',
                           'embedding_vector','sugerencia_rag','log_ia','configuracion_ia',
                           'mensaje_chat_global','mensaje_chat_privado',
                           'solicitud_password'] LOOP
    IF EXISTS (SELECT 1 FROM information_schema.tables
               WHERE table_schema = 'public' AND table_name = t) THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE %I TO __USER__', t);
    END IF;
  END LOOP;
END
$$;
-- Tablas de auditoría: append-only (SELECT/INSERT) para el usuario de la app.
GRANT SELECT, INSERT ON TABLE historial TO __USER__;
GRANT SELECT, INSERT ON TABLE log TO __USER__;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO __USER__;
'@
$Sql = $Sql.Replace('__USER__', $AppUser).Replace('__PASS__', $EscPass).Replace('__DB__', $PgDb)

$TmpSql = Join-Path $env:TEMP "helpdesk_app_init.sql"
[System.IO.File]::WriteAllText($TmpSql, $Sql, (New-Object System.Text.UTF8Encoding($false)))
try {
    docker cp $TmpSql "helpdesk-db:/tmp/helpdesk_app_init.sql"
    if ($LASTEXITCODE -ne 0) { throw "No se pudo copiar el SQL al contenedor" }
    docker exec helpdesk-db psql -v ON_ERROR_STOP=1 -U $PgUser -d $PgDb -f /tmp/helpdesk_app_init.sql
    if ($LASTEXITCODE -ne 0) { throw "Error configurando el rol $AppUser en PostgreSQL" }
    docker exec helpdesk-db rm -f /tmp/helpdesk_app_init.sql
    Write-Host "✅ Usuario '$AppUser' listo (rol + permisos sobre las tablas de la app)" -ForegroundColor Green
} finally {
    Remove-Item $TmpSql -ErrorAction SilentlyContinue
}

# ============================================
# 2.6.1 BASE DE DATOS DEDICADA DE n8n (aislada de la app/pgvector)
#       n8n ya no comparte helpdesk_db ni usa el superusuario postgres.
#       Idempotente: crea el rol/BD solo si no existen.
# ============================================
$N8nUser = "n8n"
if ($envContent -match "(?m)^\s*N8N_DB_USER\s*=\s*(.+?)\s*$") { $N8nUser = $Matches[1] }
$N8nDb = "n8n_db"
if ($envContent -match "(?m)^\s*N8N_DB_NAME\s*=\s*(.+?)\s*$") { $N8nDb = $Matches[1] }
$N8nPass = ""
if ($envContent -match "(?m)^\s*N8N_DB_PASSWORD\s*=\s*(.+?)\s*$") { $N8nPass = $Matches[1] }

if ([string]::IsNullOrWhiteSpace($N8nPass)) {
    Write-Host " N8N_DB_PASSWORD no está en .env; se omite la BD dedicada de n8n" -ForegroundColor Yellow
} elseif ($N8nUser -notmatch "^[a-z_][a-z0-9_]*$" -or $N8nDb -notmatch "^[a-z_][a-z0-9_]*$") {
    Write-Host " N8N_DB_USER y N8N_DB_NAME deben ser minúsculas/números/guion bajo" -ForegroundColor Red
    exit 1
} else {
    Write-Host "`n🧩 Configurando la base de datos dedicada de n8n ($N8nDb)..." -ForegroundColor Cyan
    $EscN8n = $N8nPass.Replace("'", "''")
    $n8nSql = @'
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '__N8NUSER__') THEN
    CREATE ROLE __N8NUSER__ LOGIN PASSWORD '__N8NPASS__';
  ELSE
    ALTER ROLE __N8NUSER__ WITH LOGIN PASSWORD '__N8NPASS__';
  END IF;
END
$$;
'@
    $n8nSql = $n8nSql.Replace('__N8NUSER__', $N8nUser).Replace('__N8NPASS__', $EscN8n)
    $tmpN8n = Join-Path $env:TEMP "helpdesk_n8n_role.sql"
    [System.IO.File]::WriteAllText($tmpN8n, $n8nSql, (New-Object System.Text.UTF8Encoding($false)))
    try {
        docker cp $tmpN8n "helpdesk-db:/tmp/n8n_role.sql" | Out-Null
        docker exec helpdesk-db psql -v ON_ERROR_STOP=1 -U $PgUser -d postgres -f /tmp/n8n_role.sql
        if ($LASTEXITCODE -ne 0) { throw "Error creando el rol $N8nUser" }
        docker exec helpdesk-db rm -f /tmp/n8n_role.sql
    } finally {
        Remove-Item $tmpN8n -ErrorAction SilentlyContinue
    }

    $dbExists = docker exec helpdesk-db psql -tA -U $PgUser -d postgres -c "SELECT 1 FROM pg_database WHERE datname='$N8nDb'"
    if ("$dbExists".Trim() -ne "1") {
        docker exec helpdesk-db psql -v ON_ERROR_STOP=1 -U $PgUser -d postgres -c "CREATE DATABASE $N8nDb OWNER $N8nUser"
        if ($LASTEXITCODE -ne 0) { Write-Host " No se pudo crear la BD $N8nDb" -ForegroundColor Red; exit 1 }
    }

    # Extensiones y propietario del esquema: idempotente y SIEMPRE se aplica.
    # Se ejecuta desde fichero para que las comillas dobles de "uuid-ossp" no
    # se pierdan al pasar SQL por la línea de comandos de Windows.
    $extSql = @'
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "pgcrypto";
ALTER SCHEMA public OWNER TO __N8NUSER__;
GRANT ALL ON SCHEMA public TO __N8NUSER__;
'@
    $extSql = $extSql.Replace('__N8NUSER__', $N8nUser)
    $tmpExt = Join-Path $env:TEMP "helpdesk_n8n_ext.sql"
    [System.IO.File]::WriteAllText($tmpExt, $extSql, (New-Object System.Text.UTF8Encoding($false)))
    try {
        docker cp $tmpExt "helpdesk-db:/tmp/n8n_ext.sql" | Out-Null
        docker exec helpdesk-db psql -v ON_ERROR_STOP=1 -U $PgUser -d $N8nDb -f /tmp/n8n_ext.sql
        if ($LASTEXITCODE -ne 0) { throw "Error preparando extensiones de $N8nDb" }
        docker exec helpdesk-db rm -f /tmp/n8n_ext.sql
    } finally {
        Remove-Item $tmpExt -ErrorAction SilentlyContinue
    }
    Write-Host "✅ n8n usará la BD dedicada '$N8nDb' con el rol '$N8nUser'" -ForegroundColor Green
}

# ============================================
# 2.7 DATOS INICIALES (seed_usuarios.sql)
#     Idempotente: sincroniza los usuarios de prueba definidos en el seed.
# ============================================
if (-not (Test-Path $SeedFile)) {
    Write-Host " No se encontró seed_usuarios.sql; se omiten los usuarios de prueba" -ForegroundColor Yellow
} else {
    if ((Invoke-DockerQuiet cp $SeedFile "helpdesk-db:/tmp/seed_usuarios.sql") -ne 0) { Write-Host " No se pudo copiar seed_usuarios.sql al contenedor" -ForegroundColor Red; exit 1 }
    if ((Invoke-DockerQuiet exec helpdesk-db psql -v ON_ERROR_STOP=1 -U $PgUser -d $PgDb -f /tmp/seed_usuarios.sql) -ne 0) {
        Write-Host " Error aplicando seed_usuarios.sql" -ForegroundColor Red
        exit 1
    }
    docker exec helpdesk-db rm -f /tmp/seed_usuarios.sql
    Write-Host "✅ Usuarios de prueba sincronizados (contraseña: la definida en seed_usuarios.sql)" -ForegroundColor Green
}

# ============================================
# 2.7.1 DATOS DE DEMOSTRACIÓN (seed_datos_demo.sql)
#       Archivo ÚNICO con los mocks realistas (180 tickets resueltos para el RAG
#       y 20 tickets nuevos para el balanceo) + limpieza de los residuos de
#       pruebas antiguos. Idempotente: se aplica en cada arranque.
# ============================================
if (-not (Test-Path $DemoFile)) {
    Write-Host " No se encontró seed_datos_demo.sql; se omiten los datos de demostración" -ForegroundColor Yellow
} else {
    if ((Invoke-DockerQuiet cp $DemoFile "helpdesk-db:/tmp/seed_datos_demo.sql") -ne 0) { Write-Host " No se pudo copiar seed_datos_demo.sql al contenedor" -ForegroundColor Red; exit 1 }
    if ((Invoke-DockerQuiet exec helpdesk-db psql -v ON_ERROR_STOP=1 -U $PgUser -d $PgDb -f /tmp/seed_datos_demo.sql) -ne 0) {
        Write-Host " Error aplicando seed_datos_demo.sql" -ForegroundColor Red
        exit 1
    }
    docker exec helpdesk-db rm -f /tmp/seed_datos_demo.sql
    Write-Host "✅ Datos de demostración cargados (tickets resueltos + tickets de balanceo)" -ForegroundColor Green
}

# ============================================
# 2.8 n8n (requiere PostgreSQL listo; crea sus tablas al primer arranque)
# ============================================
Write-Host "`n🐳 Levantando n8n..." -ForegroundColor Cyan
docker compose -f $ComposeFile --env-file $EnvFile up -d n8n
if ($LASTEXITCODE -ne 0) {
    Write-Host " Error al iniciar n8n" -ForegroundColor Red
    exit 1
}

# ============================================
# 3. BACKEND - Corre dentro de Docker (servicio "backend")
# ============================================
Write-Host "`n🐳 Construyendo/actualizando el backend dentro de Docker..." -ForegroundColor Cyan
docker compose -f $ComposeFile --env-file $EnvFile up -d --build backend
if ($LASTEXITCODE -ne 0) {
    Write-Host " Error al iniciar el contenedor del backend" -ForegroundColor Red
    exit 1
}

# ============================================
# 4. STREAMLIT - Dashboard de estadísticas y control admin
# ============================================
Write-Host "`n🐳 Construyendo/actualizando Streamlit dentro de Docker..." -ForegroundColor Cyan
docker compose -f $ComposeFile --env-file $EnvFile up -d --build streamlit
if ($LASTEXITCODE -ne 0) {
    Write-Host " Error al iniciar el contenedor de Streamlit" -ForegroundColor Red
    exit 1
}

# ============================================
# 4.5 CLOUDFLARE TUNNEL (conector saliente; opcional)
#     Publica el backend en api.sistemahelpdesk.online sin abrir puertos.
# ============================================
if ($envContent -match "(?m)^\s*CLOUDFLARE_TUNNEL_TOKEN\s*=\s*\S") {
    Write-Host "`n☁️  Levantando el conector Cloudflare Tunnel..." -ForegroundColor Cyan
    docker compose -f $ComposeFile --env-file $EnvFile up -d cloudflared
    if ($LASTEXITCODE -ne 0) {
        Write-Host " No se pudo iniciar cloudflared; revisa CLOUDFLARE_TUNNEL_TOKEN" -ForegroundColor Yellow
    } else {
        Write-Host "✅ cloudflared arriba (api.sistemahelpdesk.online -> backend:8000)" -ForegroundColor Green
    }
}

# ============================================
# 5. HEALTH CHECKS (no fatales)
# ============================================
function Wait-HttpOk {
    param([string]$Url, [string]$Nombre, [int]$MaxAttempts = 30)
    for ($i = 1; $i -le $MaxAttempts; $i++) {
        try {
            $r = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 3
            if ($r.StatusCode -eq 200) { return $true }
        } catch { Start-Sleep -Seconds 2 }
        Write-Host "   Intento $i/$MaxAttempts - $Nombre aún no responde..." -ForegroundColor DarkGray
    }
    return $false
}

Write-Host "`n⏳ Esperando al backend (FastAPI :8000)..." -ForegroundColor Yellow
if (Wait-HttpOk -Url "http://localhost:8000/api/health" -Nombre "Backend") {
    Write-Host "✅ Backend respondiendo en :8000" -ForegroundColor Green
} else {
    Write-Host " El backend no respondió a tiempo; revisa: docker logs helpdesk-backend" -ForegroundColor Yellow
}

Write-Host "⏳ Esperando a Streamlit (:8501)..." -ForegroundColor Yellow
if (Wait-HttpOk -Url "http://localhost:8501" -Nombre "Streamlit") {
    Write-Host "✅ Streamlit respondiendo en :8501" -ForegroundColor Green
} else {
    Write-Host " Streamlit no respondió a tiempo; revisa: docker logs helpdesk-streamlit" -ForegroundColor Yellow
}

# ============================================
# 6. RESUMEN
# ============================================
Write-Host "`n✅ Backend corriendo en Docker (sincronizado con .\backend)" -ForegroundColor Green
Write-Host "   URL:  http://localhost:8000" -ForegroundColor DarkGray
Write-Host "   Docs: http://localhost:8000/docs" -ForegroundColor DarkGray
Write-Host "`n✅ Streamlit corriendo en Docker (sincronizado con .\streamlit_app)" -ForegroundColor Green
Write-Host "   URL:  http://localhost:8501" -ForegroundColor DarkGray
Write-Host "`n✅ n8n (workflows IA): http://localhost:5678" -ForegroundColor Green
Write-Host "✅ Ollama (modelos IA): http://localhost:11434" -ForegroundColor Green
Write-Host "✅ PostgreSQL: localhost:5432 (usuario: $PgUser)" -ForegroundColor Green
Write-Host "`n📋 Logs: docker logs -f helpdesk-backend | docker logs -f helpdesk-streamlit" -ForegroundColor Yellow

# ████ █████ ████   ███   ████  ███   ████ █████ ████  █████  ███    
#█ ░░░░█░░░░░█░░░█ █ ░░█ █ ░░░░█ ░░█ █ ░░░░ ░█░░░█░░░█ █░░░░░█ ░░█   
# ███░░████░░████░░█████░ ███░░█████░ ███░░░ █░░░████░░████░░█████░  
#  ░░█ █░░░░ █░░░█ █░░░█░░ ░░█ █░░░█░░ ░░█   █░░ █░░█░ █░░░░ █░░░█░░ 
#████░░█████░████░░█░░░█░████░░█░░░█░████░░  █░░ █░░░█░█████░█░░░█░░ 
# ░░░░ ░░░░░░ ░░░░ ░░░  ░░░░░░ ░░░  ░░░░░░ ░  ░░  ░░  ░ ░░░░░ ░░  ░░ 
#  ░░░░  ░░░░░ ░░░░  ░   ░ ░░░░  ░   ░ ░░░░    ░   ░   ░ ░░░░░ ░   ░ 