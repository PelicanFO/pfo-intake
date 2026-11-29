# Nightly database backup (Cloudflare R2)

Every night at 07:00 UTC, [`.github/workflows/backup.yml`](../.github/workflows/backup.yml)
takes a full copy of the Supabase database (`public` and `pfo_audit` schemas: clients,
intakes, users and change history), encrypts it with your passphrase and uploads it to a
private Cloudflare R2 bucket. If a run fails, GitHub emails you.

Cost: $0. R2's free tier is 10 GB, and each backup is a few MB.

## One-time setup

### 1. Cloudflare R2
1. Sign up at cloudflare.com (free), then go to **R2 Object Storage**. Cloudflare asks for a
   card to turn R2 on, but nothing is charged under the free tier.
2. **Create bucket** → name it `pfo-backups` → location Automatic.
3. Open the bucket → **Settings → Object lifecycle rules → Add rule**: delete objects
   **90 days** after upload (keeps the bucket small; change to taste).
4. Back on the R2 page → **Manage API tokens → Create API token**:
   - Permission: **Object Read & Write**
   - Specify bucket: **pfo-backups** only
   - Create, then copy the **Access Key ID**, **Secret Access Key**, and your **Account ID**
     (shown on the R2 overview page). The secret is shown only once.

### 2. Supabase connection string
Supabase dashboard → **Connect** (top bar) → **Session pooler** → copy the URI. It looks like:

```
postgresql://postgres.PROJECTREF:[YOUR-PASSWORD]@aws-0-REGION.pooler.supabase.com:5432/postgres
```

Put your database password in place of `[YOUR-PASSWORD]`. If you don't know it:
**Project Settings → Database → Reset database password** (the website doesn't use it, so
resetting it is safe).

Use the **Session pooler** one; the "Direct connection" string doesn't work from GitHub.

### 3. Backup passphrase
Make a long random passphrase and save it in your password manager. **Without it the
backups can't be opened**, and nobody can recover it for you.

### 4. Add the secrets to GitHub
Run each line in Terminal from this repo folder. Each one asks you to paste the value, so
nothing ends up in your shell history:

```bash
gh secret set SUPABASE_DB_URL
```
```bash
gh secret set BACKUP_PASSPHRASE
```
```bash
gh secret set R2_ACCOUNT_ID
```
```bash
gh secret set R2_ACCESS_KEY_ID
```
```bash
gh secret set R2_SECRET_ACCESS_KEY
```
```bash
gh secret set R2_BUCKET
```

(Or GitHub → repo → **Settings → Secrets and variables → Actions → New repository secret**.)

### 5. Run it once now
```bash
gh workflow run backup.yml
```
Then check GitHub → **Actions → Nightly database backup**. A green run ends with
`Uploaded pfo-db/2026/pfo-db-….dump.gpg`, and the file shows up in the R2 bucket.

## Restoring

1. Download the file you want from the R2 bucket (Cloudflare dashboard → bucket → file →
   Download).
2. Install the tools once (Mac): [Homebrew](https://brew.sh), then
   `brew install gnupg libpq`.
3. Decrypt (asks for the passphrase):
   ```bash
   gpg --output pfo-db.dump --decrypt pfo-db-2026-11-30T0700Z.dump.gpg
   ```
4. Look inside without touching anything:
   ```bash
   $(brew --prefix libpq)/bin/pg_restore --list pfo-db.dump
   ```
5. Restore into a **new, empty** Supabase project (never straight over the live one), using
   that project's Session pooler URI:
   ```bash
   $(brew --prefix libpq)/bin/pg_restore --no-owner --no-privileges --dbname "NEW_PROJECT_URI" pfo-db.dump
   ```
   It may report errors about `schema "public" already exists` or `transaction_timeout`;
   both are harmless. Then copy across what you need, or point the site at the new project.

To pull out just one table as readable SQL:
```bash
$(brew --prefix libpq)/bin/pg_restore --data-only --table pfo_clients --file pfo_clients.sql pfo-db.dump
```

Do a test restore once after setup, so you know it works before you need it.
