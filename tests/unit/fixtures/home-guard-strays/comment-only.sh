#!/bin/sh
# Before 2026-12-23 this read $HOME/.dsi/settings.yaml — see ADR-0139.
CONFIG_PATH=${DSI_CONFIG_PATH:-${DSI_HOME:-$HOME/.HOME_PLACEHOLDER}/settings.yaml}
