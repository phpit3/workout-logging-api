#!/bin/sh
set -e

echo "Running migrations..."
npx typeorm migration:run -d dist/database/data-source.js

echo "Starting app..."
exec node dist/main
