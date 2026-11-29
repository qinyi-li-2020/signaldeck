package migrations

import "embed"

// FS embeds all SQL migration files so migrations run automatically on startup.
//
//go:embed *.sql
var FS embed.FS
