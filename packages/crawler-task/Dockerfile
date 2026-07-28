# Stage 1: Builder
FROM python:3.12-slim AS builder

WORKDIR /build

COPY pyproject.toml ./
RUN pip install --no-cache-dir --target=/deps .

# Stage 2: Runtime
FROM python:3.12-slim AS runtime

# Non-root user
RUN useradd --create-home --shell /bin/bash crawler
WORKDIR /app

# Copy dependencies
COPY --from=builder /deps /usr/local/lib/python3.12/site-packages/

# Copy RDS CA bundle for TLS connections
ADD https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem /etc/ssl/certs/rds-ca-bundle.pem
RUN chmod 644 /etc/ssl/certs/rds-ca-bundle.pem

# Copy application code
COPY src/ ./src/

# Switch to non-root user
USER crawler

ENV PYTHONUNBUFFERED=1
ENV PYTHONPATH=/app

ENTRYPOINT ["python", "-m", "src.main"]
