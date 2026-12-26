package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"flag"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"

	"github.com/ANIAN0/nianagent-plugins/social/internal/core"
	"github.com/ANIAN0/nianagent-plugins/social/internal/platforms"
	"github.com/ANIAN0/nianagent-plugins/social/internal/server"
)

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	if len(os.Args) < 2 {
		fmt.Fprintln(os.Stderr, "用法: social <version|serve|overview|sync-due> [flags]")
		os.Exit(2)
	}
	cmd := os.Args[1]
	rest := os.Args[2:]

	switch cmd {
	case "version":
		_ = json.NewEncoder(os.Stdout).Encode(map[string]any{
			"version":         core.AppVersion,
			"protocolVersion": core.ProtocolVersion,
		})
	case "serve":
		runServe(ctx, rest)
	case "overview":
		runOverview(ctx, rest)
	case "sync-due":
		runSyncDue(ctx, rest)
	default:
		fmt.Fprintf(os.Stderr, "未知命令: %s\n", cmd)
		os.Exit(2)
	}
}

func defaultDataDir(raw string) string {
	if raw != "" {
		return raw
	}
	if local := os.Getenv("LOCALAPPDATA"); local != "" {
		return filepath.Join(local, "MoonSocial")
	}
	base, _ := os.UserCacheDir()
	return filepath.Join(base, "MoonSocial")
}

func runServe(ctx context.Context, args []string) {
	fs := flag.NewFlagSet("serve", flag.ExitOnError)
	dataDir := fs.String("data-dir", "", "private data directory for social.sqlite")
	port := fs.Int("port", 0, "loopback port (0 = ephemeral)")
	token := fs.String("token", "", "bearer token for loopback API (empty = generate)")
	galleryDL := fs.String("gallery-dl", "", "optional path to gallery-dl executable")
	mediaExe := fs.String("media-exe", "", "optional path to standalone media.exe")
	_ = fs.Parse(args)

	dir := defaultDataDir(*dataDir)
	resolvedGallery := platforms.ResolveGalleryDLPath(*galleryDL)

	tok := *token
	if tok == "" {
		var b [24]byte
		_, _ = rand.Read(b[:])
		tok = hex.EncodeToString(b[:])
	}

	store, err := core.OpenStore(dir)
	if err != nil {
		fmt.Fprintln(os.Stderr, err.Error())
		os.Exit(1)
	}
	defer store.Close()

	reg := platforms.NewRegistry(resolvedGallery)
	srv := server.New(store, reg, tok, resolvedGallery, *mediaExe)

	ln, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", *port))
	if err != nil {
		fmt.Fprintln(os.Stderr, err.Error())
		os.Exit(1)
	}
	addr := ln.Addr().(*net.TCPAddr)
	url := fmt.Sprintf("http://127.0.0.1:%d", addr.Port)

	rt := core.ActiveRuntime{
		State:   "ready",
		DataDir: dir,
		URL:     url,
		Port:    addr.Port,
		Token:   tok,
		PID:     os.Getpid(),
	}
	rtPath := filepath.Join(dir, "runtime.json")
	if err := core.WriteJSONAtomic(rtPath, rt); err != nil {
		fmt.Fprintln(os.Stderr, err)
		return
	}
	defer core.RemoveActivePointerIfOwned(rtPath, os.Getpid())

	if os.Getenv("MOON_SOCIAL_SCOPED") != "1" {
		activePath := core.ActivePointerPath()
		_ = core.WriteJSONAtomic(activePath, rt)
		defer core.RemoveActivePointerIfOwned(activePath, os.Getpid())
	}

	_ = json.NewEncoder(os.Stdout).Encode(rt)
	srv.StartScheduler(ctx)

	httpSrv := &http.Server{Handler: srv.Handler(), ReadHeaderTimeout: 10 * time.Second}
	go func() {
		<-ctx.Done()
		shutCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		_ = httpSrv.Shutdown(shutCtx)
	}()
	if err := httpSrv.Serve(ln); err != nil && err != http.ErrServerClosed {
		fmt.Fprintln(os.Stderr, err.Error())
		os.Exit(1)
	}
}

func runOverview(ctx context.Context, args []string) {
	fs := flag.NewFlagSet("overview", flag.ExitOnError)
	dataDir := fs.String("data-dir", "", "private data directory")
	galleryDL := fs.String("gallery-dl", "", "optional path to gallery-dl executable")
	mediaExe := fs.String("media-exe", "", "optional path to standalone media.exe")
	_ = fs.Parse(args)

	dir := defaultDataDir(*dataDir)
	resolvedMedia, err := core.ResolveMediaExe(ctx, *mediaExe)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	resolvedGallery := platforms.ResolveGalleryDLPath(*galleryDL)

	store, err := core.OpenStore(dir)
	if err != nil {
		fmt.Fprintln(os.Stderr, err.Error())
		os.Exit(1)
	}
	defer store.Close()

	reg := platforms.NewRegistry(resolvedGallery)

	acc, subs, posts, blocked, running := store.CountOverview(ctx)
	gStat, gErr := os.Stat(resolvedGallery)

	_ = json.NewEncoder(os.Stdout).Encode(core.Overview{
		Version:            core.AppVersion,
		ProtocolVersion:    core.ProtocolVersion,
		GalleryDLPath:      resolvedGallery,
		GalleryDLAvailable: resolvedGallery != "" && gErr == nil && !gStat.IsDir(),
		MediaExePath:       resolvedMedia,
		MediaExeAvailable:  resolvedMedia != "",

		AccountsCount:    acc,
		ActiveSubsCount:  subs,
		PostsCount:       posts,
		BlockedCount:     blocked,
		RunningJobsCount: running,
		Platforms:        reg.ListCapabilities(),
	})
}

func runSyncDue(ctx context.Context, args []string) {
	fs := flag.NewFlagSet("sync-due", flag.ExitOnError)
	dataDir := fs.String("data-dir", "", "private data directory")
	galleryDL := fs.String("gallery-dl", "", "optional path to gallery-dl executable")
	mediaExe := fs.String("media-exe", "", "optional path to standalone media.exe")
	asJSON := fs.Bool("json", true, "emit JSON result")
	_ = fs.Parse(args)

	dir := defaultDataDir(*dataDir)
	resolvedMedia, err := core.ResolveMediaExe(ctx, *mediaExe)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	resolvedGallery := platforms.ResolveGalleryDLPath(*galleryDL)

	store, err := core.OpenStore(dir)
	if err != nil {
		fmt.Fprintln(os.Stderr, err.Error())
		os.Exit(1)
	}
	defer store.Close()

	reg := platforms.NewRegistry(resolvedGallery)
	srv := server.New(store, reg, "", resolvedGallery, resolvedMedia)
	executed, err := srv.RunDueOnce(ctx)
	if err != nil {
		fmt.Fprintln(os.Stderr, err.Error())
		os.Exit(1)
	}
	if *asJSON {
		_ = json.NewEncoder(os.Stdout).Encode(map[string]any{"executed": executed, "dataDir": dir})
	}
}
