FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /app

# Cliente de PostgreSQL (pg_dump/pg_restore) para los respaldos del panel admin.
# Sin esto los respaldos se hacían vía Docker exec (socket montado).
RUN apt-get update \
    && apt-get install -y --no-install-recommends postgresql-client gosu \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY . .

# Usuario sin privilegios (no root) para la aplicación.
RUN useradd --system --create-home --uid 10001 appuser \
    && mkdir -p /app/uploads/adjuntos /backups \
    && chown -R appuser:appuser /app /backups
# Entrypoint: el contenedor arranca como root solo para ajustar permisos de los
# volúmenes persistentes y luego ejecuta uvicorn como `appuser` (sin privilegios).
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh
ENTRYPOINT ["docker-entrypoint.sh"]

EXPOSE 8000

CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000"]

# ████ █████ ████   ███   ████  ███   ████ █████ ████  █████  ███    
#█ ░░░░█░░░░░█░░░█ █ ░░█ █ ░░░░█ ░░█ █ ░░░░ ░█░░░█░░░█ █░░░░░█ ░░█   
# ███░░████░░████░░█████░ ███░░█████░ ███░░░ █░░░████░░████░░█████░  
#  ░░█ █░░░░ █░░░█ █░░░█░░ ░░█ █░░░█░░ ░░█   █░░ █░░█░ █░░░░ █░░░█░░ 
#████░░█████░████░░█░░░█░████░░█░░░█░████░░  █░░ █░░░█░█████░█░░░█░░ 
# ░░░░ ░░░░░░ ░░░░ ░░░  ░░░░░░ ░░░  ░░░░░░ ░  ░░  ░░  ░ ░░░░░ ░░  ░░ 
#  ░░░░  ░░░░░ ░░░░  ░   ░ ░░░░  ░   ░ ░░░░    ░   ░   ░ ░░░░░ ░   ░ 