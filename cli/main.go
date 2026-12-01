// brain is the command line side of a brain: it signs in, runs commands with the shared secrets a
// person was granted, pins repositories to a brain, and keeps the owner's signed rules up to date.
package main

import (
	"errors"
	"fmt"
	"os"
)

const usage = `usage:
  brain login <https://brain.example.com>     sign in on this device
  brain logout [url]
  brain status
  brain run --project <slug> [--brain url] -- <command> [args...]
                                              run a command with your granted secrets as environment variables
  brain allow --project <slug> [--brain url] NAME...
                                              accept these variable names from a joined brain
  brain pin [--brain url] | --list | --remove this repository belongs to that brain
owner only:
  brain setup <url>                           set up this device, asks before every change
  brain rules push <file> [--key name]        sign and upload rules
  brain rules pull [--hook]                   verify and store the current rules
  brain hooks push <name> <file>              store a hook as text
  brain export <directory>                    full backup of the knowledge
`

func main() {
	err := dispatch(os.Args[1:])
	var exit exitCode
	switch {
	case err == nil:
	case errors.As(err, &exit):
		os.Exit(int(exit))
	default:
		fmt.Fprintln(os.Stderr, "brain:", err)
		os.Exit(1)
	}
}

// exitCode carries the exit code of a child process.
type exitCode int

func (e exitCode) Error() string { return fmt.Sprintf("exit code %d", int(e)) }

func dispatch(a []string) error {
	if len(a) == 0 {
		fmt.Print(usage)
		return nil
	}
	rest := a[1:]
	switch a[0] {
	case "login":
		return login(rest)
	case "logout":
		return logout(rest)
	case "status":
		return status()
	case "run":
		return run(rest)
	case "allow":
		return allow(rest)
	case "pin":
		return pin(rest)
	case "setup":
		return setup(rest)
	case "rules":
		return rules(rest)
	case "hooks":
		return hooks(rest)
	case "export":
		return export(rest)
	case "help", "-h", "--help":
		fmt.Print(usage)
		return nil
	}
	return fmt.Errorf("unknown command %q\n%s", a[0], usage)
}

// flags takes "--name value" pairs and boolean switches out of args and returns what is left.
func flags(args []string, values map[string]*string, switches map[string]*bool) ([]string, error) {
	var rest []string
	for i := 0; i < len(args); i++ {
		if args[i] == "--" {
			return append(rest, args[i+1:]...), nil
		}
		if p, ok := values[args[i]]; ok {
			if i+1 >= len(args) {
				return nil, fmt.Errorf("%s needs a value", args[i])
			}
			i++
			*p = args[i]
		} else if b, ok := switches[args[i]]; ok {
			*b = true
		} else if len(args[i]) > 1 && args[i][0] == '-' {
			return nil, fmt.Errorf("unknown option %s", args[i])
		} else {
			rest = append(rest, args[i])
		}
	}
	return rest, nil
}
