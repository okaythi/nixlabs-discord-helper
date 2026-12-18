package main

import (
	"context"
	"embed"
	"errors"
	"flag"
	"fmt"
	"io/fs"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"nixlabs-discord-helper/internal/auth"
	"nixlabs-discord-helper/internal/config"
	"nixlabs-discord-helper/internal/discord"
	"nixlabs-discord-helper/internal/quests"
	"nixlabs-discord-helper/internal/server"
	"nixlabs-discord-helper/internal/updater"
)

//go:embed all:dist
var distEmbed embed.FS

func main() {
	port := flag.Int("port", 45731, "Port to listen on")
	showVersion := flag.Bool("version", false, "Print version and exit")
	flag.Parse()

	if *showVersion {
		fmt.Println(config.Version)
		return
	}

	distFS, err := fs.Sub(distEmbed, "dist")
	if err != nil {
		log.Fatalf("Fatal: failed to load embedded static filesystem: %v", err)
	}

	authMgr := auth.NewManager()
	discordClient := discord.NewClient()
	questEngine := quests.NewEngine(discordClient)
	updateMgr := updater.NewManager()

	bgCtx, bgCancel := context.WithCancel(context.Background())
	defer bgCancel()
	updateMgr.StartBackgroundChecks(bgCtx, 2*time.Minute)

	srv := server.NewServer(*port, authMgr, questEngine, distFS, updateMgr)

	restartCh := make(chan string, 1)
	srv.SetApplyUpdateHandler(func(binPath string) {
		bgCancel()
		questEngine.CancelRunning()
		select {
		case restartCh <- binPath:
		default:
		}
		_ = srv.Close()
	})

	// Graceful shutdown
	sigChan := make(chan os.Signal, 1)
	signal.Notify(sigChan, os.Interrupt, syscall.SIGTERM)
	go func() {
		<-sigChan
		log.Println("Shutting down nixlabs | Discord Helper server...")
		bgCancel()
		questEngine.CancelRunning()
		_ = srv.Close()
		os.Exit(0)
	}()

	err = srv.Start()
	select {
	case nextBin := <-restartCh:
		if execErr := updater.ExecSelf(nextBin); execErr != nil {
			log.Fatalf("Failed to exec updated binary %s: %v", nextBin, execErr)
		}
		return
	default:
	}
	if err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Fatalf("Server exited with error: %v", err)
	}
}
