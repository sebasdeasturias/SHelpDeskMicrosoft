from fastapi import FastAPI, Depends, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession
import httpx
import os

from database import get_db

from auth import router as auth_router
from tickets import router as tickets_router
from chat_ai import router as chat_router
from coordinator import router as coordinator_router
from chat_global import router as chat_global_router
from chat_privado import router as chat_privado_router
from adjuntos import router as adjuntos_router, router_archivos, UPLOAD_DIR

# Carpeta pública de adjuntos: los archivos se guardan con nombres UUID no
# adivinables y se sirven estáticos para que <img>/<a> del frontend funcionen
# sin enviar cabeceras de autenticación.
os.makedirs(UPLOAD_DIR, exist_ok=True)

# Documentación interactiva (/docs, /redoc, /openapi.json): deshabilitada por
# defecto para no exponer el inventario de endpoints; se puede activar con
# API_DOCS_ENABLED=true en desarrollo.
_DOCS_ENABLED = os.getenv("API_DOCS_ENABLED", "").strip().lower() in ("1", "true", "yes", "on")
app = FastAPI(
    title="HelpDesk API",
    description="API para el Sistema HelpDesk con IA y RAG",
    version="1.0.0",
    docs_url="/docs" if _DOCS_ENABLED else None,
    redoc_url="/redoc" if _DOCS_ENABLED else None,
    openapi_url="/openapi.json" if _DOCS_ENABLED else None,
)

# CORS: orígenes permitidos desde el .env (separados por coma).
# Ejemplo para frontend en Vercel + backend en VPS:
#   CORS_ORIGINS=https://midominio.com,https://www.midominio.com
# Si se deja "*", se permite cualquier origen pero sin credenciales
# (recomendado solo cuando la API es pública y no usa cookies).
_cors_raw = os.getenv("CORS_ORIGINS", "").strip()
_cors_origins = [o.strip() for o in _cors_raw.split(",") if o.strip()]
if not _cors_origins:
    _cors_origins = ["*"]
# Nunca combinar comodín con credenciales (configuración inválida y permisiva):
# si aparece "*", se fuerza a solo comodín y sin credenciales.
_cors_allow_credentials = "*" not in _cors_origins
if not _cors_allow_credentials:
    _cors_origins = ["*"]

app.add_middleware(
    CORSMiddleware,
    allow_origins=_cors_origins,
    allow_credentials=_cors_allow_credentials,
    allow_methods=["*"],
    allow_headers=["*"],
)
@app.middleware("http")
async def _security_headers(request, call_next):
    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "no-referrer")
    response.headers.setdefault("Permissions-Policy", "geolocation=(), microphone=(), camera=()")
    return response


app.include_router(auth_router, prefix="/api")
app.include_router(tickets_router, prefix="/api")
app.include_router(chat_router, prefix="/api")
app.include_router(coordinator_router, prefix="/api")
app.include_router(chat_global_router, prefix="/api")
app.include_router(chat_privado_router, prefix="/api")
app.include_router(adjuntos_router, prefix="/api")
# Descarga de adjuntos AUTENTICADA (antes era StaticFiles público; hallazgo A1).
app.include_router(router_archivos, prefix="/api")

@app.get("/")
async def root():
    return {"message": "HelpDesk API is running successfully!", "status": "ok"}

async def _ping(url: str) -> str:
    """Comprueba un servicio HTTP interno (Ollama/n8n). No propaga excepciones."""
    try:
        async with httpx.AsyncClient(timeout=2.0) as client:
            r = await client.get(url)
            return "ok" if r.status_code == 200 else f"http {r.status_code}"
    except Exception:
        return "unreachable"


@app.get("/api/health")
async def health_check(db: AsyncSession = Depends(get_db)):
    """Estado REAL del servicio: consulta la BD y la disponibilidad de las
    dependencias (Ollama y n8n). La BD es el componente crítico: si falla, el
    endpoint devuelve 503 (el contenedor se marca unhealthy). La caída solo de
    IA se reporta como 'degraded' sin tumbar el servicio."""
    checks = {}
    try:
        await db.execute(text("SELECT 1"))
        checks["database"] = "ok"
    except Exception:
        checks["database"] = "error"

    checks["ollama"] = await _ping(f"{os.getenv('OLLAMA_URL', 'http://ollama:11434')}/api/tags")
    checks["n8n"] = await _ping(f"{os.getenv('N8N_URL', 'http://n8n:5678')}/healthz")

    if checks["database"] != "ok":
        raise HTTPException(status_code=503, detail={"status": "unhealthy", "checks": checks})
    if checks["ollama"] != "ok" or checks["n8n"] != "ok":
        return {"status": "degraded", "checks": checks}
    return {"status": "healthy", "checks": checks}


@app.get("/health", include_in_schema=False)
async def health_alias(db: AsyncSession = Depends(get_db)):
    """Alias de `/api/health` sin prefijo.

    Hay clientes (paneles de monitorización, sondas externas) que consultan
    `http://host:8000/health` y recibían 404. Se reutiliza el mismo healthcheck
    (BD + Ollama + n8n) en lugar de duplicar la lógica.
    """
    return await health_check(db)









# ████ █████ ████   ███   ████  ███   ████ █████ ████  █████  ███    
#█ ░░░░█░░░░░█░░░█ █ ░░█ █ ░░░░█ ░░█ █ ░░░░ ░█░░░█░░░█ █░░░░░█ ░░█   
# ███░░████░░████░░█████░ ███░░█████░ ███░░░ █░░░████░░████░░█████░  
#  ░░█ █░░░░ █░░░█ █░░░█░░ ░░█ █░░░█░░ ░░█   █░░ █░░█░ █░░░░ █░░░█░░ 
#████░░█████░████░░█░░░█░████░░█░░░█░████░░  █░░ █░░░█░█████░█░░░█░░ 
# ░░░░ ░░░░░░ ░░░░ ░░░  ░░░░░░ ░░░  ░░░░░░ ░  ░░  ░░  ░ ░░░░░ ░░  ░░ 
#  ░░░░  ░░░░░ ░░░░  ░   ░ ░░░░  ░   ░ ░░░░    ░   ░   ░ ░░░░░ ░   ░ 