BINARY     := wlp
MODULE     := well-laid-plans/cli
VERSION    ?= 0.1.1
COMMIT     ?= $(shell git rev-parse --short HEAD 2>/dev/null || echo dev)
BUILD_DATE ?= $(shell date -u +%Y-%m-%dT%H:%M:%SZ)
LDFLAGS    := -s -w \
	-X $(MODULE)/internal/commands.Version=$(VERSION) \
	-X $(MODULE)/internal/commands.Commit=$(COMMIT) \
	-X $(MODULE)/internal/commands.BuildDate=$(BUILD_DATE)

DIST_DIR   := dist
PLATFORMS  := linux/amd64 linux/arm64 darwin/amd64 darwin/arm64 windows/amd64 windows/arm64

.PHONY: build test dist clean

build:
	CGO_ENABLED=0 go build -trimpath -ldflags "$(LDFLAGS)" -o bin/$(BINARY) ./cmd/wlp

test:
	CGO_ENABLED=0 go test -v ./...

dist:
	@mkdir -p $(DIST_DIR)
	@for target in $(PLATFORMS); do \
		os=$${target%/*}; \
		arch=$${target#*/}; \
		ext=""; \
		if [ "$$os" = "windows" ]; then ext=".exe"; fi; \
		out="$(DIST_DIR)/$(BINARY)-$$os-$$arch$$ext"; \
		echo "Building $$out ..."; \
		CGO_ENABLED=0 GOOS=$$os GOARCH=$$arch go build -trimpath -ldflags "$(LDFLAGS)" -o "$$out" ./cmd/wlp || exit 1; \
	done

clean:
	rm -rf bin $(DIST_DIR)
