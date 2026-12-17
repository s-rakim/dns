# mydns console: the dashboard and the piece that drives the filtering engine.
# Standard library only, so there is nothing to pip install.
FROM python:3.13-alpine

# tzdata lets analytics and recreation schedules follow your TZ
RUN apk add --no-cache tzdata

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    MYDNS_LISTEN=0.0.0.0:8080 \
    MYDNS_DATA=/data \
    MYDNS_LISTS_DIR=/lists

WORKDIR /app
COPY mydns ./mydns
COPY catalog ./catalog
COPY static ./static

EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=90s --retries=3 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8080/api/ping', timeout=4)" || exit 1

CMD ["python", "-m", "mydns"]
