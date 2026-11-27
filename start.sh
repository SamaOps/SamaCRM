#!/bin/bash
# Sama CRM Launcher (FastAPI Backend + Dynamic Bigin Clone UI + Gemini 3.8 Flash)

set -e

DIR="$( cd "$( dirname "${BASH_SOURCE[0]}" )" >/dev/null 2>&1 && pwd )"
cd "$DIR/backend"

PORT=8080
echo "=========================================================="
echo "🚀 Starting Sama CRM with Gemini 3.8 Flash AI Copilot"
echo "🌐 URL: http://localhost:$PORT"
echo "📁 Database: $DIR/backend/crm.db"
echo "=========================================================="

# Check if port is already running
if lsof -Pi :$PORT -sTCP:LISTEN -t >/dev/null ; then
    echo "⚠️ Port $PORT is already in use. Killing old process..."
    kill -9 $(lsof -ti :$PORT) || true
    sleep 1
fi

# Launch backend in background or foreground
python3 run.py
