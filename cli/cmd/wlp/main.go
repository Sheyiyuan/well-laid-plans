package main

import (
	"os"

	"well-laid-plans/cli/internal/commands"
)

func main() {
	os.Exit(commands.Execute(os.Args[1:]))
}
