#!/bin/sh
# uv as the worker's image has it (KEHOACH 10.13): a project runs on its own environment under /opt/venv, whatever .venv
# the machine keeps in the mounted repo.
folder=$PWD
while [ ! -f "$folder/pyproject.toml" ] && [ "$folder" != / ]; do folder=$(dirname "$folder"); done
UV_PROJECT_ENVIRONMENT=/opt/venv/$(basename "$folder") exec /usr/local/lib/uv "$@"
