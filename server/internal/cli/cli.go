// Package cli manages projects, phones (gateways) and API keys from the command line:
//
//	birrsync-server project create shop --name "My Shop"
//	birrsync-server gateway create --project shop --id shop-phone-1
//	birrsync-server key create --project shop --name "shop backend (production)"
//
// There is deliberately no HTTP API for this: whoever can run the binary next to the database is the admin.
package cli

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"strconv"
	"strings"
	"text/tabwriter"
	"time"

	"github.com/birrsync/birrsync-server/internal/auth"
)

const usage = `BirrSync admin commands

  project create <id> [--name "My Shop"]       Create a project (one per app that takes payments)
  project list

  gateway create --project <id> [--id <phone-id>] [--name "Front desk phone"]
                                               Register a phone; prints the secret for the BirrSync app

  key create --project <id> --name "<where it is used>" [--scopes payments:verify,transactions:read] [--expires 90d]
                                               Create an API key (shown once). Default scope: payments:verify
  key list [--project <id>]
  key revoke <key-id>                          Stop a key now
  key rotate <key-id> [--grace 24h]            New key with the same access; the old one stops after the grace period

  webhook create --project <id> --url https://your.app/webhooks/birrsync
                                               Tell your app the moment a payment arrives; prints the signing secret
                                               (--allow-http only for local testing)
  webhook list [--project <id>]
  webhook delete <webhook-id>

  Add --json to create commands for machine-readable output.
  Scopes: ` + "payments:verify, transactions:read, gateways:read" + `
`

// Run executes one admin command. It returns the process exit code.
func Run(ctx context.Context, db *sql.DB, args []string, out, errOut io.Writer) int {
	if len(args) == 0 || args[0] == "help" || args[0] == "-h" || args[0] == "--help" {
		fmt.Fprint(out, usage)
		return 0
	}
	if db == nil {
		fmt.Fprintln(errOut, "error: no database connection (check DATABASE_URL)")
		return 1
	}
	s := auth.NewStore(db)
	if len(args) < 2 {
		fmt.Fprint(errOut, usage)
		return 2
	}
	var err error
	switch args[0] + " " + args[1] {
	case "project create":
		err = projectCreate(ctx, s, args[2:], out)
	case "project list":
		err = projectList(ctx, s, out)
	case "gateway create":
		err = gatewayCreate(ctx, s, args[2:], out)
	case "key create":
		err = keyCreate(ctx, s, args[2:], out)
	case "key list":
		err = keyList(ctx, s, args[2:], out)
	case "key revoke":
		err = keyRevoke(ctx, s, args[2:], out)
	case "key rotate":
		err = keyRotate(ctx, s, args[2:], out)
	case "webhook create":
		err = webhookCreate(ctx, s, args[2:], out)
	case "webhook list":
		err = webhookList(ctx, s, args[2:], out)
	case "webhook delete":
		err = webhookDelete(ctx, s, args[2:], out)
	default:
		fmt.Fprintf(errOut, "unknown command %q\n\n%s", strings.Join(args[:2], " "), usage)
		return 2
	}
	if err != nil {
		fmt.Fprintln(errOut, "error:", err)
		return 1
	}
	return 0
}

// flags parses flags placed before or after positional arguments.
func flags(name string, args []string, define func(*flag.FlagSet)) (*flag.FlagSet, []string, error) {
	fs := flag.NewFlagSet(name, flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	define(fs)
	var positional []string
	for len(args) > 0 {
		if err := fs.Parse(args); err != nil {
			return nil, nil, err
		}
		args = fs.Args()
		if len(args) > 0 {
			positional = append(positional, args[0])
			args = args[1:]
		}
	}
	return fs, positional, nil
}

func projectCreate(ctx context.Context, s *auth.Store, args []string, out io.Writer) error {
	var name string
	_, pos, err := flags("project create", args, func(fs *flag.FlagSet) { fs.StringVar(&name, "name", "", "") })
	if err != nil {
		return err
	}
	if len(pos) != 1 {
		return errors.New(`usage: project create <id> [--name "My Shop"]`)
	}
	if err := s.CreateProject(ctx, pos[0], name); err != nil {
		return err
	}
	fmt.Fprintf(out, "Created project %s.\nNext: gateway create --project %s   then   key create --project %s --name \"<where it is used>\"\n", pos[0], pos[0], pos[0])
	return nil
}

func projectList(ctx context.Context, s *auth.Store, out io.Writer) error {
	list, err := s.ListProjects(ctx)
	if err != nil {
		return err
	}
	tw := tabwriter.NewWriter(out, 0, 2, 2, ' ', 0)
	fmt.Fprintln(tw, "ID\tNAME\tCREATED")
	for _, p := range list {
		fmt.Fprintf(tw, "%s\t%s\t%s\n", p.ID, p.Name, p.CreatedAt.Format("2006-01-02"))
	}
	return tw.Flush()
}

func gatewayCreate(ctx context.Context, s *auth.Store, args []string, out io.Writer) error {
	var project, id, name string
	var asJSON bool
	_, _, err := flags("gateway create", args, func(fs *flag.FlagSet) {
		fs.StringVar(&project, "project", "", "")
		fs.StringVar(&id, "id", "", "")
		fs.StringVar(&name, "name", "", "")
		fs.BoolVar(&asJSON, "json", false, "")
	})
	if err != nil {
		return err
	}
	if project == "" {
		return errors.New("usage: gateway create --project <id> [--id <phone-id>] [--name ...]")
	}
	if id == "" {
		id = project + "-phone-" + strconv.FormatInt(time.Now().Unix()%100000, 10)
	}
	secret, err := s.CreateGateway(ctx, project, id, name)
	if err != nil {
		return err
	}
	if asJSON {
		return json.NewEncoder(out).Encode(map[string]string{"project": project, "gateway_id": id, "gateway_secret": secret})
	}
	fmt.Fprintf(out, "Phone %s registered for project %s.\n\nIn the BirrSync app on that phone, open Settings and enter:\n  Gateway ID:     %s\n  Gateway secret: %s\n\nThe secret is shown only now. Payments this phone receives can only be claimed with %s's keys.\n", id, project, id, secret, project)
	return nil
}

func keyCreate(ctx context.Context, s *auth.Store, args []string, out io.Writer) error {
	var project, name, scopes, expires string
	var asJSON bool
	_, _, err := flags("key create", args, func(fs *flag.FlagSet) {
		fs.StringVar(&project, "project", "", "")
		fs.StringVar(&name, "name", "", "")
		fs.StringVar(&scopes, "scopes", auth.ScopeVerify, "")
		fs.StringVar(&expires, "expires", "", "")
		fs.BoolVar(&asJSON, "json", false, "")
	})
	if err != nil {
		return err
	}
	if project == "" {
		return errors.New(`usage: key create --project <id> --name "<where it is used>" [--scopes ...] [--expires 90d]`)
	}
	ttl, err := parseDuration(expires)
	if err != nil {
		return err
	}
	key, info, err := s.CreateKey(ctx, project, name, strings.Split(scopes, ","), ttl)
	if err != nil {
		return err
	}
	return printKey(out, asJSON, key, info, "Created")
}

func printKey(out io.Writer, asJSON bool, key string, info auth.KeyInfo, verb string) error {
	if asJSON {
		m := map[string]interface{}{"key": key, "id": info.ID, "project": info.ProjectID, "name": info.Name, "scopes": info.Scopes}
		if info.ExpiresAt != nil {
			m["expires_at"] = info.ExpiresAt.UTC().Format(time.RFC3339)
		}
		return json.NewEncoder(out).Encode(m)
	}
	exp := "never"
	if info.ExpiresAt != nil {
		exp = info.ExpiresAt.Format("2006-01-02 15:04")
	}
	fmt.Fprintf(out, "%s key %s for project %s (%s)\nScopes:  %s\nExpires: %s\n\n  %s\n\nCopy it now: it is shown only once and stored only as a hash.\nKeep it on your server (e.g. BIRRSYNC_API_KEY), never in an app or web page.\n",
		verb, info.ID, info.ProjectID, info.Name, strings.Join(info.Scopes, ", "), exp, key)
	return nil
}

func keyList(ctx context.Context, s *auth.Store, args []string, out io.Writer) error {
	var project string
	_, _, err := flags("key list", args, func(fs *flag.FlagSet) { fs.StringVar(&project, "project", "", "") })
	if err != nil {
		return err
	}
	list, err := s.ListKeys(ctx, project)
	if err != nil {
		return err
	}
	tw := tabwriter.NewWriter(out, 0, 2, 2, ' ', 0)
	fmt.Fprintln(tw, "ID\tPROJECT\tNAME\tSCOPES\tLAST USED\tSTATUS")
	for _, k := range list {
		used := "never"
		if k.LastUsedAt != nil {
			used = k.LastUsedAt.Format("2006-01-02 15:04")
		}
		status := "active"
		switch {
		case k.RevokedAt != nil:
			status = "revoked " + k.RevokedAt.Format("2006-01-02")
		case k.ExpiresAt != nil && time.Now().After(*k.ExpiresAt):
			status = "expired"
		case k.ExpiresAt != nil:
			status = "expires " + k.ExpiresAt.Format("2006-01-02 15:04")
		}
		fmt.Fprintf(tw, "%s\t%s\t%s\t%s\t%s\t%s\n", k.ID, k.ProjectID, k.Name, strings.Join(k.Scopes, ","), used, status)
	}
	return tw.Flush()
}

func keyRevoke(ctx context.Context, s *auth.Store, args []string, out io.Writer) error {
	if len(args) != 1 {
		return errors.New("usage: key revoke <key-id>   (the id from key list, e.g. 3f9c1a7e2b4d)")
	}
	if err := s.RevokeKey(ctx, keyIDFrom(args[0])); err != nil {
		return err
	}
	fmt.Fprintf(out, "Revoked %s. Requests with it now get 401.\n", keyIDFrom(args[0]))
	return nil
}

func keyRotate(ctx context.Context, s *auth.Store, args []string, out io.Writer) error {
	var grace string
	var asJSON bool
	_, pos, err := flags("key rotate", args, func(fs *flag.FlagSet) {
		fs.StringVar(&grace, "grace", "24h", "")
		fs.BoolVar(&asJSON, "json", false, "")
	})
	if err != nil {
		return err
	}
	if len(pos) != 1 {
		return errors.New("usage: key rotate <key-id> [--grace 24h]")
	}
	g, err := parseDuration(grace)
	if err != nil {
		return err
	}
	key, info, err := s.RotateKey(ctx, keyIDFrom(pos[0]), g)
	if err != nil {
		return err
	}
	if err := printKey(out, asJSON, key, info, "Rotated: new"); err != nil {
		return err
	}
	if !asJSON {
		if g > 0 {
			fmt.Fprintf(out, "The old key %s keeps working for %s, then stops.\n", keyIDFrom(pos[0]), grace)
		} else {
			fmt.Fprintf(out, "The old key %s stopped working now.\n", keyIDFrom(pos[0]))
		}
	}
	return nil
}

// keyIDFrom accepts a key id, or a whole key pasted by mistake (only its public id is used).
func keyIDFrom(v string) string {
	if id, err := auth.ParseKey(v); err == nil {
		return id
	}
	return strings.TrimPrefix(strings.TrimSpace(v), "bsk_")
}

// parseDuration accepts Go durations plus days: "90d", "12h", "30m". Empty means none.
func parseDuration(v string) (time.Duration, error) {
	v = strings.TrimSpace(v)
	if v == "" || v == "0" {
		return 0, nil
	}
	if strings.HasSuffix(v, "d") {
		n, err := strconv.Atoi(strings.TrimSuffix(v, "d"))
		if err != nil || n < 0 {
			return 0, fmt.Errorf("bad duration %q (use e.g. 90d, 24h, 30m)", v)
		}
		return time.Duration(n) * 24 * time.Hour, nil
	}
	d, err := time.ParseDuration(v)
	if err != nil || d < 0 {
		return 0, fmt.Errorf("bad duration %q (use e.g. 90d, 24h, 30m)", v)
	}
	return d, nil
}

func webhookCreate(ctx context.Context, s *auth.Store, args []string, out io.Writer) error {
	var project, target string
	var asJSON, allowHTTP bool
	_, _, err := flags("webhook create", args, func(fs *flag.FlagSet) {
		fs.StringVar(&project, "project", "", "")
		fs.StringVar(&target, "url", "", "")
		fs.BoolVar(&asJSON, "json", false, "")
		fs.BoolVar(&allowHTTP, "allow-http", false, "")
	})
	if err != nil {
		return err
	}
	if project == "" || target == "" {
		return errors.New("usage: webhook create --project <id> --url https://your.app/webhooks/birrsync")
	}
	id, secret, err := s.CreateWebhook(ctx, project, target, allowHTTP)
	if err != nil {
		return err
	}
	if asJSON {
		return json.NewEncoder(out).Encode(map[string]interface{}{"id": id, "project": project, "url": target, "secret": secret})
	}
	fmt.Fprintf(out, "Webhook %d for project %s -> %s\nSigning secret (shown once):\n\n  %s\n\n"+
		"Each delivery has X-BirrSync-Timestamp and X-BirrSync-Signature = hex HMAC-SHA256(secret, \"<timestamp>.<body>\").\n"+
		"Treat a webhook as a nudge: confirm the payment with POST /v1/payments/verify before acting on it.\n", id, project, target, secret)
	return nil
}

func webhookList(ctx context.Context, s *auth.Store, args []string, out io.Writer) error {
	var project string
	_, _, err := flags("webhook list", args, func(fs *flag.FlagSet) { fs.StringVar(&project, "project", "", "") })
	if err != nil {
		return err
	}
	list, err := s.ListWebhooks(ctx, project)
	if err != nil {
		return err
	}
	tw := tabwriter.NewWriter(out, 0, 2, 2, ' ', 0)
	fmt.Fprintln(tw, "ID\tPROJECT\tURL\tACTIVE")
	for _, w := range list {
		fmt.Fprintf(tw, "%d\t%s\t%s\t%v\n", w.ID, w.ProjectID, w.URL, w.Active)
	}
	return tw.Flush()
}

func webhookDelete(ctx context.Context, s *auth.Store, args []string, out io.Writer) error {
	if len(args) != 1 {
		return errors.New("usage: webhook delete <webhook-id>")
	}
	id, err := strconv.Atoi(args[0])
	if err != nil {
		return fmt.Errorf("webhook id must be a number, got %q", args[0])
	}
	if err := s.DeleteWebhook(ctx, id); err != nil {
		return err
	}
	fmt.Fprintf(out, "Deleted webhook %d.\n", id)
	return nil
}
