# Python 3 port of the equanimity deploy image (was debian:jessie + python2).
# Builds a venv, installs the py3 requirements (ZODB/ZEO + the two vendored,
# py3-ported forms/jsonrpc forks), and runs the stack under supervisord.
FROM python:3.12-slim-bookworm

ENV PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PATH=/venv/bin:$PATH

# System deps: build toolchain for uwsgi/cffi/BTrees C extensions, plus the
# runtime services supervisord drives (nginx, redis).
RUN apt-get update && apt-get install -y --no-install-recommends \
        build-essential libffi-dev \
        nginx redis-server supervisor \
        git curl \
    && rm -rf /var/lib/apt/lists/*

RUN useradd --create-home equanimity \
    && python3 -m venv /venv \
    && pip install -U pip setuptools wheel

WORKDIR /equanimity

# Requirements + the vendored packages first, for layer caching. The vendored
# forks are referenced from requirements.txt as ./vendor/<pkg> local paths.
COPY requirements.txt ./
COPY vendor ./vendor
RUN pip install -r requirements.txt

COPY . /equanimity

RUN rm -rf /equanimity/DBs \
    && mkdir -p /equanimity/DBs/World /var/log/supervisor /var/run/celery

EXPOSE 8080

# init_db runs at first boot (needs the app importable); see config/supervisord.conf.
CMD ["/usr/bin/supervisord", "-n", "-c", "/equanimity/config/supervisord.conf"]
