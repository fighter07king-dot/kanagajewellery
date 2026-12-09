#!/usr/bin/env sh
# Daily ENCRYPTED backup of the billing database (Docker setup).
# The dump is encrypted with AES-256-GCM inside the app container before it touches the disk,
# using BACKUP_PASSWORD from .env. Without that password the backup cannot be opened.
# Add to cron, e.g. 9 PM every day:
#   0 21 * * * /path/to/kanaga-jewellers-billing/scripts/backup.sh
#
# Restore:
#   docker compose exec -T app node /app/scripts/backup-crypt.js decrypt < backups/<file>.dump.enc \
#     | docker compose exec -T db pg_restore -U kanaga -d kanaga_billing --clean
set -e
cd "$(dirname "$0")/.."
umask 077
mkdir -p backups
FILE="backups/kanaga-$(date +%Y-%m-%d_%H%M).dump.enc"
docker compose exec -T db pg_dump -U kanaga -d kanaga_billing -Fc \
  | docker compose exec -T app node /app/scripts/backup-crypt.js encrypt > "$FILE.part"
mv "$FILE.part" "$FILE"
# keep the last 60 backups
ls -1t backups/*.dump.enc | tail -n +61 | xargs -r rm --
echo "Encrypted backup saved: $FILE"
